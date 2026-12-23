import type { CallOptions } from './ClientOptions.js';
/** Resource and cancellation controls for a streaming turn. */
export interface StreamOptions extends CallOptions {
    /** Maximum unread events before iteration ends with a `limit` error; default 256. The run goes on. */
    readonly maxBufferedEvents?: number;
    /** Maximum unread JSON event bytes, with the same effect; default 8 MiB. */
    readonly maxBufferedBytes?: number;
    /** Maximum overall turn duration; default one hour. Pass null to leave completion to the server. */
    readonly turnTimeoutMs?: number | null;
    /**
     * Keeps the stream through lost connections the client restores: a gateway that resumes the
     * run (a Maestro run after a gateway restart, or on another replica once the client is back)
     * continues it under the same stream id. After restoring the conversation subscription, the
     * client can recover a retained terminal receipt missed while disconnected. A definitive loss
     * of access to that conversation ends its local observer. Pair it with keyed attached environments.
     */
    readonly resumable?: boolean;
}
