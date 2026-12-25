// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import { error as wireError, workspaceDownloadLink } from 'nexa-protocol/schema/Validators.js';
import type { BrowserFilesTarget } from 'nexa-protocol/workspace/BrowserFilesTypes.js';
import {
    WORKSPACE_FILES,
    WorkspaceDownloadState,
    WorkspaceDownloadWay,
    type WorkspaceDownloadLink,
    type WorkspaceDownloadRequest,
    type WorkspaceDownloadStatus,
} from 'nexa-protocol/workspace/WorkspaceFileDownloads.js';
import type {
    WorkspaceFileLink,
    WorkspaceFileReadOptions,
    WorkspaceFileWriter,
} from '../interface/WorkspaceFileDownloadOptions.js';
import type { ClientConnection } from './ClientConnection.js';
import type { DataUploadGrant, DataUploadPasses } from './DataUploadPasses.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** How far a file has been copied. */
interface CopiedFile {
    received: number;
    /** The size and generation, once a first answer named them. */
    byteLength: number | undefined;
    revision: string | undefined;
}

/** Why one request of a file ended before the file did. */
interface BrokenRead {
    readonly cause: unknown;
    /** Whether it brought bytes, so that the next one goes on from there with all its tries. */
    readonly progressed: boolean;
}

/** Fetches files of Files over HTTP for a signed-in connection. */
export class WorkspaceFileDownloads {
    static readonly #attempts: number = 5;
    static readonly #maximumDelayMs: number = 30_000;

