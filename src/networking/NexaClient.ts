import type {
    SessionWatcherParticipant,
    SessionWatcherParticipantsPage,
    SessionWatcherTick,
} from 'nexa-protocol/gateway/HistoryTypes.js';
import { EnvironmentResponseBudget } from './EnvironmentResponseBudget.js';
import type { ClientConnection } from './ClientConnection.js';
// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type {
    GatewayEvent,
    SequenceGap,
    ReceivedAudio,
    ReceivedTranscript,
    SavedHistorySnapshot,
    SessionSnapshot,
} from './ClientEvents.js';
import type { DeliveredAttachment } from 'nexa-protocol/media/DeliveredAttachment.js';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { SessionHistoryReader } from './SessionHistoryReader.js';
import { SessionArchiveRequests } from './SessionArchiveRequests.js';
import type { SessionHistoryRecord } from 'nexa-protocol/gateway/HistoryTypes.js';
import { DataUploadClient } from './DataUploadClient.js';
import { DataUploadPasses } from './DataUploadPasses.js';
import { DataUploadQueue } from './DataUploadQueue.js';
import { WorkspaceFileDownloads } from './WorkspaceFileDownloads.js';
import type {
    DataUploadOptions,
    DataUploadProgressOptions,
} from '../interface/DataUploadOptions.js';
import type {
    WorkspaceFileLink,
    WorkspaceFileReadOptions,
    WorkspaceFileWriter,
} from '../interface/WorkspaceFileDownloadOptions.js';
import type {
    BrowserFilesTarget,
    WorkspaceUploadPlace,
} from 'nexa-protocol/workspace/BrowserFilesTypes.js';
export { DataUploadFailure, DataUploadTargetRequired } from './DataUploadFailure.js';
export type { DataUploadOriginal } from './DataUploadFailure.js';
export type {
    DataUploadOptions,
    DataUploadProgressOptions,
} from '../interface/DataUploadOptions.js';
export type {
    WorkspaceFileLink,
    WorkspaceFileReadOptions,
    WorkspaceFileWriter,
} from '../interface/WorkspaceFileDownloadOptions.js';
import { materializeError, rethrow } from './ErrorStack.js';
import { BinaryChunks } from 'nexa-protocol/media/BinaryChunks.js';
import { InboundCapacity } from './InboundCapacity.js';
import { ClientResources } from './ClientResources.js';
import { conversationUnavailable, isConversationUnavailable } from './ConversationAccess.js';
import { InboundConsumerCredit } from './InboundConsumerCredit.js';
import { BinaryInputReservation } from 'nexa-protocol/media/BinaryInputReservation.js';
import { BinaryAdmissionError } from 'nexa-protocol/media/BinaryAdmissionError.js';
import type { BinaryChunkReceipt } from 'nexa-protocol/media/interface/BinaryChunkReceipt.js';
import { NexaMedia } from '../media/NexaMedia.js';
import { BinaryEnvelope } from 'nexa-protocol/media/BinaryEnvelope.js';
import {
    BinaryMedia,
    type ReceivedAttachment,
    type AttachmentProgress,
} from 'nexa-protocol/media/BinaryMedia.js';
export type { ReceivedAttachment } from 'nexa-protocol/media/BinaryMedia.js';
import {
    EventName,
    isEventData,
    savedStateEvents,
    type VoiceAudio,
    type VoiceEvent,
    type EventMap,
} from '../protocol/Events.js';
import type { StreamOptions } from '../interface/StreamOptions.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { UserRegion } from 'nexa-protocol/agent/RegionalContextTypes.js';
import type { StreamParams } from 'nexa-protocol/gateway/ProtocolTypes.js';
import { BrowserRegion } from './BrowserRegion.js';
import { TurnStream } from './TurnStream.js';
import type { CallOptions, ClientOptions } from '../interface/ClientOptions.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type {
    ConnectChallengeData,
    HelloOk,
    ParamsOf,
    ResultOf,
} from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import { methodValidators } from 'nexa-protocol/schema/MethodValidators.js';
import * as validators from 'nexa-protocol/schema/Validators.js';
import { PendingRequests } from './PendingRequests.js';
import { ReconnectSchedule } from './ReconnectSchedule.js';
import { GatewayPresence } from './GatewayPresence.js';
import { TransportError, TransportErrorCode } from './TransportError.js';
import { SessionFilePager } from './SessionFilePager.js';
import { GatewayVersion } from 'nexa-protocol/gateway/GatewayVersion.js';
import type { SessionFileListParams } from 'nexa-protocol/gateway/interface/SessionFileListParams.js';
import type { SessionFilePage } from 'nexa-protocol/gateway/interface/SessionFilePage.js';
import type {
    ArtifactOwnedShare,
    ArtifactShareListResult,
    ArtifactShareSetParams,
    ArtifactShareStatus,
    ArtifactShareTarget,
    ArtifactSnapshotPublication,
    ArtifactSnapshotSource,
} from 'nexa-protocol/artifacts/ArtifactShareTypes.js';
export { ArtifactShareVisibility } from 'nexa-protocol/artifacts/ArtifactShareTypes.js';
export { ArtifactSnapshotIdentity } from 'nexa-protocol/artifacts/ArtifactSnapshotIdentity.js';
import type {
    ConversationOwnedShare,
    ConversationShareListResult,
    ConversationShareSetParams,
    ConversationShareStatus,
    ConversationShareTarget,
} from 'nexa-protocol/session/ConversationShareTypes.js';
export type {
    ConversationOwnedShare,
    ConversationShareDescriptor,
    ConversationShareSetParams,
    ConversationShareStatus,
    ConversationShareTarget,
} from 'nexa-protocol/session/ConversationShareTypes.js';
export type {
    ArtifactOwnedShare,
    ArtifactShareSetParams,
    ArtifactShareStatus,
    ArtifactShareTarget,
    ArtifactSnapshotPublication,
    ArtifactSnapshotSource,
} from 'nexa-protocol/artifacts/ArtifactShareTypes.js';
import { RedTeamClient, type RedTeamRequestMap } from '../redteam/RedTeamClient.js';
import {
    RedTeamMethod,
    type RedTeamEffort,
    type RedTeamListPage,
    type RedTeamSnapshot,
} from 'nexa-protocol/redteam/RedTeamTypes.js';
import { RedTeamRequestCodec } from 'nexa-protocol/redteam/RedTeamRequestCodec.js';

