import type { ClientConnection } from './ClientConnection.js';
import type {
    ConversationDataUpload,
    ConversationDataFile,
} from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadContext } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import type { DataUploadTransfer } from 'nexa-protocol/analytics/DataUploadTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { DataUploadOptions } from '../interface/DataUploadOptions.js';
import {
    DataUploadFailure,
    DataUploadFailureState,
    type DataUploadOriginal,
} from './DataUploadFailure.js';
import { DataUploadParts } from './DataUploadParts.js';

/** Browser/Node bulk upload sends direct HTTP parts with exact acknowledgments to one immutable conversation target. */
export class DataUploadClient {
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
        let upload: ConversationDataUpload | null = null;
        try {
            const candidate: ConversationDataUpload = await client.call(
                Method.DataUploadStart,
                original,
                options.signal === undefined ? {} : { signal: options.signal },
            );
            if (
                candidate.filename !== filename ||
                candidate.byteLength !== original.byteLength ||
                !this.#sameContext(candidate.context, context) ||
                BigInt(candidate.offset) > BigInt(length) ||
                ((candidate.state === 'publishing' ||
                    candidate.state === 'complete' ||
                    candidate.state === 'unconfirmed') &&
                    candidate.offset !== original.byteLength)
            ) {
                throw new Error('Gateway returned another upload original');
            }
            upload = candidate;
            options.onStarted?.(upload);
            if (upload.state === 'canceled') {
                throw new Error('The original upload is canceled');
            }
            let published: ConversationDataFile | null = null;
            if (upload.state === 'receiving') {
                const transfer: DataUploadTransfer | undefined = upload.transfer;
                if (client.hello.features.httpDataUploads !== true || transfer === undefined) {
                    throw new Error('File uploads require an updated NEXA gateway');
                }
                const started: ConversationDataUpload = upload;
                options.onProgress?.(BigInt(started.offset), BigInt(length));
                published = await DataUploadParts.send({
                    origin: client.httpOrigin,
                    source,
                    uploadId: started.id,
                    offset: Number(BigInt(started.offset)),
                    transfer,
                    renew: (): Promise<DataUploadTransfer> =>
                        this.#renew(client, original, started, options.signal),
                    onProgress: (uploaded: bigint): void => {
                        options.onProgress?.(uploaded, BigInt(length));
                    },
                    signal: options.signal,
                });
            }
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
                throw new Error('Gateway returned another completed source');
            }
            return result;
        } catch (error: unknown) {
            if (upload !== null && upload.state !== 'complete') {
                try {
                    await client.call(
                        Method.DataUploadCancel,
                        { id: upload.id },
                        { timeoutMs: 5000 },
                    );
                } catch {
                    /** A failed cleanup request preserves its exact original; it never authorizes a fresh source. */
                }
            }
            throw new DataUploadFailure(
                original,
                upload?.id ?? null,
                upload?.state === 'canceled'
                    ? DataUploadFailureState.Canceled
                    : DataUploadFailureState.Unconfirmed,
                error,
            );
        }
    }
    /** Starting the same original again answers with the same upload and a fresh transfer. */
    static async #renew(
        client: ClientConnection,
        original: DataUploadOriginal,
        upload: ConversationDataUpload,
        signal: AbortSignal | undefined,
    ): Promise<DataUploadTransfer> {
        const again: ConversationDataUpload = await client.call(
            Method.DataUploadStart,
            original,
            signal === undefined ? {} : { signal },
        );
        if (
            again.id !== upload.id ||
            again.state !== 'receiving' ||
            again.transfer === undefined ||
            !this.#sameContext(again.context, upload.context)
        ) {
            throw new Error('Gateway did not renew the upload transfer');
        }
        return again.transfer;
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
