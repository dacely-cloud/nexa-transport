// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadTransfer } from 'nexa-protocol/analytics/DataUploadTypes.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { dataUploadPartReceipt, error as wireError } from 'nexa-protocol/schema/Validators.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** One upload whose bytes travel as direct HTTP parts. */
export interface DataUploadPartsRequest {
    /** HTTP origin of the gateway that started the upload. */
    readonly origin: string;
    readonly source: Blob;
    readonly uploadId: string;
    /** Bytes the gateway already holds from the start of the file. */
    readonly offset: number;
    readonly transfer: DataUploadTransfer;
    /** Starts the same upload again for a fresh capability after the current one expired. */
    readonly renew: () => Promise<DataUploadTransfer>;
    readonly onProgress: (uploadedBytes: bigint) => void;
    readonly signal: AbortSignal | undefined;
}

/**
 * Sends an upload's remaining bytes as parallel `POST` parts and returns the published file when a
 * part completed the upload.
 *
 * @remarks
 * Each part body is a slice of the caller's Blob, so the bytes are read by the platform's HTTP stack
 * without a copy on the calling thread. A part is acknowledged only after the gateway made it
 * durable; progress counts acknowledged bytes. A part is sent again, at the same offset, when it
 * failed in transit, when the gateway marks its refusal retryable, and when a proxy in front of the
 * gateway answered with a timeout, overload or server status and no gateway error (an edge such as
 * Cloudflare answers 520-530 when the origin connection broke). Parts are positional, so a repeat
 * rewrites the same bytes, and a repeat of a part that already completed the upload answers with its
 * outcome. An expired capability is renewed once for all parts in flight. The first other failure
 * stops every part.
 */
export class DataUploadParts {
    static readonly #maximumPartBytes: number = 64 * 1024 * 1024;
    static readonly #attempts: number = 5;
    static readonly #renewals: number = 3;
    static readonly #maximumDelayMs: number = 30_000;
    readonly #request: DataUploadPartsRequest;
    readonly #partBytes: number;
    readonly #parallel: number;
    readonly #stop: AbortController = new AbortController();
    readonly #signal: AbortSignal;
    #transfer: DataUploadTransfer;
    #renewal: Promise<DataUploadTransfer> | null = null;
    #renewed: number = 0;
    #next: number;
    #acknowledged: number;
    #file: ConversationDataFile | null = null;

