// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ConversationDataUpload } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadContext } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';

/** Controls one immutable, explicitly placed upload without adding source bytes to an agent request. */
export interface DataUploadOptions {
    /** Exact conversation/private-generation/provider comparison returned by authenticated target discovery. */
    readonly context: DataUploadContext;
    /** Retain this exact ID/context/declaration for acknowledgment recovery; never replace an uncertain original automatically. */
    readonly requestId: string;
    /** On recovery, require this previously acknowledged server ID before reading or canceling bytes. */
    readonly uploadId?: string;
    /** Cancels observation and requests cleanup of the exact unfinished source when known. */
    readonly signal?: AbortSignal;
    /** Reports acknowledged bytes, never queued or merely read bytes. */
    readonly onProgress?: (uploadedBytes: bigint, totalBytes: bigint) => void;
    /** Reports each admission, including renewals of the same original, before reading its bytes. */
    readonly onStarted?: (upload: ConversationDataUpload) => void;
}
