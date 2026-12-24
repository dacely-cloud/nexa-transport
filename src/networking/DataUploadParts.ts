// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import {
    DataUploadAnswerState,
    type DataUploadAnswer,
    type DataUploadReady,
    type DataUploadStored,
} from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import { DataUploadFrame } from 'nexa-protocol/analytics/DataUploadFrame.js';
import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import { ErrorCode } from 'nexa-protocol/core/ErrorTypes.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { dataUploadAnswer, error as wireError } from 'nexa-protocol/schema/Validators.js';
import { DataUploadTargetRequired, type DataUploadOriginal } from './DataUploadFailure.js';
import type { DataUploadGrant, DataUploadPasses } from './DataUploadPasses.js';
import type { DataUploadQueue } from './DataUploadQueue.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** The answer that ends an upload: the file of a conversation, or a name in Files. */
export type DataUploadEnd = DataUploadReady | DataUploadStored;

/** One file to send. */
export interface DataUploadPartsRequest {
    /** HTTP origin of the gateway. */
    readonly origin: string;
    readonly source: Blob;
    readonly original: DataUploadOriginal;
    readonly passes: DataUploadPasses;
    /** Where this file's requests take turns with those of the client's other files. */
    readonly queue: DataUploadQueue;
    readonly onProgress: (uploadedBytes: bigint) => void;
    readonly onWaiting: (waiting: boolean) => void;
    readonly signal: AbortSignal | undefined;
}

/** What one HTTP request came back with. */
interface PartReply {
    readonly pass: string;
    readonly response: Response;
    readonly body: unknown;
}

/** A request that brought no answer. */
interface PartLost {
    readonly lost: unknown;
}

/**
 * Sends a file as `POST` requests that each carry its name, size, destination and some of its
 * bytes, and returns the answer to the one that completed it.
 *
 * @remarks
 * A file up to `DATA_UPLOAD.partBytes` is one request; a larger one is several, which differ only in
 * their offset and run in parallel. Each body holds a slice of the caller's Blob, so the bytes are
 * read by the platform's HTTP stack without a copy on the calling thread. An answer means that the
 * gateway stored the bytes; progress counts acknowledged bytes.
 *
 * A request is sent again when it failed in transit, when the gateway marks its refusal retryable,
 * and when a proxy in front of the gateway answered with a timeout, overload or server status and
 * no gateway error (an edge such as Cloudflare answers 520-530 when the origin connection broke).
 * While the client's own connection is being restored, no try is counted and the file waits.
 * Requests are positional, so a repeat rewrites the same bytes, and a repeat of the one that
 * completed the file is answered with the file. A refused pass is replaced once per request, and only
 * by one of the same account: a file that started under one account fails when another has signed in
 * by the time it needs a new pass, and never reaches that account's conversations. Requests
 * take turns with those of the client's other files, and one that the gateway has no place for waits
 * and is sent again, however often that happens.
 * Parts the gateway already holds from an earlier try are skipped once an answer says so. When every
 * part was acknowledged and none brought the file, the gateway lost some of the bytes, and the file
 * continues from the offset it named last. The first other failure stops every request.
 */
export class DataUploadParts {
    static readonly #attempts: number = 5;
    static readonly #maximumDelayMs: number = 30_000;
    readonly #request: DataUploadPartsRequest;
    readonly #stop: AbortController = new AbortController();
    readonly #signal: AbortSignal;
    /** Where the next part starts. */
    #next: number = 0;
    /** The prefix the gateway named last as stored without a gap. */
    #stored: number = 0;
    #acknowledged: number = 0;
    /** Requests on their way now, and whether the owner knows that the file waits. */
    #moving: number = 0;
    #waiting: boolean = false;
    #end: DataUploadEnd | null = null;
    /** The pass every request of this file uses, from the account it started under. */
    #grant: DataUploadGrant | null = null;
    #renewing: Promise<DataUploadGrant> | null = null;

