// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ClientConnection } from './ClientConnection.js';
import type {
    ConversationDataUpload,
    ConversationDataFile,
} from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadContext } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { DataUploadOptions } from '../interface/DataUploadOptions.js';
import {
    DataUploadFailure,
    DataUploadFailureState,
    type DataUploadOriginal,
} from './DataUploadFailure.js';
import { TransportError, TransportErrorCode } from './TransportError.js';
import { DataUploadExpired, DataUploadParts } from './DataUploadParts.js';

/** Browser/Node bulk upload sends direct HTTP parts with exact acknowledgments to one immutable conversation target. */
export class DataUploadClient {
    static readonly #renewals: number = 3;
    /** Times in a row that an upload is taken up again without one more byte arriving. */
    static readonly #recoveries: number = 3;

    /** New byte admission never infers a target or uses a replacement identity after an uncertain response. */
    public static async upload(
        client: ClientConnection,
        source: Blob,
        filename: string,
        options: DataUploadOptions,
    ): Promise<ConversationDataFile> {
        options.signal?.throwIfAborted();
        const length: number = source.size;
        if (!Number.isSafeInteger(length) || length < 0) {
            throw new Error('Invalid exact upload byte length');
        }
        const context: DataUploadContext = Object.freeze({
            sessionId: options.context.sessionId,
            selectionRevision: options.context.selectionRevision,
            ownerSha256: options.context.ownerSha256,
        });
        const original: DataUploadOriginal = Object.freeze({
            context,
            requestId: options.requestId,
            filename,
            byteLength: String(length),
        });
        const total: bigint = BigInt(length);
        let reported: bigint = -1n;
        const progress = (bytes: bigint): void => {
            if (bytes > reported) {
                reported = bytes;
                options.onProgress?.(bytes, total);
            }
        };
        let upload: ConversationDataUpload | null = null;
        let partFailure: TransportError | null = null;
        let renewed: number = 0;
        let recovered: number = 0;
        let prefix: bigint = 0n;
        for (;;) {
            let sending: boolean = false;
            try {
                const previous: ConversationDataUpload | null = upload;
                upload = await this.#start(client, original, previous, prefix, options);
                if (
                    partFailure !== null &&
                    previous !== null &&
                    upload.state === 'receiving' &&
                    BigInt(upload.offset) <= BigInt(previous.offset)
                ) {
                    throw partFailure;
                }
                if (previous !== null && BigInt(upload.offset) > BigInt(previous.offset)) {
                    recovered = 0;
                }
                options.onStarted?.(upload);
                if (upload.state === 'canceled') {
                    throw new Error('The original upload is canceled');
                }
                prefix = BigInt(upload.offset);
                progress(prefix);
                sending = upload.state === 'receiving' && prefix < total;
                const published: ConversationDataFile | null = sending
                    ? await this.#send(client, upload, source, options.signal, progress)
                    : null;
                sending = false;
                prefix = total;
                const result: ConversationDataFile =
                    published ??
                    (await client.call(
                        Method.DataUploadFinish,
                        { id: upload.id },
                        {
                            timeoutMs: 21600000,
                            ...(options.signal === undefined ? {} : { signal: options.signal }),
                        },
                    ));
                if (
                    result.id !== upload.id ||
                    result.filename !== filename ||
                    result.byteLength !== original.byteLength ||
                    result.offset !== original.byteLength ||
                    result.state !== 'complete' ||
                    !this.#sameContext(result.context, context)
                ) {
                    throw new TransportError(
                        TransportErrorCode.Protocol,
                        'Gateway returned another completed source',
                    );
                }
                return result;
            } catch (error: unknown) {
                if (
                    error instanceof DataUploadExpired &&
                    renewed < this.#renewals &&
                    options.signal?.aborted !== true
                ) {
                    renewed += 1;
                    partFailure = null;
                    continue;
                }
                if (options.signal?.aborted !== true && this.#recoverable(error)) {
                    const held: boolean = client.connected;
                    const allowed: number = held ? 1 : this.#recoveries;
                    if (
                        recovered < allowed &&
                        (held || (await this.#restored(client, options.signal)))
                    ) {
                        recovered += 1;
                        partFailure = held && sending ? error : null;
                        continue;
                    }
                }
                if (
                    upload?.state === 'receiving' &&
                    (options.signal?.aborted === true || (sending && this.#refused(error)))
                ) {
                    try {
                        await client.call(
                            Method.DataUploadCancel,
                            { id: upload.id },
                            { timeoutMs: 5000 },
                        );
                    } catch {
                        /** Cleanup cannot prove the remote state. Only a later admission can do so. */
                    }
                }
                throw new DataUploadFailure(
                    original,
                    upload?.id ?? options.uploadId ?? null,
                    upload?.state === 'canceled'
                        ? DataUploadFailureState.Canceled
                        : DataUploadFailureState.Unconfirmed,
                    options.signal?.aborted === true ? options.signal.reason : error,
                );
            }
        }
    }

    /** Waits as long as the client tries to connect again. Cancellation or its giving up ends the wait. */
    static async #restored(
        client: ClientConnection,
        signal: AbortSignal | undefined,
    ): Promise<boolean> {
        if (!client.reconnecting || signal?.aborted === true) {
            return false;
        }
        const restored: PromiseWithResolvers<boolean> = Promise.withResolvers<boolean>();
        const stop = (): void => restored.resolve(false);
        const release: () => void = client.onReconnect((): void => restored.resolve(true));
        let subscribing: boolean = true;
        const detach: () => void = client.onClose((): void => {
            if (!subscribing && !client.reconnecting) {
                stop();
            }
        });
        subscribing = false;
        signal?.addEventListener('abort', stop, { once: true });
        try {
            return await restored.promise;
        } finally {
            signal?.removeEventListener('abort', stop);
            detach();
            release();
        }
    }

    /** Recheck the entire declaration, including the server identity, on every admission. */
    static async #start(
        client: ClientConnection,
        original: DataUploadOriginal,
        previous: ConversationDataUpload | null,
        prefix: bigint,
        options: DataUploadOptions,
    ): Promise<ConversationDataUpload> {
        const signal: AbortSignal | undefined = options.signal;
        signal?.throwIfAborted();
        const candidate: ConversationDataUpload = await client.call(
            Method.DataUploadStart,
            // A gateway that knows nothing of this refuses the question.
            client.hello.features.methods.includes(Method.AccountStorage)
                ? { ...original, direct: true }
                : original,
            signal === undefined ? {} : { signal },
        );
        if (
            (options.uploadId !== undefined && candidate.id !== options.uploadId) ||
            (previous !== null &&
                (candidate.id !== previous.id ||
                    (previous.state !== 'receiving' && candidate.state === 'receiving'))) ||
            candidate.filename !== original.filename ||
            candidate.byteLength !== original.byteLength ||
            !this.#sameContext(candidate.context, original.context) ||
            BigInt(candidate.offset) > BigInt(original.byteLength) ||
            (candidate.state === 'receiving' && BigInt(candidate.offset) < prefix) ||
            ((candidate.state === 'publishing' ||
                candidate.state === 'complete' ||
                candidate.state === 'unconfirmed') &&
                candidate.offset !== original.byteLength)
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Gateway returned another upload original',
            );
        }
        return candidate;
    }

    /** Each part has its own bounded retries. A new pass may only start from the durable prefix. */
    static async #send(
        client: ClientConnection,
        upload: ConversationDataUpload,
        source: Blob,
        signal: AbortSignal | undefined,
        onProgress: (uploaded: bigint) => void,
    ): Promise<ConversationDataFile | null> {
        if (upload.transfer === undefined) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'The gateway offered no transfer for the upload bytes',
            );
        }
        return DataUploadParts.send({
            origin: client.httpOrigin,
            source,
            uploadId: upload.id,
            offset: Number(BigInt(upload.offset)),
            transfer: upload.transfer,
            onProgress,
            signal,
        });
    }

    /** An unconfirmed publication or an explicit refusal never permits automatic replay. */
    static #recoverable(error: unknown): error is TransportError {
        return (
            error instanceof TransportError &&
            !(error instanceof DataUploadExpired) &&
            (error.code === TransportErrorCode.Closed ||
                error.code === TransportErrorCode.Connection ||
                error.code === TransportErrorCode.Timeout ||
                (error.remote?.retryable === true &&
                    error.remote.code !== 'delivery-unconfirmed' &&
                    !error.remote.retryAfterMs))
        );
    }

    /** Retire rejected byte streams, preserving interrupted originals and every pending publication. */
    static #refused(error: unknown): boolean {
        return (
            error instanceof TransportError &&
            (error.code === TransportErrorCode.Protocol ||
                (error.remote?.retryable === false &&
                    (error.remote.code === 'forbidden' || error.remote.code === 'invalid-request')))
        );
    }
    /** Comparison fields are public freshness commitments; server authorization remains independent. */
    static #sameContext(left: DataUploadContext, right: DataUploadContext): boolean {
        return (
            left.sessionId === right.sessionId &&
            left.selectionRevision === right.selectionRevision &&
            left.ownerSha256 === right.ownerSha256
        );
    }
}
