// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadDestination } from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import type { DataUploadTarget } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';

/** What a file was sent as; sending the same again continues it. */
export interface DataUploadOriginal {
    readonly target: DataUploadDestination;
    readonly requestId: string;
    readonly filename: string;
    readonly byteLength: string;
}

/**
 * A file that did not arrive; its message is the reason, for the person to read.
 *
 * @remarks
 * The gateway keeps what it stored of the file, so another try with the same original continues it.
 */
export class DataUploadFailure extends Error {
    /** Describes the failure of `original`. */
    public constructor(
        public readonly original: DataUploadOriginal,
        cause: unknown,
    ) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
        this.name = 'DataUploadFailure';
    }
}

/**
 * The conversation has no destination for files yet, and nothing was stored.
 *
 * @remarks
 * The person chooses one of the target's destinations; the file is then sent again with the
 * chosen context.
 */
export class DataUploadTargetRequired extends Error {
    /** Carries the choices the gateway named for `original`. */
    public constructor(
        public readonly original: DataUploadOriginal,
        public readonly target: DataUploadTarget,
    ) {
        super('Choose where the files of this conversation go');
        this.name = 'DataUploadTargetRequired';
    }
}