    private constructor(request: DataUploadPartsRequest) {
        this.#request = request;
        this.#signal =
            request.signal === undefined
                ? this.#stop.signal
                : AbortSignal.any([request.signal, this.#stop.signal]);
    }

    /**
     * Sends the whole file.
     *
     * @throws {DataUploadTargetRequired} When the person has to choose a destination first.
     */
    public static async send(request: DataUploadPartsRequest): Promise<DataUploadEnd> {
        return await new DataUploadParts(request).#run();
    }

    async #run(): Promise<DataUploadEnd> {
        const { size }: Blob = this.#request.source;
        for (let round: number = 1; ; round += 1) {
            await this.#round();
            if (this.#end !== null) {
                return this.#end;
            }
            if (round >= DataUploadParts.#attempts) {
                throw new TransportError(
                    TransportErrorCode.Protocol,
                    'The gateway took every byte of the file but did not store it',
                );
            }
            await this.#delay(DataUploadParts.#backoff(round));
            this.#next = Math.max(0, Math.min(this.#stored, size - 1));
            this.#acknowledged = this.#next;
        }
    }

    /** Sends every part from the next one on, several at a time; an empty file is one part. */
    async #round(): Promise<void> {
        const left: number = this.#request.source.size - this.#next;
        const parts: number = Math.max(1, Math.ceil(left / DATA_UPLOAD.partBytes));
        const workers: Promise<void>[] = [];
        for (
            let index: number = 0;
            index < Math.min(DATA_UPLOAD.parallelParts, parts);
            index += 1
        ) {
            workers.push(this.#work(index === 0));
        }
        const settled: PromiseSettledResult<void>[] = await Promise.allSettled(workers);
        const failed: PromiseRejectedResult | undefined = settled.find(
            (result: PromiseSettledResult<void>): result is PromiseRejectedResult =>
                result.status === 'rejected',
        );
        if (failed !== undefined) {
            throw this.#stop.signal.reason ?? failed.reason;
        }
    }

    /** Sends parts until none is left; `first` sends one even when the file has no bytes. */
    async #work(first: boolean): Promise<void> {
        const { size }: Blob = this.#request.source;
        try {
            for (let one: boolean = first; one || this.#next < size; one = false) {
                this.#signal.throwIfAborted();
                const start: number = this.#next;
                const end: number = Math.min(start + DATA_UPLOAD.partBytes, size);
                this.#next = end;
                if (this.#end === null && (one || end > this.#stored)) {
                    await this.#part(start, end);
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
        let refused: string | undefined;
        let attempt: number = 1;
        let waited: number = 0;
        for (;;) {
            const reply: PartReply | PartLost = await this.#request.queue.run(
                this.#signal,
                (): void => this.#waits(),
                (): Promise<PartReply | PartLost> => this.#exchange(refused, start, end),
            );
            if ('lost' in reply) {
                const { lost }: PartLost = reply;
                attempt = await this.#again(
                    attempt,
                    DataUploadParts.#backoff(attempt),
                    new TransportError(
                        TransportErrorCode.Connection,
                        `The file could not reach the gateway: ${
                            lost instanceof Error ? lost.message : String(lost)
                        }`,
                    ),
                );
                continue;
            }
            const { pass, response, body }: PartReply = reply;
            if (response.ok) {
                this.#accept(body);
                return;
            }
            const remote: WireError | undefined =
                DataUploadParts.#hasError(body) && wireError(body.error) ? body.error : undefined;
            if (response.status === 401 && refused === undefined) {
                refused = pass;
                continue;
            }
            if (remote?.code === ErrorCode.RateLimit && remote.retryable) {
                waited += 1;
                this.#waits();
                await this.#delay(DataUploadParts.#retryAfter(response, waited));
                continue;
            }
            const failure: TransportError = new TransportError(
                TransportErrorCode.Remote,
                remote?.message ?? `The upload failed with HTTP ${String(response.status)}`,
                remote,
            );
            if (
                remote === undefined
                    ? !DataUploadParts.#transient(response.status)
                    : !remote.retryable
            ) {
                throw failure;
            }
            attempt = await this.#again(
                attempt,
                DataUploadParts.#retryAfter(response, attempt),
                failure,
            );
        }
    }

    /**
     * The number of the next try, once it may start.
     *
     * @remarks
     * A gateway that restarts is away for longer than the tries of one request last. The client
     * notices that by its own connection, so the file waits for that one and starts over.
     *
     * @throws `failure` after the last try, unless the connection is being restored.
     */
    async #again(attempt: number, delayMs: number, failure: TransportError): Promise<number> {
        this.#signal.throwIfAborted();
        const { passes }: DataUploadPartsRequest = this.#request;
        if (attempt >= DataUploadParts.#attempts && !passes.restoring) {
            throw failure;
        }
        await this.#delay(delayMs);
        return (await this.#restored()) ? 1 : attempt + 1;
    }

    /** Waits for the client's own connection; false when nothing had to be waited for. */
    async #restored(): Promise<boolean> {
        const { passes }: DataUploadPartsRequest = this.#request;
        if (!passes.restoring) {
            return false;
        }
        this.#waits();
        return await passes.restored(this.#signal);
    }