    private constructor(request: DataUploadPartsRequest) {
        this.#request = request;
        this.#transfer = DataUploadParts.#checked(request.transfer, request.uploadId);
        this.#partBytes = Number(this.#transfer.partBytes);
        this.#parallel = this.#transfer.parallelParts;
        this.#signal =
            request.signal === undefined
                ? this.#stop.signal
                : AbortSignal.any([request.signal, this.#stop.signal]);
        this.#next = request.offset;
        this.#acknowledged = request.offset;
    }

    /** Sends every byte after `request.offset`; the file is present when the last part published it. */
    public static async send(
        request: DataUploadPartsRequest,
    ): Promise<ConversationDataFile | null> {
        return new DataUploadParts(request).#run();
    }

    async #run(): Promise<ConversationDataFile | null> {
        const length: number = this.#request.source.size;
        const parts: number = Math.ceil((length - this.#next) / this.#partBytes);
        const workers: Promise<void>[] = [];
        for (let index: number = 0; index < Math.min(this.#parallel, parts); index += 1) {
            workers.push(this.#work());
        }
        const settled: PromiseSettledResult<void>[] = await Promise.allSettled(workers);
        const failed: PromiseRejectedResult | undefined = settled.find(
            (result: PromiseSettledResult<void>): result is PromiseRejectedResult =>
                result.status === 'rejected',
        );
        if (failed !== undefined) {
            throw this.#request.signal?.aborted === true
                ? this.#request.signal.reason
                : failed.reason;
        }
        return this.#file;
    }

    async #work(): Promise<void> {
        const length: number = this.#request.source.size;
        try {
            while (this.#next < length) {
                this.#signal.throwIfAborted();
                const start: number = this.#next;
                const end: number = Math.min(start + this.#partBytes, length);
                this.#next = end;
                await this.#part(start, end);
                this.#acknowledged += end - start;
                this.#request.onProgress(BigInt(this.#acknowledged));
            }
        } catch (error: unknown) {
            this.#stop.abort(error);
            throw error;
        }
    }

    async #part(start: number, end: number): Promise<void> {
        for (let attempt: number = 1; ; attempt += 1) {
            const transfer: DataUploadTransfer = this.#transfer;
            let response: Response;
            try {
                response = await fetch(
                    `${this.#request.origin}${transfer.path}/${String(start)}?c=${transfer.capability}`,
                    {
                        method: 'POST',
                        body: this.#request.source.slice(start, end),
                        credentials: 'omit',
                        redirect: 'error',
                        signal: this.#signal,
                    },
                );
            } catch (error: unknown) {
                this.#signal.throwIfAborted();
                if (attempt >= DataUploadParts.#attempts) {
                    throw new TransportError(
                        TransportErrorCode.Connection,
                        `Upload part at byte ${String(start)} could not reach the gateway: ${
                            error instanceof Error ? error.message : String(error)
                        }`,
                    );
                }
                await this.#delay(DataUploadParts.#backoff(attempt));
                continue;
            }
            const body: unknown = await DataUploadParts.#json(response);
            if (response.ok) {
                this.#accept(body, end);
                return;
            }
            const remote: WireError | undefined =
                DataUploadParts.#hasError(body) && wireError(body.error) ? body.error : undefined;
            if (response.status === 401 && this.#renewed < DataUploadParts.#renewals) {
                await this.#renew(transfer);
                continue;
            }
            if (
                attempt < DataUploadParts.#attempts &&
                (remote?.retryable === true ||
                    [429, 502, 503, 504].includes(response.status) ||
                    (remote === undefined && DataUploadParts.#transient(response.status)))
            ) {
                await this.#delay(DataUploadParts.#retryAfter(response, attempt));
                continue;
            }
            throw new TransportError(
                TransportErrorCode.Remote,
                remote?.message ?? `Upload part failed with HTTP ${String(response.status)}`,
                remote,
            );
        }
    }

    #accept(body: unknown, end: number): void {
        if (
            !dataUploadPartReceipt(body) ||
            body.id !== this.#request.uploadId ||
            BigInt(body.offset) > BigInt(this.#request.source.size) ||
            (body.file !== undefined && body.file.id !== this.#request.uploadId)
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                `Gateway acknowledged the upload part ending at byte ${String(end)} with another upload`,
            );
        }
        if (body.file !== undefined) {
            this.#file = body.file;
        }
    }

    /** One renewal serves every part that found `expired` refused. */
    async #renew(expired: DataUploadTransfer): Promise<void> {
        if (this.#transfer !== expired) {
            return;
        }
        if (this.#renewal === null) {
            this.#renewed += 1;
            this.#renewal = this.#request.renew();
        }
        const renewal: Promise<DataUploadTransfer> = this.#renewal;
        try {
            const fresh: DataUploadTransfer = await renewal;
            if (this.#transfer === expired) {
                this.#transfer = DataUploadParts.#checked(fresh, this.#request.uploadId);
            }
        } finally {
            if (this.#renewal === renewal) {
                this.#renewal = null;
            }
        }
    }

    async #delay(milliseconds: number): Promise<void> {
        this.#signal.throwIfAborted();
        const done: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const stop = (): void => done.reject(this.#signal.reason);
        const timer: ReturnType<typeof setTimeout> = setTimeout(
            (): void => done.resolve(undefined),
            milliseconds,
        );
        this.#signal.addEventListener('abort', stop, { once: true });
        try {
            await done.promise;
        } finally {
            clearTimeout(timer);
            this.#signal.removeEventListener('abort', stop);
        }
    }

    /** A status that a proxy or an overloaded gateway answers without having refused the part. */
    static #transient(status: number): boolean {
        return status === 408 || status === 429 || status >= 500;
    }

    static #backoff(attempt: number): number {
        return Math.min(250 * 2 ** (attempt - 1), DataUploadParts.#maximumDelayMs);
    }

    static #retryAfter(response: Response, attempt: number): number {
        const header: string | null = response.headers.get('retry-after');
        return header !== null && /^[0-9]{1,5}$/u.test(header)
            ? Math.min(Number(header) * 1000, DataUploadParts.#maximumDelayMs)
            : DataUploadParts.#backoff(attempt);
    }

    static async #json(response: Response): Promise<unknown> {
        const text: string = await response.text();
        try {
            return JSON.parse(text);
        } catch {
            /** A body that is not JSON, such as an edge proxy's error page, carries no receipt or wire error. */
            return null;
        }
    }

    static #hasError(body: unknown): body is { readonly error: unknown } {
        return typeof body === 'object' && body !== null && 'error' in body;
    }

    /** The gateway's schema bounds every field; this adds what only the client knows. */
    static #checked(transfer: DataUploadTransfer, uploadId: string): DataUploadTransfer {
        if (
            transfer.path !== `/v1/uploads/${uploadId}` ||
            Number(transfer.partBytes) > DataUploadParts.#maximumPartBytes
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Gateway offered an invalid upload transfer',
            );
        }
        return transfer;
    }
}