    /** Asks for an address the browser downloads itself; see `NexaClient.workspaceFileLink`. */
    public static async link(
        client: ClientConnection,
        passes: DataUploadPasses,
        file: BrowserFilesTarget,
        signal: AbortSignal | undefined,
    ): Promise<WorkspaceFileLink> {
        const response: Response = await WorkspaceFileDownloads.#ask(
            client,
            passes,
            { file, way: WorkspaceDownloadWay.Link },
            signal,
        );
        const link: unknown = await response.json();
        if (!workspaceDownloadLink(link)) {
            throw WorkspaceFileDownloads.#unexpected();
        }
        const { id, byteLength, revision }: WorkspaceDownloadLink = link;
        return {
            id,
            byteLength,
            revision,
            url: `${client.httpOrigin}${WORKSPACE_FILES.path}/${id}`,
        };
    }

    /** Whether this browser sends the cookie of a link; see `NexaClient.workspaceFileLinkOpens`. */
    public static async opens(link: WorkspaceFileLink, signal?: AbortSignal): Promise<boolean> {
        const response: Response = await fetch(link.url, {
            method: 'HEAD',
            cache: 'no-store',
            credentials: 'include',
            redirect: 'error',
            ...(signal === undefined ? {} : { signal }),
        });
        return response.ok;
    }

    /** Fetches a whole file into memory; see `NexaClient.readWorkspaceFile`. */
    public static async read(
        client: ClientConnection,
        passes: DataUploadPasses,
        file: BrowserFilesTarget,
        options: WorkspaceFileReadOptions,
    ): Promise<Blob> {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        const id: string | null = await WorkspaceFileDownloads.copy(
            client,
            passes,
            file,
            (bytes: Uint8Array<ArrayBuffer>, total: bigint): boolean => {
                if (total > BigInt(WORKSPACE_FILES.memoryBytes)) {
                    throw new TransportError(
                        TransportErrorCode.Limit,
                        `A file above ${String(WORKSPACE_FILES.memoryBytes / 1024 ** 2)} MB can only be saved by the browser's own download`,
                    );
                }
                chunks.push(bytes);
                return true;
            },
            options,
        );
        const blob: Blob = new Blob(chunks);
        if (id !== null) {
            await WorkspaceFileDownloads.#compare(client, id, blob, options.signal);
        }
        return blob;
    }

    /**
     * Hands a file over piece by piece; see `NexaClient.copyWorkspaceFile`.
     *
     * @returns The download whose digest the gateway knows, or null when several requests carried
     * the file or the caller had enough
     */
    public static async copy(
        client: ClientConnection,
        passes: DataUploadPasses,
        file: BrowserFilesTarget,
        write: WorkspaceFileWriter,
        { signal, onProgress }: WorkspaceFileReadOptions,
    ): Promise<string | null> {
        const copied: CopiedFile = { received: 0, byteLength: undefined, revision: undefined };
        for (let attempt: number = 1; ; attempt += 1) {
            const { revision, received }: CopiedFile = copied;
            const response: Response = await WorkspaceFileDownloads.#ask(
                client,
                passes,
                {
                    file,
                    way: WorkspaceDownloadWay.Bytes,
                    ...(revision === undefined
                        ? {}
                        : { resume: { offset: String(received), revision } }),
                },
                signal,
            );
            const broken: BrokenRead | boolean = await WorkspaceFileDownloads.#take(
                response,
                copied,
                write,
                onProgress,
            );
            if (typeof broken === 'boolean') {
                return broken && received === 0
                    ? response.headers.get(WORKSPACE_FILES.downloadHeader)
                    : null;
            }
            signal?.throwIfAborted();
            if (broken.progressed) {
                attempt = 0;
            } else if (attempt >= WorkspaceFileDownloads.#attempts && !passes.restoring) {
                throw new TransportError(
                    TransportErrorCode.Connection,
                    `The file could not be read to its end: ${WorkspaceFileDownloads.#text(broken.cause)}`,
                );
            } else {
                await WorkspaceFileDownloads.#delay(
                    WorkspaceFileDownloads.#backoff(attempt),
                    signal,
                );
            }
        }
    }

    /**
     * Hands on the bytes of one answer, the next ones only after the last were taken.
     *
     * @returns True once the file is whole, and false when the caller had enough
     * @throws When the answer does not go on with this file, or the caller could not take the bytes
     */
    static async #take(
        response: Response,
        copied: CopiedFile,
        write: WorkspaceFileWriter,
        onProgress: WorkspaceFileReadOptions['onProgress'],
    ): Promise<BrokenRead | boolean> {
        const rest: number = Number(response.headers.get('content-length') ?? Number.NaN);
        const revision: string | undefined = /^"([^"]+)"$/u.exec(
            response.headers.get('etag') ?? '',
        )?.[1];
        const { body }: Response = response;
        const total: number = copied.received + rest;
        if (
            !Number.isSafeInteger(rest) ||
            revision === undefined ||
            body === null ||
            (copied.revision !== undefined &&
                (copied.revision !== revision || copied.byteLength !== total))
        ) {
            await body?.cancel();
            throw WorkspaceFileDownloads.#unexpected();
        }
        copied.revision = revision;
        copied.byteLength = total;
        const before: number = copied.received;
        const reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> = body.getReader();
        for (;;) {
            let step: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
            try {
                step = await reader.read();
            } catch (error: unknown) {
                return { cause: error, progressed: copied.received > before };
            }
            if (step.done) {
                break;
            }
            /** The writer may hand the buffer on, which leaves an empty one here. */
            const { byteLength }: Uint8Array = step.value;
            let more: boolean = false;
            try {
                more = await write(step.value, BigInt(total));
            } finally {
                if (!more) {
                    void reader.cancel().catch((): void => {});
                }
            }
            if (!more) {
                return false;
            }
            copied.received += byteLength;
            onProgress?.(BigInt(copied.received), BigInt(total));
        }
        return copied.received === total
            ? true
            : {
                  cause: new Error('The connection ended early'),
                  progressed: copied.received > before,
              };
    }

    /**
     * Compares the digest the gateway took on its side of the line.
     *
     * @remarks
     * The gateway knows it a moment after the last byte, and only for a file that one request
     * carried whole. Without one the size alone has been checked.
     */
    static async #compare(
        client: ClientConnection,
        id: string,
        blob: Blob,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        let status: WorkspaceDownloadStatus;
        try {
            for (;;) {
                status = await client.call(Method.WorkspaceFilesDownload, { id });
                if (status.state !== WorkspaceDownloadState.Sending) {
                    break;
                }
                await WorkspaceFileDownloads.#delay(50, signal);
            }
        } catch (error: unknown) {
            signal?.throwIfAborted();
            if (client.connected) {
                throw error;
            }
            /** The connection for questions is away; the bytes came whole over another one. */
            return;
        }
        if (status.sha256 === undefined) {
            return;
        }
        const digest: string = new Uint8Array(
            await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()),
        ).reduce(
            (text: string, byte: number): string => text + byte.toString(16).padStart(2, '0'),
            '',
        );
        if (digest !== status.sha256) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'The file changed on its way. Download it again.',
            );
        }
    }

    /**
     * Sends one request until the gateway accepts or refuses it.
     *
     * @remarks
     * Its body is plain text to a browser, which therefore does not ask first. Credentials are
     * included only for a link, whose cookie the answer sets.
     */
    static async #ask(
        client: ClientConnection,
        passes: DataUploadPasses,
        request: Omit<WorkspaceDownloadRequest, 'pass'>,
        signal: AbortSignal | undefined,
    ): Promise<Response> {
        const held: AbortSignal = signal ?? new AbortController().signal;
        let refused: string | undefined;
        for (let attempt: number = 1; ; attempt += 1) {
            held.throwIfAborted();
            await passes.restored(held);
            const grant: DataUploadGrant = await passes.get(refused);
            let failure: TransportError;
            let delayMs: number = WorkspaceFileDownloads.#backoff(attempt);
            try {
                const response: Response = await fetch(client.httpOrigin + WORKSPACE_FILES.path, {
                    method: 'POST',
                    body: JSON.stringify({ ...request, pass: grant.pass }),
                    cache: 'no-store',
                    credentials: request.way === WorkspaceDownloadWay.Link ? 'include' : 'omit',
                    redirect: 'error',
                    signal: held,
                });
                if (response.ok) {
                    return response;
                }
                const remote: WireError | undefined =
                    await WorkspaceFileDownloads.#refusal(response);
                if (response.status === 401 && refused === undefined) {
                    refused = grant.pass;
                    continue;
                }
                failure = new TransportError(
                    TransportErrorCode.Remote,
                    remote?.message ?? `The download failed with HTTP ${String(response.status)}`,
                    remote,
                );
                if (remote === undefined ? response.status < 500 : !remote.retryable) {
                    throw failure;
                }
                const after: string | null = response.headers.get('retry-after');
                if (after !== null && /^[0-9]{1,5}$/u.test(after)) {
                    delayMs = Number(after) * 1000;
                }
                if (remote?.retryable === true && response.status === 429) {
                    attempt = Math.min(attempt, WorkspaceFileDownloads.#attempts - 1);
                }
            } catch (error: unknown) {
                held.throwIfAborted();
                if (error instanceof TransportError) {
                    throw error;
                }
                failure = new TransportError(
                    TransportErrorCode.Connection,
                    `The gateway could not be reached: ${WorkspaceFileDownloads.#text(error)}`,
                );
            }
            if (attempt >= WorkspaceFileDownloads.#attempts && !passes.restoring) {
                throw failure;
            }
            await WorkspaceFileDownloads.#delay(delayMs, held);
        }
    }

    static async #refusal(response: Response): Promise<WireError | undefined> {
        try {
            const body: unknown = await response.json();
            return typeof body === 'object' &&
                body !== null &&
                'error' in body &&
                wireError(body.error)
                ? body.error
                : undefined;
        } catch {
            /** A proxy answered instead of the gateway. */
            return undefined;
        }
    }

    static async #delay(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
        signal?.throwIfAborted();
        const done: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const stop = (): void => done.reject(signal?.reason);
        const timer: ReturnType<typeof setTimeout> = setTimeout(
            (): void => done.resolve(undefined),
            Math.min(milliseconds, WorkspaceFileDownloads.#maximumDelayMs),
        );
        signal?.addEventListener('abort', stop, { once: true });
        try {
            await done.promise;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
        }
    }

    static #backoff(attempt: number): number {
        return 250 * 2 ** (attempt - 1);
    }

    static #unexpected(): TransportError {
        return new TransportError(
            TransportErrorCode.Protocol,
            'The gateway answered the download with something else',
        );
    }

    static #text(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