    /** Nothing of the file moves until a place is free. */
    #waits(): void {
        if (this.#moving === 0 && !this.#waiting) {
            this.#waiting = true;
            this.#request.onWaiting(true);
        }
    }

    /**
     * One request with the pass that is good now; a file may have waited longer than one lasts.
     *
     * @throws When no pass is to be had, which sending again does not change.
     */
    async #exchange(
        refused: string | undefined,
        start: number,
        end: number,
    ): Promise<PartReply | PartLost> {
        const pass: string = await this.#pass(refused);
        this.#signal.throwIfAborted();
        this.#moving += 1;
        if (this.#waiting) {
            this.#waiting = false;
            this.#request.onWaiting(false);
        }
        try {
            return await this.#post(pass, start, end);
        } catch (error: unknown) {
            return { lost: error };
        } finally {
            this.#moving -= 1;
        }
    }

    /** The file's pass, replaced when it was refused or is about to expire. */
    async #pass(refused: string | undefined): Promise<string> {
        const held: DataUploadGrant | null = this.#grant;
        if (held !== null && held.pass !== refused && held.usableUntilMs > Date.now()) {
            return held.pass;
        }
        this.#renewing ??= this.#renew(held, refused);
        return (await this.#renewing).pass;
    }

    async #renew(
        held: DataUploadGrant | null,
        refused: string | undefined,
    ): Promise<DataUploadGrant> {
        try {
            const grant: DataUploadGrant = await this.#ask(refused);
            if (held !== null && held.principalId !== grant.principalId) {
                throw new TransportError(
                    TransportErrorCode.Aborted,
                    'Another account has signed in since this file started. Attach the file again.',
                );
            }
            this.#grant = grant;
            return grant;
        } finally {
            this.#renewing = null;
        }
    }

    /** A pass of the connected account, also when the connection was lost before or while asking. */
    async #ask(refused: string | undefined): Promise<DataUploadGrant> {
        for (;;) {
            await this.#restored();
            try {
                return await this.#request.passes.get(refused);
            } catch (error: unknown) {
                if (!this.#request.passes.restoring) {
                    throw error;
                }
            }
        }
    }

    /** One request without a header of its own, so a browser sends it without asking first. */
    async #post(pass: string, start: number, end: number): Promise<PartReply> {
        const { origin, original, source }: DataUploadPartsRequest = this.#request;
        const response: Response = await fetch(origin + DATA_UPLOAD.path, {
            method: 'POST',
            body: new Blob([
                DataUploadFrame.begin({ ...original, pass, offset: String(start) }),
                source.slice(start, end),
            ]),
            credentials: 'omit',
            redirect: 'error',
            signal: this.#signal,
        });
        return { pass, response, body: DataUploadParts.#json(await response.text()) };
    }

    #accept(body: unknown): void {
        const answer: DataUploadAnswer = this.#answer(body);
        switch (answer.state) {
            case DataUploadAnswerState.Receiving:
                this.#stored = Number(answer.offset);
                return;
            case DataUploadAnswerState.Ready:
            case DataUploadAnswerState.Stored:
                this.#end = answer;
                return;
            case DataUploadAnswerState.ChooseTarget:
                throw new DataUploadTargetRequired(this.#request.original, answer.target);
            default: {
                const unknown: never = answer;
                throw new TypeError(`Unknown upload answer ${String(unknown)}`);
            }
        }
    }

    /** The gateway's schema bounds every field; this adds what only the sender knows. */
    #answer(body: unknown): DataUploadAnswer {
        const { target, filename, byteLength }: DataUploadOriginal = this.#request.original;
        if (
            !dataUploadAnswer(body) ||
            (body.state !== DataUploadAnswerState.Receiving &&
                'file' in target !== (body.state === DataUploadAnswerState.Stored)) ||
            (body.state === DataUploadAnswerState.Receiving &&
                BigInt(body.offset) > BigInt(byteLength)) ||
            (body.state === DataUploadAnswerState.Ready &&
                (body.file.filename !== filename ||
                    body.file.byteLength !== byteLength ||
                    ('context' in target &&
                        body.file.context.sessionId !== target.context.sessionId)))
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'The gateway answered the upload with something else',
            );
        }
        return body;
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

    static #json(text: string): unknown {
        try {
            return JSON.parse(text);
        } catch {
            /** A body that is not JSON, such as an edge proxy's error page, carries no answer. */
            return null;
        }
    }

    static #hasError(body: unknown): body is { readonly error: unknown } {
        return typeof body === 'object' && body !== null && 'error' in body;
    }
}
