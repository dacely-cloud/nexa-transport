// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { ErrorCode } from 'nexa-protocol/core/ErrorTypes.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

interface ConversationAccessFailure extends TransportError {
    readonly remote: WireError;
}

/** A definitive refusal from an RPC scoped to a particular conversation. */
export function isConversationUnavailable(error: unknown): error is ConversationAccessFailure {
    return (
        error instanceof TransportError &&
        error.code === TransportErrorCode.Remote &&
        error.remote?.retryable === false &&
        (error.remote.code === ErrorCode.NotFound || error.remote.code === ErrorCode.Forbidden)
    );
}

/** Keeps the safe failure code without exposing why the conversation cannot be watched. */
export function conversationUnavailable(error: ConversationAccessFailure): TransportError {
    const message: string = 'Conversation unavailable';
    return new TransportError(TransportErrorCode.Remote, message, {
        code: error.remote.code,
        message,
        retryable: false,
    });
}
