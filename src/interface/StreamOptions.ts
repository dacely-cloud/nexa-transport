import type { CallOptions } from './ClientOptions.js';
/** Resource and cancellation controls for a streaming turn. */
export interface StreamOptions extends CallOptions {
    /** Maximum unread events before cancelling; default 256. */
    readonly maxBufferedEvents?: number;
    /** Maximum unread JSON event bytes; default 8 MiB. */
    readonly maxBufferedBytes?: number;
    /** Maximum overall turn duration; default one hour. Pass null to leave completion to the server. */
    readonly turnTimeoutMs?: number | null;
    /**
     * Keeps the stream through lost connections the client restores: a gateway that resumes the
     * run (a Maestro run after a gateway restart, or on another replica once the client is back)
     * continues it under the same stream id, so the turn ends only with its own end event, or
     * when the client stops reconnecting. Pair it with keyed attached environments.
     */
    readonly resumable?: boolean;
}
