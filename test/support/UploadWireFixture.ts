// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadContext } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import type {
    DataUpload,
    DataUploadPosition,
    DataUploadTransfer,
} from 'nexa-protocol/analytics/DataUploadTypes.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import type { Request } from '../Support.js';

/** Fixed explicit placement is test-only metadata; no real account, host or workspace is contacted. */
export const uploadContext: DataUploadContext = {
    sessionId: 'chat',
    selectionRevision: 'c'.repeat(64),
    ownerSha256: 'd'.repeat(64),
};
/** The id every upload fixture uses. */
export const uploadId: string = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
/** A part endpoint offer for {@link uploadId}. */
export function uploadTransfer(
    partBytes: number,
    parallelParts: number,
    capability: string = 'c'.repeat(43),
): DataUploadTransfer {
    return {
        path: `/v1/uploads/${uploadId}`,
        capability,
        partBytes: String(partBytes),
        parallelParts,
        expiresAtMs: String(Date.now() + 60_000),
    };
}
/** A completed upload of `byteLength` bytes published at `path`. */
export function uploadedFile(filename: string, byteLength: number, path: string): JsonValue {
    return {
        id: uploadId,
        filename,
        byteLength: String(byteLength),
        chunkBytes: '196608',
        context: { ...uploadContext },
        state: 'complete',
        offset: String(byteLength),
        path,
        sha256: null,
    };
}
/** Current closed replies remain distinct for admission, offsets, completion and cancellation. */
export function uploadReply(
    request: Request,
    value: DataUpload | DataUploadPosition,
    transfer?: DataUploadTransfer,
): JsonValue {
    if (request.method === 'data.upload.cancel') {
        return { ok: true };
    }
    if (!('filename' in value)) {
        return { id: value.id, offset: value.offset };
    }
    const common = {
        id: value.id,
        filename: value.filename,
        byteLength: value.byteLength,
        chunkBytes: value.chunkBytes ?? '196608',
        context: { ...uploadContext },
    };
    if (request.method === 'data.upload.start') {
        return {
            ...common,
            state: 'receiving',
            offset: '0',
            ...(transfer === undefined ? {} : { transfer: { ...transfer } }),
        };
    }
    const path: string =
        'path' in value && typeof value.path === 'string' ? value.path : '/workspace/source.bin';
    return { ...common, state: 'complete', offset: value.byteLength, path, sha256: null };
}

/** Tests inspect the typed cause without unsafe framework matchers or discarding retained original metadata. */
export async function failedUpload(
    request: Promise<
        import('nexa-protocol/analytics/ConversationUploadTypes.js').ConversationDataFile
    >,
): Promise<import('../../src/networking/DataUploadFailure.js').DataUploadFailure> {
    try {
        await request;
    } catch (error: unknown) {
        const { DataUploadFailure } = await import('../../src/networking/DataUploadFailure.js');
        if (error instanceof DataUploadFailure) {
            return error;
        }
        throw error;
    }
    throw new Error('Expected an upload failure');
}
/** Native observations are surfaced without guessing an error class or encoding. */
export async function uploadFailureReason(
    request: Promise<
        import('nexa-protocol/analytics/ConversationUploadTypes.js').ConversationDataFile
    >,
): Promise<string> {
    const failure: import('../../src/networking/DataUploadFailure.js').DataUploadFailure =
        await failedUpload(request);
    if (!(failure.cause instanceof Error)) {
        throw failure;
    }
    return failure.cause.message;
}
