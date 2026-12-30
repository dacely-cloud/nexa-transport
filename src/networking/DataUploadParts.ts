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
    readonly onProgress: (uploadedBytes: bigint) => void;
    readonly signal: AbortSignal | undefined;
}

/** Expiry ends this set of parts. Only a fresh admission can supply the next offset and transfer. */
export class DataUploadExpired extends TransportError {
    /** Preserve the gateway's error when it explained the expired capability. */
    public constructor(remote: WireError | undefined) {
        super(TransportErrorCode.Remote, 'The upload transfer has expired', remote);
    }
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
 * outcome. A published file makes outstanding replies unnecessary. If the final part was accepted
 * but its reply stream broke, observe the original immediately without uploading those bytes again.
 */
export class DataUploadParts {
    static readonly #maximumPartBytes: number = 64 * 1024 * 1024;
    static readonly #attempts: number = 5;
    static readonly #maximumDelayMs: number = 30_000;
    readonly #request: DataUploadPartsRequest;
    readonly #partBytes: number;
    readonly #parallel: number;
    readonly #stop: AbortController = new AbortController();
    readonly #signal: AbortSignal;
    readonly #transfer: DataUploadTransfer;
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
        await Promise.allSettled(workers);
        this.#request.signal?.throwIfAborted();
        if (this.#file === null) {
            this.#stop.signal.throwIfAborted();
        } else {
            this.#request.onProgress(BigInt(length));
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
                if (this.#stop.signal.aborted) {
                    return;
                }
                this.#acknowledged += end - start;
                this.#request.onProgress(BigInt(this.#acknowledged));
            }
        } catch (error: unknown) {
            this.#stop.abort(error);
            throw error;
        }
    }

    async #part(start: number, end: number): Promise<void> {
        const transfer: DataUploadTransfer = this.#transfer;
        const bytes: Blob = this.#request.source.slice(start, end);
        for (let attempt: number = 1; ; attempt += 1) {
            let response: Response | undefined;
            let body: unknown;
            try {
                response = await fetch(
                    `${this.#request.origin}${transfer.path}/${String(start)}?c=${transfer.capability}`,
                    {
                        method: 'POST',
                        body: bytes,
                        credentials: 'omit',
                        redirect: 'error',
                        signal: this.#signal,
                    },
                );
                body = await DataUploadParts.#json(response);
            } catch {
                this.#signal.throwIfAborted();
                if (
                    attempt >= DataUploadParts.#attempts ||
                    (response?.ok === true &&
                        this.#acknowledged + bytes.size === this.#request.source.size)
                ) {
                    throw new TransportError(
                        TransportErrorCode.Connection,
                        `Upload part at byte ${String(start)} did not receive a complete reply`,
                    );
                }
                await this.#delay(DataUploadParts.#backoff(attempt));
                continue;
            }
            this.#signal.throwIfAborted();
            if (response.ok) {
                this.#accept(body, end);
                return;
            }
            const remote: WireError | undefined =
                DataUploadParts.#hasError(body) && wireError(body.error) ? body.error : undefined;
            if (response.status === 401 && (remote === undefined || remote.code === 'auth')) {
                throw new DataUploadExpired(remote);
            }
            if (
                attempt < DataUploadParts.#attempts &&
                (remote === undefined
                    ? DataUploadParts.#transient(response.status)
                    : remote.retryable && remote.code !== 'delivery-unconfirmed')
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
            (body.file !== undefined &&
                (body.file.id !== this.#request.uploadId ||
                    body.offset !== String(this.#request.source.size)))
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                `Gateway acknowledged the upload part ending at byte ${String(end)} with another upload`,
            );
        }
        if (body.file !== undefined) {
            this.#file = body.file;
            this.#stop.abort();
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
        if (header === null || header.length === 0 || header.length > 5) {
            return DataUploadParts.#backoff(attempt);
        }
        for (const digit of header) {
            if (digit < '0' || digit > '9') {
                return DataUploadParts.#backoff(attempt);
            }
        }
        return Math.min(Number(header) * 1000, DataUploadParts.#maximumDelayMs);
    }

    /** An incomplete success body loses the receipt. An HTML proxy error still has a useful HTTP status. */
    static async #json(response: Response): Promise<unknown> {
        const text: string = await response.text();
        try {
            return JSON.parse(text);
        } catch (error: unknown) {
            if (response.ok) {
                throw error;
            }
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