/** Authenticated Nexa gateway connection shared by browsers and Node.js. */
export class NexaClient implements ClientConnection {
    static readonly #restoreWidth: number = 4;
    readonly #redTeam: RedTeamClient = new RedTeamClient({
        request: <M extends RedTeamMethod>(
            method: M,
            params: RedTeamRequestMap[M],
            options: CallOptions,
        ): Promise<unknown> => this.#requestRedTeam(method, params, options),
    });

    /** Red team controls share this authenticated connection and its request limits. */
    public get redTeam(): RedTeamClient {
        return this.#redTeam;
    }
    /** Older gateways remain usable while the red team controls stay unavailable. */
    public get supportsRedTeam(): boolean {
        return (
            this.connected &&
            Object.values(RedTeamMethod).every(
                (method: RedTeamMethod): boolean =>
                    this.#hello?.features.methods.includes(method) === true,
            )
        );
    }
    async #requestRedTeam<M extends RedTeamMethod>(
        method: M,
        params: RedTeamRequestMap[M],
        options: CallOptions,
    ): Promise<RedTeamEffort | RedTeamListPage | RedTeamSnapshot> {
        if (!this.connected) {
            throw new TransportError(TransportErrorCode.Closed, 'Client is not connected');
        }
        if (!this.supportsRedTeam) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Red team efforts require an updated NEXA gateway',
            );
        }
        switch (method) {
            case RedTeamMethod.Start:
                return this.call(Method.RedteamStart, RedTeamRequestCodec.start(params), options);
            case RedTeamMethod.List:
                return this.call(Method.RedteamList, RedTeamRequestCodec.list(params), options);
            case RedTeamMethod.Get:
                return this.call(Method.RedteamGet, RedTeamRequestCodec.get(params), options);
            case RedTeamMethod.Stop:
                return this.call(Method.RedteamStop, RedTeamRequestCodec.effort(params), options);
            case RedTeamMethod.Update:
                return this.call(Method.RedteamUpdate, RedTeamRequestCodec.update(params), options);
        }
    }
    /** Browser locale and timezone hints; returns undefined in server environments. */
    public static browserRegion(): UserRegion | undefined {
        return BrowserRegion.read();
    }
    /** Whether the gateway preserves the complete visible event stream. */
    public get supportsSessionHistory(): boolean {
        return this.#hello?.features.sessionHistory === true;
    }
    /** Whether session subscriptions announce durable history additions. */
    public get supportsSessionHistoryUpdates(): boolean {
        return this.#hello?.features.sessionHistoryUpdates === true;
    }
    /** Reads a fixed history snapshot without repeating any user input. */
    public async readHistory(id: string): Promise<readonly SessionHistoryRecord[]> {
        return (await this.readHistorySnapshot(id)).records;
    }
    /** Captures a complete snapshot or catches up from a previous complete boundary. */
    public readHistorySnapshot(
        id: string,
        cursor?: string,
        endCursor?: string,
        signal?: AbortSignal,
    ): Promise<SavedHistorySnapshot> {
        return SessionHistoryReader.snapshot(
            this,
            id,
            cursor,
            endCursor,
            Math.max(1, Math.min(2, Math.floor(this.#pending.limit / 2))),
            signal,
        );
    }
    /** Restores historical watcher identities in one owned chat. Each immutable window checks at most 64 exact ticks. */
    public async readWatcherParticipants(
        id: string,
        ticks: readonly SessionWatcherTick[],
        signal?: AbortSignal,
    ): Promise<readonly SessionWatcherParticipant[]> {
        if (ticks.length > 64) {
            throw new RangeError('Too many watcher identities');
        }
        if (
            ticks.length === 0 ||
            !this.hello.features.methods.includes(Method.SessionsWatcherParticipants)
        ) {
            return [];
        }
        const remaining: Map<string, SessionWatcherTick> = new Map(
            ticks.map((tick: SessionWatcherTick) => [tick.id, tick]),
        );
        if (remaining.size !== ticks.length) {
            throw new RangeError('Duplicate watcher identities');
        }
        const participants: SessionWatcherParticipant[] = [];
        let cursor: string | undefined;
        let endCursor: string | undefined;
        let sourceEndCursor: string | undefined;
        do {
            signal?.throwIfAborted();
            const page: SessionWatcherParticipantsPage = await this.call(
                Method.SessionsWatcherParticipants,
                {
                    id,
                    ticks: Array.from(remaining.values()),
                    ...(cursor === undefined ||
                    endCursor === undefined ||
                    sourceEndCursor === undefined
                        ? {}
                        : { cursor, endCursor, sourceEndCursor }),
                },
                signal === undefined ? {} : { signal },
            );
            if (
                (endCursor !== undefined &&
                    (page.endCursor !== endCursor || page.sourceEndCursor !== sourceEndCursor)) ||
                (page.nextCursor !== undefined &&
                    (BigInt(page.nextCursor) <= BigInt(cursor ?? '0') ||
                        BigInt(page.nextCursor) >= BigInt(page.endCursor)))
            ) {
                throw new Error('Invalid watcher history continuation');
            }
            const returned: Set<string> = new Set();
            for (const entry of page.participants) {
                const tick: SessionWatcherTick | undefined = remaining.get(entry.id);
                if (
                    tick === undefined ||
                    returned.has(entry.id) ||
                    tick.taskId !== entry.taskId ||
                    tick.builder !== entry.builder ||
                    !page.checkedIds.includes(entry.id)
                ) {
                    throw new Error('Unexpected watcher identity');
                }
                returned.add(entry.id);
                participants.push(entry);
            }
            for (const checked of page.checkedIds) {
                if (!remaining.delete(checked)) {
                    throw new Error('Unexpected checked watcher identity');
                }
            }
            endCursor = page.endCursor;
            sourceEndCursor = page.sourceEndCursor;
            cursor = page.nextCursor;
        } while (cursor !== undefined && remaining.size > 0);
        return participants;
    }

    /**
     * The URL that serves a delivered file's bytes to a plain GET, or undefined without one.
     *
     * @remarks
     * The path is resolved against this client's gateway, so it never names another host. The URL
     * is itself the authorization: fetch it without credentials or a referrer, and keep it private.
     * When the request fails, the file is still available from {@link NexaClient.downloadSessionFile}.
     */
    public downloadUrl(attachment: DeliveredAttachment): URL | undefined {
        if (
            attachment.download === undefined ||
            !/^\/v1\/files\/[A-Za-z0-9_-]{43}$/u.test(attachment.download)
        ) {
            return undefined;
        }
        const origin: URL = new URL(this.#url.origin);
        origin.protocol = origin.protocol === 'wss:' ? 'https:' : 'http:';
        return new URL(attachment.download, origin);
    }

    /** Restores original archived bytes through the account-scoped gateway. */
    public downloadSessionFile(
        id: string,
        attachmentId: string,
        signal?: AbortSignal,
        progress?: (receivedBytes: number, totalBytes: number) => void,
    ): Promise<ReceivedAttachment> {
        return SessionHistoryReader.download(this, id, attachmentId, signal, progress);
    }

    /** Whether this connected gateway advertises the artifact sharing controls. */
    public get supportsArtifactShares(): boolean {
        const methods: readonly string[] | undefined = this.#hello?.features.methods;
        return (
            this.connected &&
            methods?.includes(Method.ArtifactsShareGet) === true &&
            methods.includes(Method.ArtifactsShareSet) &&
            methods.includes(Method.ArtifactsShareRotate)
        );
    }

    /** Whether this connected gateway can list the authenticated owner's active links. */
    public get supportsArtifactShareList(): boolean {
        return (
            this.connected &&
            this.#hello?.features.methods.includes(Method.ArtifactsShareList) === true
        );
    }

    /** Lists active public links for the authenticated owner. */
    public async listArtifactShares(
        options: CallOptions = {},
    ): Promise<readonly ArtifactOwnedShare[]> {
        const result: ArtifactShareListResult = await this.call(
            Method.ArtifactsShareList,
            {},
            options,
        );
        return result.shares;
    }

    /** Reads the sharing setting and any current link token for one owned revision. */
    public getArtifactShare(
        target: ArtifactShareTarget,
        options: CallOptions = {},
    ): Promise<ArtifactShareStatus> {
        return this.call(Method.ArtifactsShareGet, target, options);
    }

    /** Sets the file's visibility. Private visibility immediately revokes its anonymous link. */
    public setArtifactShare(
        params: ArtifactShareSetParams,
        options: CallOptions = {},
    ): Promise<ArtifactShareStatus> {
        return this.call(Method.ArtifactsShareSet, params, options);
    }

    /** Replaces the current public link token and revokes the previous token. */
    public rotateArtifactShare(
        target: ArtifactShareTarget,
        options: CallOptions = {},
    ): Promise<ArtifactShareStatus> {
        return this.call(Method.ArtifactsShareRotate, target, options);
    }

    /** Whether this connected gateway advertises every conversation sharing control. */
    public get supportsConversationShares(): boolean {
        const methods: readonly string[] | undefined = this.#hello?.features.methods;
        return (
            this.connected &&
            methods?.includes(Method.SessionsShareGet) === true &&
            methods.includes(Method.SessionsShareList) &&
            methods.includes(Method.SessionsShareSet) &&
            methods.includes(Method.SessionsShareUpdate) &&
            methods.includes(Method.SessionsShareRotate)
        );
    }

    /** Lists the authenticated owner's active conversation links. */
    public async listConversationShares(
        options: CallOptions = {},
    ): Promise<readonly ConversationOwnedShare[]> {
        const result: ConversationShareListResult = await this.call(
            Method.SessionsShareList,
            {},
            options,
        );
        return result.shares;
    }

    /** Reads the sharing setting and any current link token of one owned conversation. */
    public getConversationShare(
        target: ConversationShareTarget,
        options: CallOptions = {},
    ): Promise<ConversationShareStatus> {
        return this.call(Method.SessionsShareGet, target, options);
    }

    /**
     * Publishes the conversation as it is now, or revokes its link.
     *
     * @remarks
     * Link visibility captures the current transcript once; later messages are not shared until
     * {@link updateConversationShare}. Private visibility immediately revokes the anonymous link.
     */
    public setConversationShare(
        params: ConversationShareSetParams,
        options: CallOptions = {},
    ): Promise<ConversationShareStatus> {
        return this.call(Method.SessionsShareSet, params, options);
    }

    /** Replaces a shared conversation's published transcript with its current state and keeps the link. */
    public updateConversationShare(
        target: ConversationShareTarget,
        options: CallOptions = {},
    ): Promise<ConversationShareStatus> {
        return this.call(Method.SessionsShareUpdate, target, options);
    }

    /** Replaces a shared conversation's link token and revokes the previous token. */
    public rotateConversationShare(
        target: ConversationShareTarget,
        options: CallOptions = {},
    ): Promise<ConversationShareStatus> {
        return this.call(Method.SessionsShareRotate, target, options);
    }

    /** Whether the gateway accepts explicitly selected reconstructed artifact bytes. */
    public get supportsArtifactSnapshots(): boolean {
        return (
            this.supportsArtifactShares &&
            this.hello.features.binaryMedia === true &&
            this.hello.features.methods.includes(Method.ArtifactsSharePublishSnapshot)
        );
    }

    /** Publishes a bounded source revision from an owned conversation via the raw byte transport. */
    public async publishArtifactSnapshot(
        source: ArtifactSnapshotSource,
        bytes: Uint8Array,
        options: CallOptions = {},
    ): Promise<ArtifactSnapshotPublication> {
        if (!this.connected) {
            throw new TransportError(TransportErrorCode.Closed, 'Client is not connected');
        }
        if (!this.supportsArtifactSnapshots) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Captured artifact sharing requires an updated NEXA gateway',
            );
        }
        try {
            return await this.#call(
                Method.ArtifactsSharePublishSnapshot,
                {
                    sessionId: source.sessionId,
                    filename: source.filename,
                    mimeType: source.mimeType,
                    data: '',
                },
                options,
                (requestId: string): Uint8Array<ArrayBuffer> =>
                    BinaryEnvelope.encodeArtifactSnapshot(requestId, source, bytes),
            );
        } catch (error: unknown) {
            rethrow(error);
        }
    }

    #socket: WebSocket;
    #detachSocket: (() => void) | undefined;
    readonly #url: URL;
    #disposed: boolean = false;
    #ready: boolean = false;
    #retryTimer: ReturnType<typeof setTimeout> | undefined;
    #restore: Promise<void> | undefined;
    #attempt: number = 0;
    readonly #presence: GatewayPresence = new GatewayPresence();
    readonly #subscriptions: Set<string> = new Set();
    readonly #reconnectListeners: Set<() => void> = new Set();
    readonly #inbound: InboundCapacity;
    readonly #uploads: Map<string, Uint8Array<ArrayBuffer>> = new Map();
    #uploadBytes: number = 0;
    readonly #answers: EnvironmentResponseBudget = new EnvironmentResponseBudget(
        (id: string, payload: string, size: number): void => {
            try {
                this.#sendPayload(payload, id, size);
            } catch (error: unknown) {
                this.#pending.reject(
                    id,
                    error instanceof Error ? error : new Error('Could not send answer'),
                );
            }
        },
    );
    #sending: boolean = false;
    #deliveryBytes: number = 0;
    #deliveries: number = 0;
    readonly #pending: PendingRequests;
    readonly #options: ClientOptions;
    readonly #attachments: Set<(attachment: ReceivedAttachment) => void | Promise<void>> =
        new Set();
    readonly #uploadPasses: DataUploadPasses = new DataUploadPasses(this);
    readonly #uploadQueue: DataUploadQueue = new DataUploadQueue();
    /** Files has turns of its own, so a file of a message never waits behind a folder. */
    readonly #filesQueue: DataUploadQueue = new DataUploadQueue();
    readonly #attachmentProgress: Set<(progress: AttachmentProgress) => void> = new Set();
    readonly #events: Set<(event: GatewayEvent) => void> = new Set();
    readonly #closeListeners: Set<(error: Error) => void> = new Set();
    readonly #gaps: Set<(gap: SequenceGap) => void> = new Set();
    #sequence: bigint = 0n;
    /** Last event reported as lost because no listener could read it; several can share one event. */
    #unreadable: bigint = 0n;
    #nextId: bigint = 0n;
    #hello: HelloOk | null = null;
    #closed: boolean = false;
    #challenge: ConnectChallengeData | null = null;
    #wake: (() => void) | undefined;
    #failure: Error | undefined;

    /** Opens a socket; use connect to obtain an authenticated client. */
    private constructor(options: ClientOptions) {
        const { signal: _signal, ...settings } = options;
        this.#options = settings;
        if (options.onAttachment !== undefined) {
            this.#attachments.add(options.onAttachment);
        }
        this.#inbound = new InboundCapacity(options.maxInboundBytes);
        ClientResources.register(this, this.#inbound, options.maxActiveStreams ?? 64);
        this.#pending = new PendingRequests(options.maxPendingRequests ?? 64);
        const url: URL = new URL(options.url);
        if (url.protocol === 'https:') {
            url.protocol = 'wss:';
        }
        if (url.protocol === 'http:') {
            url.protocol = 'ws:';
        }
        if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) {
            throw materializeError(
                new TypeError('Expected a ws(s) endpoint without userinfo or fragment'),
            );
        }
        if (options.apiKey !== undefined) {
            if (options.apiKey.length === 0) {
                throw materializeError(new TypeError('apiKey cannot be empty'));
            }
            url.searchParams.set('token', options.apiKey);
        }
        if (options.deviceId !== undefined) {
            url.searchParams.set('deviceId', options.deviceId);
        }
        if (options.deviceName !== undefined) {
            url.searchParams.set('deviceName', options.deviceName);
        }
        if (options.pairingCode !== undefined) {
            url.searchParams.set('pair', options.pairingCode);
        }
        if (options.scopes !== undefined) {
            url.searchParams.set('scopes', options.scopes.join(','));
        }
        this.#url = url;
        this.#socket = this.#openSocket();
    }

    #openSocket(): WebSocket {
        const socket: WebSocket = new WebSocket(this.#url);
        socket.binaryType = 'arraybuffer';
        const message = (event: MessageEvent<unknown>): void => {
            if (socket !== this.#socket) {
                return;
            }
            try {
                this.#receive(event.data);
            } catch (error: unknown) {
                this.#fail(
                    error instanceof TransportError
                        ? error
                        : error instanceof BinaryAdmissionError
                          ? new TransportError(
                                TransportErrorCode.Limit,
                                'Inbound working memory budget is full',
                            )
                          : new TransportError(
                                TransportErrorCode.Protocol,
                                'Invalid gateway frame',
                            ),
                );
            }
        };
        const close = (event: CloseEvent): void => {
            if (socket !== this.#socket) {
                return;
            }
            this.#fail(
                new TransportError(
                    TransportErrorCode.Closed,
                    `Gateway connection closed (${event.code}): ${event.reason || 'no close reason received'}`,
                    undefined,
                    { code: event.code, reason: event.reason, wasClean: event.wasClean },
                ),
            );
        };
        const error = (): void => {
            if (socket !== this.#socket) {
                return;
            }
            // An established WebSocket emits close after error; preserve its actual close details.
            if (this.#hello !== null) {
                return;
            }
            this.#fail(
                new TransportError(
                    TransportErrorCode.Connection,
                    'Gateway connection failed; check credentials, origin policy, and endpoint',
                ),
            );
        };
        socket.addEventListener('message', message);
        socket.addEventListener('close', close);
        socket.addEventListener('error', error);
        this.#detachSocket = (): void => {
            socket.removeEventListener('message', message);
            socket.removeEventListener('close', close);
            socket.removeEventListener('error', error);
        };
        return socket;
    }

    /** Opens, authenticates, and negotiates protocol v2 before returning. */
    public static async connect(options: ClientOptions): Promise<NexaClient> {
        if (
            options.tokenProvider !== undefined &&
            (options.apiKey !== undefined ||
                options.deviceId !== undefined ||
                options.deviceName !== undefined ||
                options.pairingCode !== undefined ||
                new URL(options.url).search !== '')
        ) {
            throw materializeError(
                new TypeError('A token provider cannot include other credentials'),
            );
        }
        if (options.onAttachment !== undefined && typeof options.onAttachment !== 'function') {
            throw materializeError(new TypeError('onAttachment must be a function'));
        }
        for (const value of [
            options.connectTimeoutMs,
            options.requestTimeoutMs,
            options.maxMessageBytes,
            options.maxPendingRequests,
            options.maxActiveStreams,
        ]) {
            if (
                value !== undefined &&
                (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)
            ) {
                throw materializeError(
                    new RangeError('Connection limits must be positive bounded integers'),
                );
            }
        }
        if (
            options.maxInboundBytes !== undefined &&
            (!Number.isSafeInteger(options.maxInboundBytes) ||
                options.maxInboundBytes < 1 ||
                options.maxInboundBytes > InboundCapacity.DEFAULT_BYTES)
        ) {
            throw new RangeError('Invalid inbound working memory limit');
        }
        if (options.signal?.aborted === true) {
            throw new TransportError(TransportErrorCode.Aborted, 'Connection aborted');
        }
        const token: string | undefined =
            options.tokenProvider === undefined ? undefined : await options.tokenProvider();
        if (options.signal?.aborted) {
            throw new TransportError(TransportErrorCode.Aborted, 'Connection aborted');
        }
        const client: NexaClient = new NexaClient(
            token === undefined ? options : { ...options, apiKey: token },
        );
        try {
            await client.#handshake(options.signal);
            return client;
        } catch (error: unknown) {
            client.close();
            throw error;
        }
    }

    async #handshake(signal?: AbortSignal): Promise<void> {
        const abort: () => void = (): void => {
            this.#fail(new TransportError(TransportErrorCode.Aborted, 'Connection aborted'));
        };
        const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
            this.#fail(
                new TransportError(TransportErrorCode.Timeout, 'Gateway handshake timed out'),
            );
        }, this.#options.connectTimeoutMs ?? 15_000);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            await new Promise<void>((resolve): void => {
                this.#wake = resolve;
            });
            if (this.#failure !== undefined) {
                throw this.#failure;
            }
            if (
                this.#challenge === null ||
                this.#challenge.minProtocol > GatewayVersion.Current ||
                this.#challenge.protocol < GatewayVersion.Minimum
            ) {
                throw new TransportError(
                    TransportErrorCode.Protocol,
                    'Gateway does not support protocol v2',
                );
            }
            this.#hello = await this.#call(
                Method.Connect,
                {
                    nonce: this.#challenge.nonce,
                    minProtocol: GatewayVersion.Minimum,
                    maxProtocol: GatewayVersion.Current,
                    client: {
                        id: this.#options.client?.id ?? 'nexa-transport',
                        version: this.#options.client?.version ?? '0.1.0',
                        platform: this.#options.client?.platform ?? 'javascript',
                        mode: 'ui',
                        ...(this.#options.client?.workspace === undefined
                            ? {}
                            : { workspace: this.#options.client.workspace }),
                        ...(this.#options.client?.metadataOnlyAttachments === undefined
                            ? {}
                            : {
                                  metadataOnlyAttachments:
                                      this.#options.client.metadataOnlyAttachments,
                              }),
                        acceptsAttachments:
                            this.#options.client?.acceptsAttachments ?? this.#attachments.size > 0,
                        ...(this.#options.client?.app === undefined
                            ? {}
                            : { app: this.#options.client.app }),
                    },
                },
                {},
            );
            if (this.#hello.protocol !== GatewayVersion.Current) {
                throw new TransportError(
                    TransportErrorCode.Protocol,
                    'Unexpected negotiated protocol',
                );
            }
            if (this.#hello.auth.token !== undefined) {
                if (this.#options.tokenProvider !== undefined) {
                    throw new TransportError(
                        TransportErrorCode.Protocol,
                        'Session authentication cannot accept a gateway token',
                    );
                }
                this.#url.searchParams.set('token', this.#hello.auth.token);
                this.#url.searchParams.delete('pair');
            }
            await this.#restoreSubscriptions();
            if (this.#closed || this.#disposed) {
                throw (
                    this.#failure ?? new TransportError(TransportErrorCode.Closed, 'Client closed')
                );
            }
            this.#ready = true;
            this.#attempt = 0;
            this.#presence.found();
        } catch (error: unknown) {
            this.#fail(error instanceof Error ? error : new Error(String(error)));
            throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            this.#wake = undefined;
        }
    }

    /** Rechecks subscriptions under the newly negotiated authorization before reporting readiness. */
    async #restoreSubscriptions(): Promise<void> {
        if (this.#subscriptions.size === 0) {
            return;
        }
        if (this.#hello?.features.methods.includes(Method.SessionsSubscribe) !== true) {
            this.#subscriptions.clear();
            return;
        }
        const sessions: readonly string[] = [...this.#subscriptions];
        // A retry falls back to one outstanding request for peers with stricter admission limits.
        const width: number =
            this.#attempt > 1
                ? 1
                : Math.min(NexaClient.#restoreWidth, this.#options.maxPendingRequests ?? 64);
        for (let cursor: number = 0; cursor < sessions.length; cursor += width) {
            await Promise.all(
                sessions
                    .slice(cursor, cursor + width)
                    .map((sessionId: string): Promise<void> =>
                        this.#restoreSubscription(sessionId),
                    ),
            );
        }
    }

    /** A deleted or no longer visible session must not prevent recovery of the connection. */
    async #restoreSubscription(sessionId: string): Promise<void> {
        try {
            const result: ResultOf<Method.SessionsSubscribe> = await this.#call(
                Method.SessionsSubscribe,
                { sessionId },
                {},
            );
            if (result.ok) {
                return;
            }
        } catch (error: unknown) {
            if (!isConversationUnavailable(error)) {
                throw error;
            }
            this.#subscriptions.delete(sessionId);
            const failure: TransportError = conversationUnavailable(error);
            this.#notify((): void => ClientResources.loseSession(this, sessionId, failure));
            return;
        }
        this.#subscriptions.delete(sessionId);
    }

    /** HTTP origin of the connected gateway, which serves its direct HTTP routes such as upload parts. */
    public get httpOrigin(): string {
        return `${this.#url.protocol === 'wss:' ? 'https:' : 'http:'}//${this.#url.host}`;
    }
    /** Negotiated identity, scopes, capabilities, limits, and initial agent snapshot. */
    public get hello(): HelloOk {
        if (this.#hello === null) {
            throw new TransportError(TransportErrorCode.Connection, 'Handshake incomplete');
        }
        return this.#hello;
    }
    /** Whether this connection can accept new calls. */
    public get connected(): boolean {
        return !this.#closed && this.#ready && this.#socket.readyState === WebSocket.OPEN;
    }
    /** Draft storage support is distinct from workflow publishing or execution. */
    public get supportsWorkflowDrafts(): boolean {
        return (
            this.connected &&
            this.#hello?.features.workflowDraftsVersion === 1 &&
            [
                Method.WorkflowsCreate,
                Method.WorkflowsSave,
                Method.WorkflowsList,
                Method.WorkflowsRead,
                Method.WorkflowsRecord,
            ].every(
                (method: Method): boolean =>
                    this.#hello?.features.methods.includes(method) === true,
            )
        );
    }
    /** Structural validation and component discovery are separate from execution readiness. */
    public get supportsWorkflowGraph(): boolean {
        return (
            this.supportsWorkflowDrafts &&
            this.#hello?.features.workflowGraphVersion === 1 &&
            this.#hello.features.methods.includes(Method.WorkflowsCatalog) &&
            this.#hello.features.methods.includes(Method.WorkflowsValidate)
        );
    }
    /** Hierarchy-aware draft reads and patches preserve local coordinates and published aliases. */
    public get supportsWorkflowGroups(): boolean {
        return this.supportsWorkflowGraph && this.#hello?.features.workflowGroupsVersion === 1;
    }
    /** Planning proposes checked edits without saving or activating the draft. */
    public get supportsWorkflowPlanning(): boolean {
        return (
            this.supportsWorkflowGraph &&
            this.#hello?.features.workflowPlanningVersion === 1 &&
            [
                Method.WorkflowsPlanningSend,
                Method.WorkflowsPlanningRead,
                Method.WorkflowsPlanningCancel,
                Method.WorkflowsPlanningHistory,
            ].every(
                (method: Method): boolean =>
                    this.#hello?.features.methods.includes(method) === true,
            )
        );
    }
    /** Durable execution is advertised separately from editing and validation. */
    public get supportsWorkflowRuns(): boolean {
        return (
            this.supportsWorkflowGraph &&
            this.#hello?.features.workflowRunsVersion === 1 &&
            [
                Method.WorkflowsRunsStart,
                Method.WorkflowsRunsRead,
                Method.WorkflowsRunsCancel,
                Method.WorkflowsRunsEvents,
                Method.WorkflowsRunsSteps,
                Method.WorkflowsRunsOutput,
                Method.WorkflowsRunsList,
            ].every(
                (method: Method): boolean =>
                    this.#hello?.features.methods.includes(method) === true,
            )
        );
    }
    /** Metadata discovery is additive; older planning gateways do not accept source selections. */
    public get supportsWorkflowPlanningSources(): boolean {
        return (
            this.supportsWorkflowPlanning &&
            this.#hello?.features.methods.includes(Method.WorkflowsPlanningSources) === true
        );
    }
    /** Makes one independent JSON decision without tools, history or automatic replay. */
    public async decide(
        params: ParamsOf<typeof Method.DecisionRun>,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.DecisionRun>> {
        if (!this.connected) {
            throw new TransportError(TransportErrorCode.Closed, 'Client is not connected');
        }
        if (this.#hello?.features.methods.includes(Method.DecisionRun) !== true) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Decision requests require an updated Nexa gateway',
            );
        }
        return this.call(Method.DecisionRun, params, {
            ...options,
            timeoutMs: options.timeoutMs ?? 305_000,
        });
    }

    /** Calls any Nexa RPC with validated parameters and result. Mutations are never replayed. */
    public async call<M extends Exclude<Method, Method.Connect>>(
        method: M,
        params: ParamsOf<M>,
        options: CallOptions = {},
    ): Promise<ResultOf<M>> {
        if (!this.connected) {
            throw new TransportError(TransportErrorCode.Closed, 'Client is not connected');
        }
        if (
            (method === Method.AgentAsk || method === Method.AgentStream) &&
            this.#hello?.features.userRegion === true &&
            !Object.hasOwn(params, 'userRegion')
        ) {
            const region: UserRegion | undefined =
                this.#options.userRegion === null
                    ? undefined
                    : (this.#options.userRegion ?? BrowserRegion.read());
            if (region !== undefined) {
                params = { ...params, userRegion: region };
            }
        }
        if (
            (method === Method.AgentAsk || method === Method.AgentStream) &&
            params !== null &&
            typeof params === 'object' &&
            'responseFormat' in params &&
            params.responseFormat === 'json' &&
            this.#hello?.features.jsonReplies !== true
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'JSON replies require an updated NEXA gateway',
            );
        }
        if (
            (method === Method.WorkflowsPlanningSources ||
                (method === Method.WorkflowsPlanningSend && Object.hasOwn(params, 'sourceIds'))) &&
            !this.supportsWorkflowPlanningSources
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Workflow source selection requires an updated NEXA gateway',
            );
        }
        if (
            method === Method.SessionsRetry &&
            (('model' in params && params.model !== undefined) ||
                ('maestro' in params && params.maestro !== undefined)) &&
            this.#hello?.features.conversationRetryModel !== true
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Choosing a model or Maestro goal for a saved reply requires an updated Nexa gateway',
            );
        }
        if (
            (method === Method.AgentAsk ||
                method === Method.AgentStream ||
                method === Method.SessionsRetry) &&
            'modelReview' in params &&
            params.modelReview &&
            this.#hello?.features.modelReview !== true
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'AI completion review requires an updated Nexa gateway',
            );
        }
        const patch: unknown =
            method === Method.WorkflowsSave ? Reflect.get(params, 'patch') : undefined;
        const hierarchy: boolean =
            (method === Method.WorkflowsRead && Object.hasOwn(params, 'groupOffset')) ||
            (patch !== null &&
                typeof patch === 'object' &&
                (Object.hasOwn(patch, 'groups') || Object.hasOwn(patch, 'removeGroups')));
        if (hierarchy && !this.supportsWorkflowGroups) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Workflow groups require an updated NEXA gateway',
            );
        }
        if (method.startsWith('workflows.planning.') && !this.supportsWorkflowPlanning) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Ask Nexa requires an updated NEXA gateway',
            );
        }
        if (method.startsWith('workflows.runs.') && !this.supportsWorkflowRuns) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Workflow execution requires an updated NEXA gateway',
            );
        }
        if (method.startsWith('workflows.') && !this.supportsWorkflowDrafts) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Workflow drafts require an updated NEXA gateway',
            );
        }
        if (
            (method === Method.WorkflowsCatalog || method === Method.WorkflowsValidate) &&
            !this.supportsWorkflowGraph
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Workflow validation requires an updated NEXA gateway',
            );
        }
        if (!this.hello.features.methods.includes(method)) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'This part of Nexa has just been updated. Reload the page or update the app. ' +
                    'If that does not help, try again in a few minutes.',
            );
        }
        const pending: Promise<ResultOf<M>> = this.#call(method, params, options).catch(rethrow);
        if (
            (method === Method.SessionsSubscribe || method === Method.SessionsUnsubscribe) &&
            'sessionId' in params &&
            typeof params.sessionId === 'string'
        ) {
            return this.#updateSubscription(pending, method, params.sessionId);
        }
        return pending;
    }
    async #updateSubscription<M extends Method>(
        pending: Promise<ResultOf<M>>,
        method: M,
        sessionId: string,
    ): Promise<ResultOf<M>> {
        const result: ResultOf<M> = await pending;
        if (!this.#disposed) {
            if (method === Method.SessionsSubscribe) {
                this.#subscriptions.add(sessionId);
            } else {
                this.#subscriptions.delete(sessionId);
            }
        }
        return result;
    }
    /** Restores messages, active tasks and file metadata without downloading saved attachments or repeating a turn. */
    public async resumeSession(sessionId: string): Promise<SessionSnapshot> {
        await this.call(Method.SessionsSubscribe, { sessionId });
        const [messages, tasks, files, history]: [
            ResultOf<Method.SessionsMessages>,
            ResultOf<Method.TasksList>,
            SessionFilePage['files'],
            readonly SessionHistoryRecord[] | undefined,
        ] = await Promise.all([
            this.call(Method.SessionsMessages, { id: sessionId }),
            this.call(Method.TasksList, {}),
            this.listSessionFiles(sessionId),
            this.supportsSessionHistory ? this.readHistory(sessionId) : Promise.resolve(undefined),
        ]);
        return {
            messages,
            tasks: tasks.filter(
                (task: ResultOf<Method.TasksList>[number]): boolean => task.sessionId === sessionId,
            ),
            files,
            ...(history === undefined ? {} : { history }),
        };
    }
    /** Iterates bounded metadata pages without retaining complete directories or file bodies. */
    public filePages(
        id: string,
        options: CallOptions = {},
    ): AsyncGenerator<SessionFilePage['files'], void> {
        return new SessionFilePager(
            (params: SessionFileListParams, callOptions: CallOptions): Promise<SessionFilePage> =>
                SessionArchiveRequests.call(this, Method.SessionsFiles, params, callOptions),
        ).pages(id, options);
    }

    /** Restores complete metadata through validated pages when the caller needs an array. */
    public listSessionFiles(
        id: string,
        options: CallOptions = {},
    ): Promise<SessionFilePage['files']> {
        return new SessionFilePager(
            (params: SessionFileListParams, callOptions: CallOptions): Promise<SessionFilePage> =>
                SessionArchiveRequests.call(this, Method.SessionsFiles, params, callOptions),
        ).read(id, options);
    }
    /**
     * Subscribes to a catalogued event with a fully validated payload.
     *
     * @remarks
     * A payload this client's version cannot read, such as a new kind of turn event from a newer
     * server, is skipped and the connection stays open. When the saved state can replace it, it is
     * announced through {@link onSequenceGap}. The first skip of each subscription is reported to
     * {@link ClientOptions.onListenerError}.
     */
    public on<E extends keyof EventMap>(
        name: E,
        listener: (data: EventMap[E]) => void,
    ): () => void {
        let reported: boolean = false;
        return this.onEvent((frame: GatewayEvent): void => {
            if (frame.event !== name) {
                return;
            }
            if (isEventData(name, frame.data)) {
                listener(frame.data);
                return;
            }
            this.#missUnreadable(frame);
            if (!reported) {
                reported = true;
                throw new TransportError(
                    TransportErrorCode.Protocol,
                    `Skipped a ${name} event this client version cannot read`,
                );
            }
        });
    }
    /** Receives live PCM16 bytes with the call's sample rate. */
    public onAudio(listener: (frame: ReceivedAudio) => void): () => void {
        return this.on(EventName.VoiceAudio, (frame: VoiceAudio): void => {
            listener({
                callId: frame.callId,
                sampleRate: frame.sampleRate,
                data: NexaMedia.fromBase64(frame.pcm),
            });
        });
    }

    /** Receives live ASR revisions and settled utterances. Subscribe before startVoice. */
    public onTranscript(listener: (event: ReceivedTranscript) => void): () => void {
        return this.on(EventName.VoiceEvent, (event: VoiceEvent): void => {
            if (event.kind === 'interim' || event.kind === 'heard') {
                listener({ callId: event.callId, text: event.text, final: event.kind === 'heard' });
            }
        });
    }

    /** Opens the server voice path, including its configured Nerva streaming transcriber. */
    public startVoice(
        params: ParamsOf<typeof Method.VoiceStart> = {},
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceStart>> {
        return this.call(Method.VoiceStart, params, options);
    }

    /**
     * Opens a transcription-only call. No agent turn, reply or saved history follows.
     *
     * @remarks
     * The recognizer detects the spoken language. Send microphone frames with {@link sendAudio} and
     * read them back through {@link onTranscript}. {@link stopVoice} resolves after the last settled
     * utterance has been delivered.
     */
    public startTranscription(
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceTranscribe>> {
        return this.call(Method.VoiceTranscribe, {}, options);
    }

    /**
     * Opens a call with the voice companion, which prompts Nexa or Maestro for the user, watches the
     * work and acts in the client's interface.
     *
     * @remarks
     * Send the microphone with {@link sendAudio}, play {@link onAudio}, and handle the `state`,
     * `interrupted`, `action` and `prompted` kinds of {@link EventName.VoiceEvent}. Subscribe before
     * starting. {@link stopVoice} ends the call and leaves the delegated work running. Available when
     * `hello.features.voiceCompanion` is true.
     */
    public startVoiceCompanion(
        params: ParamsOf<typeof Method.VoiceCompanionStart>,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceCompanionStart>> {
        return this.call(Method.VoiceCompanionStart, params, options);
    }

    /** Reports the open page, chat, mode or microphone state of a companion call. */
    public updateVoiceCompanion(
        params: ParamsOf<typeof Method.VoiceCompanionView>,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceCompanionView>> {
        return this.call(Method.VoiceCompanionView, params, options);
    }

    /**
     * Stops the companion's current speech, or reports the playback position an `interrupted` event
     * asked for when `interruptionId` is set.
     */
    public interruptVoiceCompanion(
        params: ParamsOf<typeof Method.VoiceCompanionInterrupt>,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceCompanionInterrupt>> {
        return this.call(Method.VoiceCompanionInterrupt, params, options);
    }

    /** Answers one companion `action` event with its outcome. */
    public resolveVoiceAction(
        params: ParamsOf<typeof Method.VoiceCompanionResult>,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceCompanionResult>> {
        return this.call(Method.VoiceCompanionResult, params, options);
    }

    /** Releases the microphone, transcription stream, and speech session. */
    public stopVoice(
        callId: string,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceStop>> {
        return this.call(Method.VoiceStop, { callId }, options);
    }

    /** Sends a mono PCM16 frame using negotiated binary transport. */
    public sendAudio(
        callId: string,
        data: Uint8Array,
        options: CallOptions = {},
    ): Promise<ResultOf<typeof Method.VoiceAudio>> {
        return this.call(Method.VoiceAudio, { callId, pcm: NexaMedia.base64(data) }, options);
    }

    /**
     * Receives raw file bytes for ask and stream calls and requested downloads.
     *
     * @remarks
     * Each hello declares whether this client accepts the files the agent sends, from whether an
     * attachment handler is registered at that moment. A handler added here after connecting
     * counts from the next reconnect; pass {@link ClientOptions.onAttachment} to count from the
     * first connection.
     */
    public onAttachment(
        listener: (attachment: ReceivedAttachment) => void | Promise<void>,
    ): () => void {
        return this.#disposed ? (): void => {} : subscribe(this.#attachments, listener);
    }
    /** Observes validated attachment content byte counts without retaining file content. */
    public onAttachmentProgress(listener: (progress: AttachmentProgress) => void): () => void {
        return this.#disposed ? (): void => {} : subscribe(this.#attachmentProgress, listener);
    }
    /** Observes all events, including session mirrors and native tool progress. */
    public onEvent(listener: (event: GatewayEvent) => void): () => void {
        return this.#disposed ? (): void => {} : subscribe(this.#events, listener);
    }
    /** Observes lost events so a UI can refresh its session state. */
    public onSequenceGap(listener: (gap: SequenceGap) => void): () => void {
        return this.#disposed ? (): void => {} : subscribe(this.#gaps, listener);
    }
    /**
     * Gets what an upload needs before its first byte, so that the next one starts at once.
     *
     * @remarks
     * An interface calls it when a file may follow, such as when the file picker opens. Uploads
     * work without it.
     */
    public async prepareUploads(): Promise<void> {
        await Promise.all([this.#uploadPasses.get(), DataUploadClient.open(this)]);
    }
    /**
     * Stores a file where its conversation's files go.
     *
     * @returns The stored file, once all its bytes are there under its final name.
     * @throws {DataUploadTargetRequired} When the person has to choose a destination first.
     * @throws {DataUploadFailure} When the file did not arrive.
     */
    public uploadData(
        source: Blob,
        filename: string,
        options: DataUploadOptions,
    ): Promise<ConversationDataFile> {
        return DataUploadClient.upload(
            this,
            this.#uploadPasses,
            this.#uploadQueue,
            source,
            filename,
            options,
        );
    }
    /**
     * Stores a file in Files under a name that is still free, or unpacks a ZIP there.
     *
     * @throws {DataUploadFailure} When the file did not arrive.
     */
    public uploadWorkspaceFile(
        source: Blob,
        place: WorkspaceUploadPlace,
        options: DataUploadProgressOptions,
    ): Promise<void> {
        return DataUploadClient.uploadWorkspaceFile(
            this,
            this.#uploadPasses,
            this.#filesQueue,
            source,
            place,
            options,
        );
    }
    /**
     * An address at which the browser downloads a file of Files by itself.
     *
     * @remarks
     * It opens only with a cookie that the answer sets and no page can read. A browser may keep that
     * cookie back; {@link workspaceFileLinkOpens} tells, and `workspace.files.download` tells how the
     * download stands. The first use has to come within a minute.
     */
    public workspaceFileLink(
        file: BrowserFilesTarget,
        signal?: AbortSignal,
    ): Promise<WorkspaceFileLink> {
        return WorkspaceFileDownloads.link(this, this.#uploadPasses, file, signal);
    }
    /** Whether this browser can open the link; asking does not use it. */
    public workspaceFileLinkOpens(link: WorkspaceFileLink, signal?: AbortSignal): Promise<boolean> {
        return WorkspaceFileDownloads.opens(link, signal);
    }
    /**
     * Reads a file of Files into memory, for a preview or a browser that opens no link.
     *
     * @remarks
     * A broken line is continued where it broke while the file stays the same. The file may have at
     * most `WORKSPACE_FILES.memoryBytes`.
     */
    public readWorkspaceFile(
        file: BrowserFilesTarget,
        options: WorkspaceFileReadOptions = {},
    ): Promise<Blob> {
        return WorkspaceFileDownloads.read(this, this.#uploadPasses, file, options);
    }
    /**
     * Hands a file of Files of any size over piece by piece, for a disk or for its first part.
     *
     * @remarks
     * A broken line is continued where it broke while the file stays the same. The size is checked;
     * the digest is not, because no browser takes one of bytes it does not hold together. An empty
     * file calls `write` never.
     */
    public async copyWorkspaceFile(
        file: BrowserFilesTarget,
        write: WorkspaceFileWriter,
        options: WorkspaceFileReadOptions = {},
    ): Promise<void> {
        await WorkspaceFileDownloads.copy(this, this.#uploadPasses, file, write, options);
    }

    /** Starts a bounded event stream, exposing tools, media, and native NCAP payloads. */
    public stream(params: StreamParams, options: StreamOptions = {}): TurnStream {
        if (!this.connected) {
            throw new TransportError(TransportErrorCode.Closed, 'Client is not connected');
        }
        try {
            return new TurnStream(this, params, options);
        } catch (error: unknown) {
            rethrow(error);
        }
    }
    /** Observes lost connections and any later failure while restoring them. */
    public onClose(listener: (error: Error) => void): () => void {
        if (this.#failure !== undefined) {
            listener(this.#failure);
            if (!this.reconnecting) {
                return (): void => {};
            }
        }
        return subscribe(this.#closeListeners, listener);
    }
    /** Observes a restored connection after session subscriptions have been restored. Refresh history and tasks here. */
    public onReconnect(listener: () => void): () => void {
        return this.#disposed ? (): void => {} : subscribe(this.#reconnectListeners, listener);
    }
    /**
     * Whether a lost connection is waiting for or performing another handshake.
     *
     * @remarks
     * A socket stops taking messages before it reports its end. The connection is lost from then
     * on, and whether it is restored is only decided with that report.
     */
    public get reconnecting(): boolean {
        return (
            !this.#disposed &&
            (this.#attempt > 0 || (this.#ready && this.#socket.readyState !== WebSocket.OPEN))
        );
    }
    /** Starts a queued retry immediately when the host resumes. An active handshake keeps ownership. */
    public resumeReconnect(): void {
        if (this.#disposed || this.#retryTimer === undefined) {
            return;
        }
        clearTimeout(this.#retryTimer);
        this.#retryTimer = undefined;
        this.#restore =
            this.#restore === undefined
                ? this.#reconnect()
                : this.#restore.then((): Promise<void> => this.#reconnect());
    }
    /** Closes permanently, cancelling reconnect and rejecting pending requests. Idempotent. */
    public close(): void {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        clearTimeout(this.#retryTimer);
        this.#retryTimer = undefined;
        const error: TransportError = new TransportError(
            TransportErrorCode.Closed,
            'Client closed',
        );
        if (this.#closed) {
            this.#failure = error;
            this.#notifyClose(error);
            this.#clearListeners();
        } else {
            this.#fail(error);
        }
    }

    async #call<M extends Method>(
        method: M,
        params: ParamsOf<M>,
        options: CallOptions,
        encodeBinary?: (requestId: string) => Uint8Array<ArrayBuffer>,
    ): Promise<ResultOf<M>> {
        if (!Object.hasOwn(methodValidators, method) || !methodValidators[method].params(params)) {
            throw materializeError(new TypeError('Invalid RPC parameters'));
        }
        if (
            (method === Method.AgentAsk || method === Method.AgentStream) &&
            'attachments' in params &&
            Array.isArray(params.attachments) &&
            params.attachments.length > 0 &&
            this.#hello?.features.attachments !== true
        ) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Gateway does not advertise attachment support; upgrade Nexa before sending media',
            );
        }
        return NexaClient.#result(this.#request(method, params, options, encodeBinary), method);
    }
    #request(
        method: Method,
        params: ParamsOf<Method>,
        options: CallOptions,
        encodeBinary?: (requestId: string) => Uint8Array<ArrayBuffer>,
    ): Promise<JsonValue> {
        const attachment =
            method === Method.AgentStream && 'attachments' in params
                ? params.attachments?.[0]
                : undefined;
        const voiceNote = attachment?.type === 'document' && attachment.title === 'voice-note.wav';
        const timeout: number =
            options.timeoutMs ??
            this.#options.requestTimeoutMs ??
            (voiceNote ? 15 * 60_000 : 60_000);
        if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
            throw materializeError(new RangeError('Invalid request timeout'));
        }
        const id: string = String(++this.#nextId);
        const pending: Promise<JsonValue> = this.#pending.create(id, options, timeout, (): void => {
            if (method === Method.EnvironmentsRespond) {
                this.#answers.settle(id);
            }
            const queued: Uint8Array<ArrayBuffer> | undefined = this.#uploads.get(id);
            if (queued !== undefined) {
                this.#uploadBytes -= queued.byteLength;
                this.#uploads.delete(id);
            }
        });
        // Rejected or already aborted requests must not allocate or queue upload payloads.
        if (this.#pending.has(id)) {
            try {
                const binary: Uint8Array<ArrayBuffer> | null =
                    encodeBinary !== undefined
                        ? encodeBinary(id)
                        : this.#hello?.features.binaryMedia === true
                          ? this.#binaryEnvelope(id, method, params)
                          : null;
                const payload: string | Uint8Array<ArrayBuffer> =
                    binary ?? JSON.stringify({ v: GatewayVersion.Current, id, method, params });
                const encoded: Uint8Array =
                    typeof payload === 'string' ? new TextEncoder().encode(payload) : payload;
                const payloadBytes: number = encoded.byteLength;
                const maxBytes: number = Math.min(
                    this.#options.maxMessageBytes ?? 16 * 1024 * 1024,
                    this.#hello?.policy.maxPayloadBytes ?? 64 * 1024,
                );
                if (binary === null && payloadBytes > maxBytes) {
                    throw new TransportError(
                        TransportErrorCode.Limit,
                        'Request exceeds gateway payload limit',
                    );
                }
                if (
                    method === Method.EnvironmentsRespond &&
                    typeof payload === 'string' &&
                    this.#hello?.policy.limits !== undefined
                ) {
                    this.#answers.submit(
                        id,
                        payload,
                        encoded,
                        this.#hello.policy.limits,
                        this.#hello.policy.maxBufferedBytes,
                    );
                } else {
                    this.#sendPayload(payload, id, payloadBytes);
                }
            } catch (error: unknown) {
                this.#pending.reject(
                    id,
                    error instanceof Error ? error : new Error('Could not encode request'),
                );
            }
        }
        return pending;
    }
    static async #result<M extends Method>(
        pending: Promise<JsonValue>,
        method: M,
    ): Promise<ResultOf<M>> {
        const raw: JsonValue = await pending;
        if (!methodValidators[method].result(raw)) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Gateway returned an invalid result',
            );
        }
        return raw as ResultOf<M>;
    }
    #sendPayload(payload: string | Uint8Array<ArrayBuffer>, id: string, size: number): void {
        if (!this.#pending.has(id)) {
            return;
        }
        if (this.#socket.readyState !== WebSocket.OPEN) {
            throw new TransportError(TransportErrorCode.Closed, 'Gateway socket is closing');
        }
        if (typeof payload === 'string') {
            if (
                this.#socket.bufferedAmount + size >
                (this.#hello?.policy.maxBufferedBytes ?? 16 * 1024 * 1024)
            ) {
                throw new TransportError(
                    TransportErrorCode.Limit,
                    'Websocket outbound buffer is full',
                );
            }
            this.#socket.send(payload);
            return;
        }
        if (this.#uploadBytes + payload.byteLength > BinaryChunks.MAX_TRANSFER_BYTES) {
            throw new TransportError(
                TransportErrorCode.Limit,
                'Binary upload memory budget is full',
            );
        }
        this.#uploadBytes += payload.byteLength;
        this.#uploads.set(id, payload);
        if (!this.#sending) {
            void this.#drainUploads();
        }
    }
    async #drainUploads(): Promise<void> {
        this.#sending = true;
        try {
            for (const [id, payload] of this.#uploads) {
                this.#uploads.delete(id);
                try {
                    await this.#sendBinary(payload, id);
                } finally {
                    this.#uploadBytes -= payload.byteLength;
                }
            }
        } finally {
            this.#sending = false;
        }
    }
    async #sendBinary(payload: Uint8Array<ArrayBuffer>, id: string): Promise<void> {
        const socket: WebSocket = this.#socket;
        let sent: Uint8Array | undefined;
        try {
            const chunkBytes: number = Math.min(
                BinaryChunks.CHUNK_BYTES,
                (this.#hello?.policy.maxPayloadBytes ?? 65536) - 28,
                Math.floor((this.#hello?.policy.maxBufferedBytes ?? 65536) / 2),
                (this.#options.maxMessageBytes ?? 16 * 1024 * 1024) - 28,
            );
            const windowBytes: number = Math.min(
                4 * 1024 * 1024,
                this.#hello?.policy.maxBufferedBytes ?? 65536,
            );
            for (const chunk of BinaryChunks.split(payload, chunkBytes)) {
                while (socket.bufferedAmount + chunk.byteLength > windowBytes) {
                    if (
                        socket !== this.#socket ||
                        socket.readyState !== WebSocket.OPEN ||
                        this.#closed ||
                        !this.#pending.has(id)
                    ) {
                        throw materializeError(new Error('Binary upload was interrupted'));
                    }
                    await new Promise<void>((resolve): void => {
                        setTimeout(resolve, 5);
                    });
                }
                if (
                    socket !== this.#socket ||
                    socket.readyState !== WebSocket.OPEN ||
                    this.#closed ||
                    !this.#pending.has(id)
                ) {
                    throw materializeError(new Error('Binary upload was interrupted'));
                }
                socket.send(chunk);
                sent = chunk;
            }
        } catch (error: unknown) {
            this.#pending.reject(
                id,
                error instanceof Error ? error : new Error('Could not send request'),
            );
            if (sent === undefined || socket !== this.#socket) {
                return;
            }
            if (socket.readyState === WebSocket.OPEN && !this.#closed) {
                socket.send(BinaryChunks.cancel(sent));
                return;
            }
            this.#fail(
                new TransportError(TransportErrorCode.Connection, 'Binary upload interrupted'),
            );
        }
    }

    /**
     * Encodes a request's byte carriers, or returns null so plain JSON is sent as text.
     *
     * @remarks
     * The binary planner refuses paths deeper than 24 levels even when nothing in them is binary,
     * while the gateway accepts JSON nested far deeper, so a deep workflow configuration would
     * otherwise fail locally on a binary-media gateway. Raw bytes cannot be sent as JSON, so a
     * deep request that holds them still fails.
     */
    #binaryEnvelope(
        id: string,
        method: Method,
        params: ParamsOf<Method>,
    ): Uint8Array<ArrayBuffer> | null {
        const message: RequestFrame = { v: GatewayVersion.Current, id, method, params };
        try {
            return BinaryEnvelope.encodeValue(message);
        } catch (error: unknown) {
            if (
                error instanceof RangeError &&
                error.message === 'Binary JSON nesting limit exceeded' &&
                !NexaClient.#holdsBytes(message)
            ) {
                return null;
            }
            throw error;
        }
    }

    /** Whether any value in a request is a byte view that JSON cannot carry. */
    static #holdsBytes(message: RequestFrame): boolean {
        let found: boolean = false;
        JSON.stringify(message, (_key: string, value: unknown): unknown => {
            found ||= ArrayBuffer.isView(value);
            return value;
        });
        return found;
    }

    #receive(raw: unknown): void {
        if (this.#closed) {
            return;
        }
        if (raw instanceof ArrayBuffer) {
            const binaryLimit: number = BinaryChunks.isChunk(raw)
                ? 28 + BinaryChunks.CHUNK_BYTES
                : BinaryChunks.MAX_TRANSFER_BYTES;
            if (raw.byteLength > binaryLimit) {
                throw materializeError(new RangeError('Binary frame exceeds limit'));
            }
            if (this.#hello === null) {
                throw materializeError(new Error('Binary media arrived before authentication'));
            }
            const receipt: BinaryChunkReceipt | null = this.#inbound.accept(
                raw,
                (progress: AttachmentProgress): void => {
                    for (const listener of this.#attachmentProgress) {
                        this.#notify((): void => listener(progress));
                    }
                },
            );
            if (receipt === null) {
                return;
            }
            const credit: BinaryInputReservation = this.#inbound.binary(receipt);
            let retained: boolean = false;
            try {
                retained = ClientResources.route(this, credit, (): boolean =>
                    this.#receiveBinary(receipt.buffer, credit),
                );
            } finally {
                if (!retained) {
                    credit.close();
                }
            }
            return;
        }
        if (typeof raw !== 'string') {
            throw materializeError(new Error('Invalid frame size or encoding'));
        }
        const credit: BinaryInputReservation = this.#inbound.text(
            raw,
            this.#options.maxMessageBytes ?? 16 * 1024 * 1024,
        );
        try {
            ClientResources.route(this, credit, (): void => this.#receiveFrame(JSON.parse(raw)));
        } finally {
            credit.close();
        }
    }

    /** Returns whether asynchronous attachment consumers now own the frame's credit. */
    #receiveBinary(complete: ArrayBuffer, credit: BinaryInputReservation): boolean {
        if (this.#hello === null) {
            throw new Error('Binary media arrived before authentication');
        }
        if (complete.byteLength >= 8 && new DataView(complete).getUint32(0) === 0x4e584246) {
            this.#receiveFrame(
                BinaryEnvelope.decode(
                    complete,
                    BinaryChunks.MAX_TRANSFER_BYTES,
                    this.#options.maxMessageBytes ?? 16 * 1024 * 1024,
                    credit,
                ),
            );
            return false;
        }
        const attachment: ReceivedAttachment = BinaryMedia.decode(
            complete,
            BinaryChunks.MAX_TRANSFER_BYTES,
            credit,
        );
        const bytes: number = attachment.data.buffer.byteLength;
        if (
            this.#deliveries >= 64 ||
            this.#deliveryBytes + bytes > BinaryChunks.MAX_TRANSFER_BYTES
        ) {
            throw new TransportError(TransportErrorCode.Limit, 'Attachment consumers fell behind');
        }
        this.#deliveries += 1;
        this.#deliveryBytes += bytes;
        this.#deliverAttachment(attachment, credit);
        return true;
    }
    #receiveFrame(frame: unknown): void {
        if (!isRecord(frame)) {
            throw materializeError(new Error('Expected frame object'));
        }
        if (typeof frame['id'] === 'string' && typeof frame['ok'] === 'boolean') {
            if (frame['ok']) {
                if (!isJson(frame['result'])) {
                    throw materializeError(new Error('Expected JSON result'));
                }
                this.#pending.resolve(frame['id'], frame['result']);
            } else {
                if (!validators.error(frame['error'])) {
                    throw materializeError(new Error('Expected wire error'));
                }
                const remote: WireError = frame['error'];
                this.#pending.reject(
                    frame['id'],
                    new TransportError(TransportErrorCode.Remote, remote.message, remote),
                );
            }
            return;
        }
        if (
            typeof frame['event'] !== 'string' ||
            typeof frame['seq'] !== 'number' ||
            !Number.isSafeInteger(frame['seq']) ||
            frame['seq'] < 1 ||
            !isJson(frame['data'])
        ) {
            throw materializeError(new Error('Invalid event envelope'));
        }
        const seq: bigint = BigInt(frame['seq']);
        if (seq <= this.#sequence) {
            throw materializeError(new Error('Non-monotonic event sequence'));
        }
        if (seq !== this.#sequence + 1n) {
            this.#announceGap({ expected: this.#sequence + 1n, received: seq });
        }
        this.#sequence = seq;
        if (frame['event'] === 'connect.challenge') {
            if (this.#challenge !== null || !validators.challenge(frame['data'])) {
                throw materializeError(new Error('Invalid challenge'));
            }
            this.#challenge = frame['data'];
            this.#wake?.();
            return;
        }
        for (const listener of this.#events) {
            const event: GatewayEvent = { event: frame['event'], data: frame['data'], seq };
            this.#notify((): void => {
                listener(event);
            });
        }
    }
    #announceGap(gap: SequenceGap): void {
        for (const listener of this.#gaps) {
            this.#notify((): void => {
                listener(gap);
            });
        }
    }

    /** An event nobody could read counts as lost once, if reading the saved state makes up for it. */
    #missUnreadable(frame: GatewayEvent): void {
        if (frame.seq <= this.#unreadable || !savedStateEvents.has(frame.event)) {
            return;
        }
        this.#unreadable = frame.seq;
        this.#announceGap({ expected: frame.seq, received: frame.seq + 1n });
    }
    #deliverAttachment(attachment: ReceivedAttachment, credit: BinaryInputReservation): void {
        InboundConsumerCredit.track(attachment.data.buffer, credit);
        const pending: Promise<void>[] = [...this.#attachments].map((listener): Promise<void> => {
            try {
                return Promise.resolve(listener(attachment));
            } catch (error: unknown) {
                return Promise.reject(
                    error instanceof Error ? error : new Error('Attachment listener failed'),
                );
            }
        });
        // User promises can outlive a connection. They must not root its client or file buffer.
        void NexaClient.#finishAttachment(
            new WeakRef(this),
            new WeakRef(this.#socket),
            attachment.id,
            attachment.data.buffer.byteLength,
            credit,
            pending,
        );
    }
    static async #finishAttachment(
        owner: WeakRef<NexaClient>,
        socket: WeakRef<WebSocket>,
        id: string,
        bytes: number,
        credit: BinaryInputReservation,
        pending: Promise<void>[],
    ): Promise<void> {
        const outcomes: PromiseSettledResult<void>[] = await Promise.allSettled(pending);
        InboundConsumerCredit.release(credit);
        const client: NexaClient | undefined = owner.deref();
        if (client === undefined) {
            return;
        }
        // Consumers released the original before the receipt goes on the wire. The gateway
        // may send the next file as soon as it sees that receipt, ahead of its RPC reply.
        client.#deliveries -= 1;
        client.#deliveryBytes -= bytes;
        try {
            if (socket.deref() !== client.#socket || !client.connected) {
                return;
            }
            let received: boolean = outcomes.length > 0;
            for (const outcome of outcomes) {
                if (outcome.status === 'rejected') {
                    received = false;
                    client.#notify((): void => {
                        throw outcome.reason;
                    });
                }
            }
            if (client.#hello?.features.methods.includes(Method.MediaAcknowledge)) {
                await client.call(Method.MediaAcknowledge, { id, received });
            }
        } catch (error: unknown) {
            client.#notify((): void => {
                throw error;
            });
        }
    }

    #notify(listener: () => void): void {
        try {
            listener();
        } catch (error: unknown) {
            try {
                this.#options.onListenerError?.(
                    error instanceof Error ? error : new Error('Event listener failed'),
                );
            } catch {
                /** Reporting callbacks do not own the connection lifecycle. */
            }
        }
    }
    #fail(error: Error): void {
        if (this.#closed) {
            return;
        }
        const wasReady: boolean = this.#ready;
        this.#ready = false;
        this.#closed = true;
        this.#failure = materializeError(error);
        this.#pending.close(error);
        this.#wake?.();
        this.#inbound.clear();
        this.#detachSocket?.();
        this.#detachSocket = undefined;
        this.#socket.close();
        if (wasReady || this.#attempt > 0) {
            this.#scheduleReconnect(error);
        }
        this.#notifyClose(error);
        if (this.#disposed) {
            this.#clearListeners();
        }
    }
    #notifyClose(error: Error): void {
        for (const listener of [...this.#closeListeners]) {
            if (!this.#closeListeners.has(listener)) {
                continue;
            }
            this.#notify((): void => {
                listener(error);
            });
        }
    }
    #clearListeners(): void {
        this.#subscriptions.clear();
        this.#closeListeners.clear();
        this.#events.clear();
        this.#attachments.clear();
        this.#attachmentProgress.clear();
        this.#gaps.clear();
        this.#reconnectListeners.clear();
    }
    #scheduleReconnect(error: Error): void {
        if (
            this.#disposed ||
            this.#options.reconnect === false ||
            (error instanceof TransportError &&
                (error.code === TransportErrorCode.Protocol ||
                    (error.code === TransportErrorCode.Remote &&
                        error.remote?.retryable !== true) ||
                    error.code === TransportErrorCode.Aborted ||
                    error.code === TransportErrorCode.Limit ||
                    error.closeDetails?.code === 1008))
        ) {
            this.#disposed = true;
            return;
        }
        this.#attempt += 1;
        this.#retryTimer = setTimeout(
            (): void => {
                this.resumeReconnect();
            },
            ReconnectSchedule.delayMs(this.#attempt, Math.random()),
        );
    }
    /**
     * Opens and authenticates a replacement socket.
     *
     * @remarks
     * The client stays closed until the token provider has answered and the new socket exists.
     * Reopening first left the dead socket current for that wait, so a late failure from it could
     * mark the client closed again just before the new handshake, which then never completed.
     */
    async #reconnect(): Promise<void> {
        if (this.#disposed) {
            return;
        }
        let opened: boolean = false;
        try {
            if (this.#options.tokenProvider !== undefined) {
                if (!(await this.#presence.worthTicket(this.httpOrigin))) {
                    throw new TransportError(TransportErrorCode.Closed, 'The gateway is away');
                }
                if (this.#disposed) {
                    return;
                }
                const token: string = await this.#options.tokenProvider();
                if (this.#disposed) {
                    return;
                }
                if (token.length === 0) {
                    throw new TypeError('Token provider returned an empty token');
                }
                this.#url.searchParams.set('token', token);
            }
            this.#closed = false;
            this.#failure = undefined;
            this.#hello = null;
            this.#challenge = null;
            this.#sequence = 0n;
            this.#unreadable = 0n;
            this.#socket = this.#openSocket();
            opened = true;
            await this.#handshake();
            for (const listener of this.#reconnectListeners) {
                this.#notify(listener);
            }
        } catch (error: unknown) {
            const failure: Error = error instanceof Error ? error : new Error(String(error));
            if (opened) {
                this.#fail(failure);
                return;
            }
            this.#failure = materializeError(failure);
            this.#scheduleReconnect(failure);
            this.#notifyClose(failure);
        }
    }
}
/** Narrows only at the external JSON boundary. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Validates arbitrary JSON without exposing unknown in the application API. */
function isJson(value: unknown): value is JsonValue {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
        return true;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value);
    }
    if (Array.isArray(value)) {
        return value.every(isJson);
    }
    return isRecord(value) && Object.values(value).every(isJson);
}

/** Cleanup handles never outlive the registry's ownership of callbacks. */
function subscribe<T extends object>(listeners: Set<T>, listener: T): () => void {
    listeners.add(listener);
    const registry: WeakRef<Set<T>> = new WeakRef(listeners);
    const callback: WeakRef<T> = new WeakRef(listener);
    return (): void => {
        const entry: T | undefined = callback.deref();
        if (entry !== undefined) {
            registry.deref()?.delete(entry);
        }
    };
}

/** Preserve the established client entry point for event and history contracts. */
export type {
    GatewayEvent,
    SequenceGap,
    ReceivedAudio,
    ReceivedTranscript,
    SavedHistorySnapshot,
    SessionSnapshot,
} from './ClientEvents.js';

/** One outbound RPC request as framed on the wire. */
interface RequestFrame {
    readonly v: typeof GatewayVersion.Current;
    readonly id: string;
    readonly method: Method;
    readonly params: ParamsOf<Method>;
}
