// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { AttachedEnvironmentErrorCode } from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';

/** Extra facts an error answer can carry. */
export interface AttachedEnvironmentFailureOptions {
    /**
     * Only for a failed promote: the source may have been partly changed and could not be
     * restored. Leave it out whenever the source is unchanged.
     */
    readonly partial?: boolean;
}

/**
 * Thrown by an attached environment handler to answer with an error result.
 *
 * @remarks
 * `not-found` reports a missing path or program, `denied` a refusal, `unsupported` an operation
 * this environment can never perform, `unavailable` one it cannot perform now, and `failed`
 * anything else. Any other error a handler throws is answered as `failed` with its message.
 */
export class AttachedEnvironmentFailure extends Error {
    /** The error code sent to Nexa. */
    public readonly code: AttachedEnvironmentErrorCode;
    /** Whether a failed promote may have partly changed the source. */
    public readonly partial: boolean;

    /** Describes why the operation did not run or did not finish. */
    public constructor(
        code: AttachedEnvironmentErrorCode,
        message: string,
        options: AttachedEnvironmentFailureOptions = {},
    ) {
        super(message);
        this.name = 'AttachedEnvironmentFailure';
        this.code = code;
        this.partial = options.partial === true;
    }
}
