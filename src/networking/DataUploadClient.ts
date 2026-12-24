// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { DataUploadOptions } from '../interface/DataUploadOptions.js';
import type { ClientConnection } from './ClientConnection.js';
import {
    DataUploadFailure,
    DataUploadTargetRequired,
    type DataUploadOriginal,
} from './DataUploadFailure.js';
import { DataUploadParts } from './DataUploadParts.js';
import type { DataUploadPasses } from './DataUploadPasses.js';

/** Sends files over HTTP for a signed-in connection. */
export class DataUploadClient {
    /** Sends one file; see `NexaClient.uploadData`. */
    public static async upload(
        client: ClientConnection,
        passes: DataUploadPasses,
        source: Blob,
        filename: string,
        options: DataUploadOptions,
    ): Promise<ConversationDataFile> {
        const { target, requestId, signal, onProgress }: DataUploadOptions = options;
        signal?.throwIfAborted();
        const original: DataUploadOriginal = Object.freeze({
            target: structuredClone(target),
            requestId,
            filename,
            byteLength: String(source.size),
        });
        try {
            return await DataUploadParts.send({
                origin: client.httpOrigin,
                source,
                original,
                passes,
                onProgress: (uploaded: bigint): void => onProgress?.(uploaded, BigInt(source.size)),
                signal,
            });
        } catch (error: unknown) {
            if (signal?.aborted === true) {
                await DataUploadClient.#withdraw(client, requestId);
                throw new DataUploadFailure(original, signal.reason);
            }
            throw error instanceof DataUploadTargetRequired
                ? error
                : new DataUploadFailure(original, error);
        }
    }

    /** Removes what the gateway stored of a file its sender no longer wants. */
    static async #withdraw(client: ClientConnection, requestId: string): Promise<void> {
        try {
            await client.call(Method.DataUploadCancel, { requestId }, { timeoutMs: 5000 });
        } catch {
            /** The sender is done with the file either way; the gateway expires unfinished files. */
        }
    }
}
