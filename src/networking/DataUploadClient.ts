// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { DataUploadAnswerState } from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { WorkspaceUploadPlace } from 'nexa-protocol/workspace/BrowserFilesTypes.js';
import type {
    DataUploadOptions,
    DataUploadProgressOptions,
} from '../interface/DataUploadOptions.js';
import type { ClientConnection } from './ClientConnection.js';
import {
    DataUploadFailure,
    DataUploadTargetRequired,
    type DataUploadOriginal,
} from './DataUploadFailure.js';
import { DataUploadParts, type DataUploadEnd } from './DataUploadParts.js';
import type { DataUploadPasses } from './DataUploadPasses.js';
import type { DataUploadQueue } from './DataUploadQueue.js';

/** Sends files over HTTP for a signed-in connection. */
export class DataUploadClient {
    /**
     * Opens the connection a file will go over, which is not the one of the client's calls.
     *
     * @remarks
     * A new connection costs the first file several round trips. An upload that finds none opens
     * its own, so a failure here says nothing.
     */
    public static async open(client: ClientConnection): Promise<void> {
        try {
            await fetch(client.httpOrigin + DATA_UPLOAD.path, {
                method: 'HEAD',
                credentials: 'omit',
                redirect: 'error',
            });
        } catch {
            /** The upload itself reports a gateway that cannot be reached. */
        }
    }

    /** Sends one file of a conversation; see `NexaClient.uploadData`. */
    public static async upload(
        client: ClientConnection,
        passes: DataUploadPasses,
        queue: DataUploadQueue,
        source: Blob,
        filename: string,
        options: DataUploadOptions,
    ): Promise<ConversationDataFile> {
        const original: DataUploadOriginal = DataUploadClient.#original(
            structuredClone(options.target),
            filename,
            source,
            options,
        );
        const end: DataUploadEnd = await DataUploadClient.#send(
            client,
            passes,
            queue,
            source,
            original,
            options,
        );
        if (end.state !== DataUploadAnswerState.Ready) {
            throw new DataUploadFailure(original, new TypeError('The gateway named no file'));
        }
        return end.file;
    }

    /** Sends one file into Files; see `NexaClient.uploadWorkspaceFile`. */
    public static async uploadWorkspaceFile(
        client: ClientConnection,
        passes: DataUploadPasses,
        queue: DataUploadQueue,
        source: Blob,
        place: WorkspaceUploadPlace,
        options: DataUploadProgressOptions,
    ): Promise<void> {
        await DataUploadClient.#send(
            client,
            passes,
            queue,
            source,
            DataUploadClient.#original(
                { file: structuredClone(place) },
                place.path.slice(place.path.lastIndexOf('/') + 1),
                source,
                options,
            ),
            options,
        );
    }

    static #original(
        target: DataUploadOriginal['target'],
        filename: string,
        source: Blob,
        { requestId }: DataUploadProgressOptions,
    ): DataUploadOriginal {
        return Object.freeze({ target, requestId, filename, byteLength: String(source.size) });
    }

    static async #send(
        client: ClientConnection,
        passes: DataUploadPasses,
        queue: DataUploadQueue,
        source: Blob,
        original: DataUploadOriginal,
        { signal, onProgress, onWaiting }: DataUploadProgressOptions,
    ): Promise<DataUploadEnd> {
        signal?.throwIfAborted();
        try {
            return await DataUploadParts.send({
                origin: client.httpOrigin,
                source,
                original,
                passes,
                queue,
                onProgress: (uploaded: bigint): void => onProgress?.(uploaded, BigInt(source.size)),
                onWaiting: (waiting: boolean): void => onWaiting?.(waiting),
                signal,
            });
        } catch (error: unknown) {
            if (signal?.aborted === true) {
                await DataUploadClient.#withdraw(client, original);
                throw new DataUploadFailure(original, signal.reason);
            }
            throw error instanceof DataUploadTargetRequired
                ? error
                : new DataUploadFailure(original, error);
        }
    }

    /** Removes what the gateway stored of a file its sender no longer wants. */
    static async #withdraw(
        client: ClientConnection,
        { requestId, target }: DataUploadOriginal,
    ): Promise<void> {
        try {
            await client.call(
                Method.DataUploadCancel,
                { requestId, ...('file' in target ? { file: target.file } : {}) },
                { timeoutMs: 5000 },
            );
        } catch {
            /** The sender is done with the file either way; the gateway expires unfinished files. */
        }
    }
}
