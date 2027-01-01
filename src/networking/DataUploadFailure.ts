// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadContext } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import { TransportError } from './TransportError.js';

/** A proved cancellation differs from an unconfirmed transfer or publication. */
export const DataUploadFailureState = { Canceled: 'canceled', Unconfirmed: 'unconfirmed' } as const;
/** No timeout, disconnect or cancellation request alone proves native cleanup. */
export type DataUploadFailureState =
    (typeof DataUploadFailureState)[keyof typeof DataUploadFailureState];
/** Callers retain this exact original rather than constructing a replacement upload after uncertainty. */
export interface DataUploadOriginal {
    readonly context: DataUploadContext;
    readonly requestId: string;
    readonly filename: string;
    readonly byteLength: string;
}
/** Safe metadata supports explicit same-original recovery without exposing source bytes or account credentials. */
export class DataUploadFailure extends Error {
    /** The native source remains retained unless its state was authoritatively canceled. */
    public constructor(
        public readonly original: DataUploadOriginal,
        public readonly uploadId: string | null,
        public readonly state: DataUploadFailureState,
        cause: unknown,
    ) {
        super(
            state === DataUploadFailureState.Canceled
                ? 'This file upload was canceled. Select the file again to start a new upload.'
                : DataUploadFailure.#message(cause),
            { cause },
        );
        this.name = 'DataUploadFailure';
    }

    /** Expose the operation's failure category without including credentials or untrusted remote messages. */
    static #message(cause: unknown): string {
        if (cause instanceof TransportError) {
            switch (cause.remote?.code ?? cause.code) {
                case 'delivery-unconfirmed':
                    return 'The destination has not confirmed saving the file. Check the original upload before retrying.';
                case 'connection':
                case 'closed':
                case 'network':
                    return 'The connection was interrupted. Reconnect to resume the original upload.';
                case 'budget-exhausted':
                    // The gateway's own sentence says which limit is reached, with its numbers.
                    return typeof cause.remote?.details?.['storage'] === 'string'
                        ? cause.remote.message
                        : 'There is no room for this file.';
                case 'timeout':
                    return 'The upload timed out. Check the original upload for a saved file.';
                case 'forbidden':
                case 'denied':
                case 'auth':
                    return 'The destination refused access. Check your account and workspace permissions.';
                case 'protocol':
                    return 'The gateway returned an invalid upload response. Check the original upload.';
            }
        }
        return 'The upload could not be confirmed. Check the original upload before retrying.';
    }
}
