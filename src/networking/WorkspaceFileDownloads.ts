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
} from '../interface/WorkspaceFileDownloadOptions.js';
import type { ClientConnection } from './ClientConnection.js';
import type { DataUploadGrant, DataUploadPasses } from './DataUploadPasses.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** What a file read so far has brought. */
interface GatheredFile {
    readonly chunks: Uint8Array<ArrayBuffer>[];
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
        { signal, onProgress }: WorkspaceFileReadOptions,
    ): Promise<Blob> {
        const gathered: GatheredFile = {
            chunks: [],
            received: 0,
            byteLength: undefined,
            revision: undefined,
        };
        for (let attempt: number = 1; ; attempt += 1) {
            const { revision, received }: GatheredFile = gathered;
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
            const broken: BrokenRead | null = await WorkspaceFileDownloads.#gather(
                response,
                gathered,
                onProgress,
            );
            if (broken === null) {
                const blob: Blob = new Blob(gathered.chunks);
                if (received === 0) {
                    await WorkspaceFileDownloads.#compare(client, response, blob, signal);
                }
                return blob;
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
     * Takes the bytes of one answer.
     *
     * @returns Null once the file is whole.
     * @throws When the answer does not go on with this file, or the file is too large for memory.
     */
    static async #gather(
        response: Response,
        gathered: GatheredFile,
        onProgress: WorkspaceFileReadOptions['onProgress'],
    ): Promise<BrokenRead | null> {
        const rest: number = Number(response.headers.get('content-length') ?? Number.NaN);
        const revision: string | undefined = /^"([^"]+)"$/u.exec(
            response.headers.get('etag') ?? '',
        )?.[1];
        const { body }: Response = response;
        const total: number = gathered.received + rest;
        if (
            !Number.isSafeInteger(rest) ||
            revision === undefined ||
            body === null ||
            (gathered.revision !== undefined &&
                (gathered.revision !== revision || gathered.byteLength !== total))
        ) {
            await body?.cancel();
            throw WorkspaceFileDownloads.#unexpected();
        }
        if (total > WORKSPACE_FILES.memoryBytes) {
            await body.cancel();
            throw new TransportError(
                TransportErrorCode.Limit,
                `A file above ${String(WORKSPACE_FILES.memoryBytes / 1024 ** 2)} MB can only be saved by the browser's own download`,
            );
        }
        gathered.revision = revision;
        gathered.byteLength = total;
        const before: number = gathered.received;
        const reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> = body.getReader();
        try {
            for (;;) {
                const step: ReadableStreamReadResult<Uint8Array<ArrayBuffer>> = await reader.read();
                if (step.done) {
                    break;
                }
                gathered.chunks.push(step.value);
                gathered.received += step.value.byteLength;
                onProgress?.(BigInt(gathered.received), BigInt(total));
            }
        } catch (error: unknown) {
            return { cause: error, progressed: gathered.received > before };
        }
        return gathered.received === total
            ? null
            : {
                  cause: new Error('The connection ended early'),
                  progressed: gathered.received > before,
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
        response: Response,
        blob: Blob,
        signal: AbortSignal | undefined,
    ): Promise<void> {
        const id: string | null = response.headers.get(WORKSPACE_FILES.downloadHeader);
        if (id === null) {
            throw WorkspaceFileDownloads.#unexpected();
        }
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
