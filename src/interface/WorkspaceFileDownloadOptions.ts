// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { WorkspaceDownloadLink } from 'nexa-protocol/workspace/WorkspaceFileDownloads.js';

/** An address of one generation of one file, which only this browser can open. */
export interface WorkspaceFileLink extends WorkspaceDownloadLink {
    /** The whole address, for a navigation of the page or an anchor with `download`. */
    readonly url: string;
}

/** How a page follows a file it reads into memory. */
export interface WorkspaceFileReadOptions {
    /** Ends the transfer. */
    readonly signal?: AbortSignal;
    readonly onProgress?: (receivedBytes: bigint, totalBytes: bigint) => void;
}

/**
 * Takes the next bytes of a file, of which there are `total` in all.
 *
 * @remarks
 * The next bytes come only after it answered, so a slow disk slows the line and fills no memory.
 *
 * @returns False when the caller needs no more of the file
 */
export type WorkspaceFileWriter = (
    bytes: Uint8Array<ArrayBuffer>,
    total: bigint,
) => boolean | Promise<boolean>;
