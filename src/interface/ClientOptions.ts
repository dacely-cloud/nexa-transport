import type { UserRegion } from 'nexa-protocol/agent/RegionalContextTypes.js';
import type { Scope } from 'nexa-protocol/gateway/GatewayScopeTypes.js';
import type { ReceivedAttachment } from 'nexa-protocol/media/BinaryMedia.js';

/** Metadata sent in the Nexa connect handshake. */
export interface ClientIdentity {
    /** Stable application or installation identifier. */
    readonly id: string;
    /** Application version. */
    readonly version: string;
    /** Runtime description for gateway operators. */
    readonly platform: string;
    /**
     * Never receive a delivered file's bytes over the WebSocket: fetch them from the descriptor's
     * `download` path with {@link NexaClient.downloadUrl}, or with downloadSessionFile once it expired.
     */
    readonly metadataOnlyAttachments?: boolean;
    /** False skips background VM wake for stateless clients. It grants no execution authority. */
    readonly workspace?: boolean;
    /** Overrides the hello's declaration that this client receives files the agent sends; see {@link ClientOptions.onAttachment}. */
    readonly acceptsAttachments?: boolean;
    /** The version of an installed app, such as `0.1.63`. A gateway may refuse one that is too old. It grants nothing. */
    readonly app?: string;
}

/** Browser and Node.js connection configuration. Credentials stay in memory. */
export interface ClientOptions {
    /** Override coarse browser regional hints, or null to disable automatic hints. */
    readonly userRegion?: UserRegion | null;
    /** ws(s) endpoint, or an http(s) URL converted to ws(s). */
    readonly url: string;
    /** Nexa token, or a previously provisioned device token. */
    readonly apiKey?: string;
    /** Obtains a fresh single-use token for every socket, including reconnects. Mutually exclusive with other credentials. A lost connection is tried again after any failure here except a TransportError that is Remote and not retryable, which says that the account was refused. */
    readonly tokenProvider?: () => Promise<string>;
    /** Stable device id for paired-device authentication. */
    readonly deviceId?: string;
    /** Display name when requesting device pairing. */
    readonly deviceName?: string;
    /** Single-use pairing code issued by the operator. */
    readonly pairingCode?: string;
    /** Requested subset of scopes; the server remains authoritative. */
    readonly scopes?: readonly Scope[];
    /** Receives exceptions raised by application event listeners. */
    readonly onListenerError?: (error: Error) => void;
    /** Client identity for gateway diagnostics. */
    readonly client?: ClientIdentity;
    /** Receives files from the first connection on; the hello declares that this client accepts the files the agent sends while any attachment handler is registered. */
    readonly onAttachment?: (attachment: ReceivedAttachment) => void | Promise<void>;
    /** Deadline for opening and authenticating the connection; default 15000. */
    readonly connectTimeoutMs?: number;
    /** Per-RPC response deadline. Defaults to 60 seconds, or 15 minutes for voice uploads and transcription. */
    readonly requestTimeoutMs?: number;
    /** Maximum inbound and outbound JSON frame bytes; default 16 MiB. */
    readonly maxMessageBytes?: number;
    /** Maximum working memory for reassembly, decoding and unfinished attachment consumers; defaults to twice the maximum transfer size and may be lowered. */
    readonly maxInboundBytes?: number;
    /** Maximum concurrent pending RPCs; default 64. */
    readonly maxPendingRequests?: number;
    /** Maximum active streaming turns, including acknowledged turns; default 64. */
    readonly maxActiveStreams?: number;
    /** Reconnect after established connections drop, within three seconds of each try for about a minute, then up to 30 seconds apart. Default true. Initial connection failures still reject. */
    readonly reconnect?: boolean;
    /** Cancels the initial connection attempt. */
    readonly signal?: AbortSignal;
}

/** Optional deadline and cancellation for an individual RPC. */
export interface CallOptions {
    /** Cancels local waiting; mutating RPCs may already have executed. */
    readonly signal?: AbortSignal;
    /** Deadline in milliseconds. */
    readonly timeoutMs?: number;
}
