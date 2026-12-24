// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadDestination } from 'nexa-protocol/analytics/ConversationUploadRequests.js';

/** How the sender of one file names and follows it. */
export interface DataUploadProgressOptions {
    /**
     * The identity of this file.
     *
     * @remarks
     * Calling again with the same identity, target, name and size continues the file or returns
     * it when it is already stored, so it is never stored twice.
     */
    readonly requestId: string;
    /** Withdraws the file: its requests stop and the gateway removes what it stored of it. */
    readonly signal?: AbortSignal;
    /** Reports the bytes the gateway acknowledged, never bytes that were only sent. */
    readonly onProgress?: (uploadedBytes: bigint, totalBytes: bigint) => void;
    /**
     * Tells whether the file waits for its turn behind other files or is on its way.
     *
     * @remarks
     * Called with true when nothing of the file moves because this client or the gateway has no
     * place for it, and with false when some of it is sent again. A file that never waits is
     * never reported.
     */
    readonly onWaiting?: (waiting: boolean) => void;
}

/** Where one file of a conversation goes and how its sender follows it. */
export interface DataUploadOptions extends DataUploadProgressOptions {
    /**
     * An existing conversation at the destination last seen for it, or a new one.
     *
     * @remarks
     * Files that name the same creation land in the same new conversation; the returned file's
     * `context` names it.
     */
    readonly target: DataUploadDestination;
}
