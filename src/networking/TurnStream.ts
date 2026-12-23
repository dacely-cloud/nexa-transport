import { Method } from 'nexa-protocol/gateway/Method.js';
import type { StreamOptions } from '../interface/StreamOptions.js';
import type {
    AskResult,
    TurnEndData,
    WireTurnEvent,
} from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type {
    SteerParams,
    StreamAccepted,
    StreamParams,
} from 'nexa-protocol/gateway/ProtocolTypes.js';
import * as validators from 'nexa-protocol/schema/Validators.js';
import { EventStream } from './EventStream.js';
import { ClientResources } from './ClientResources.js';
import { JsonSerializedBytes } from 'nexa-protocol/media/JsonSerializedBytes.js';
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { JsonObject, JsonValue } from 'nexa-protocol/json/JsonValue.js';
import type { ClientConnection } from './ClientConnection.js';
import type { GatewayEvent } from './ClientEvents.js';
import { TransportError, TransportErrorCode } from './TransportError.js';
import { materializeError } from './ErrorStack.js';
import { SessionTerminalReader } from './SessionTerminalReader.js';
import { conversationUnavailable, isConversationUnavailable } from './ConversationAccess.js';

/** A turn's events, terminal result, and server-side cancellation handle. */
export class TurnStream implements AsyncIterable<WireTurnEvent> {
    readonly #events: EventStream<WireTurnEvent>;
    #client: ClientConnection | undefined;
    readonly #accepted: Promise<StreamAccepted>;
    readonly #completion: PromiseWithResolvers<AskResult> = Promise.withResolvers<AskResult>();
    #unlisten: (() => void) | undefined;
    #unclose: (() => void) | undefined;
    #unreconnect: (() => void) | undefined;
    #unwatchSession: (() => void) | undefined;
    /** Set once the connection was restored after the stream started; its server run id changed. */
    #reconnected: boolean = false;
    readonly #resumable: boolean;
    readonly #generatedStreamId: boolean;
    readonly #indexedReceiptsAtOpen: boolean;
    readonly #requiresLiveInput: boolean;
    #liveReceiptId: string | null | undefined;
    #earlyTerminal: TurnEndData | undefined;
    /** The conversation this stream subscribed to so a resumed run reaches it, until it ends. */
    #following: string | undefined;
    /** Only the current connection may reconcile skipped history. */
    #recovery: AbortController | undefined;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #signal: AbortSignal | undefined;
    readonly #abort: () => void;
    #ended: boolean = false;
    /** The reader fell behind: later events are left to the saved history, the reply goes on. */
    #lagged: boolean = false;
    /** Only the first event this client cannot read is reported; the others are skipped quietly. */
    #reportedUnreadable: boolean = false;
    #releaseSlot: (() => void) | undefined;
    readonly #measure: JsonSerializedBytes;
    /** Client-chosen id, registered before any RPC can emit events. */
    public readonly streamId: string;
    /** Settles on the live or recovered terminal receipt, independently of event consumption. */
    public readonly result: Promise<AskResult>;
    /** Starts a turn; use NexaClient.stream. */
    public constructor(
        client: ClientConnection,
        params: StreamParams,
        options: StreamOptions = {},
    ) {
        const limit: number = options.maxBufferedEvents ?? 256;
        const bytes: number = options.maxBufferedBytes ?? 8 * 1024 * 1024;
        if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 64 * 1024 * 1024) {
            throw new RangeError('Invalid stream byte limit');
        }
        const duration: number | null =
            options.turnTimeoutMs === undefined ? 3_600_000 : options.turnTimeoutMs;
        if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 65_536 ||
            (duration !== null &&
                (!Number.isSafeInteger(duration) || duration < 1 || duration > 2_147_483_647))
        ) {
            throw new RangeError('Invalid stream limits');
        }
        if (!client.connected || options.signal?.aborted === true) {
            throw new TransportError(
                TransportErrorCode.Aborted,
                'Cannot start a disconnected or aborted turn',
            );
        }
        this.#client = client;
        this.#resumable = options.resumable === true;
        this.#signal = options.signal;
        this.#generatedStreamId = params.streamId === undefined;
        this.#indexedReceiptsAtOpen = client.hello.features.methods.includes(
            Method.SessionsTurnReceipt,
        );
        this.#requiresLiveInput = !this.#generatedStreamId && this.#indexedReceiptsAtOpen;
        this.streamId = params.streamId ?? crypto.randomUUID();
        this.#measure = new JsonSerializedBytes(bytes);
        this.#events = new EventStream(limit, bytes, ClientResources.retainer(client));
        this.#releaseSlot = ClientResources.stream(client, this.streamId);
        this.result = this.#completion.promise;
        this.#abort = (): void => {
            void this.#cancel(new TransportError(TransportErrorCode.Aborted, 'Turn aborted'));
        };
        void this.#observeResult();
        try {
            this.#unlisten = client.onEvent((event: GatewayEvent): void => {
                this.#receive(event);
            });
            this.#unclose = client.onClose((error: Error): void => {
                this.#connectionClosed(error);
            });
            if (this.#resumable) {
                this.#unreconnect = client.onReconnect((): void => {
                    this.#connectionRestored();
                });
            }
            if (duration !== null) {
                this.#timer = setTimeout((): void => {
                    void this.#cancel(
                        new TransportError(TransportErrorCode.Timeout, 'Turn timed out'),
                    );
                }, duration);
            }
            this.#accepted = client.call(
                Method.AgentStream,
                { ...params, streamId: this.streamId },
                options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
            );
            void this.#observeStart();
            options.signal?.addEventListener('abort', this.#abort, { once: true });
            if (this.#signal?.aborted === true) {
                this.#abort();
            }
        } catch (error: unknown) {
            const failure: Error = materializeError(asError(error));
            this.#end(failure);
            throw failure;
        }
    }
    /** Stable resolved session identity supplied before the first turn completes. */
    public get accepted(): Promise<StreamAccepted> {
        return this.#accepted;
    }
    /** Adds a correction to this active run without starting or cancelling a turn. */
    public async steer(
        message: string,
        options: Pick<SteerParams, 'target' | 'images'> = {},
    ): Promise<boolean> {
        if ((!message.trim() && !options.images?.length) || message.length > 16_384) {
            throw new RangeError('Invalid steering message');
        }
        if (this.#ended) {
            return false;
        }
        const accepted: StreamAccepted = await this.#accepted;
        if (this.#ended || this.#client === undefined) {
            return false;
        }
        if (
            options.target !== undefined &&
            (this.#client.hello.features.addressedSteering !== true ||
                (options.target.agentId === undefined &&
                    options.target.questionId === undefined &&
                    this.#client.hello.features.leadGuidance !== true))
        ) {
            return false;
        }
        if (options.images?.length && this.#client.hello.features.steeringImages !== true) {
            return false;
        }
        const result: ResultOf<typeof Method.AgentSteer> = await this.#client.call(
            Method.AgentSteer,
            {
                runId: accepted.runId,
                message,
                ...(options.target === undefined ? {} : { target: options.target }),
                ...(options.images?.length ? { images: options.images } : {}),
            },
        );
        return result.accepted;
    }

    /** Stops the server run using its runId, never the client streamId. */
    public async cancel(): Promise<void> {
        this.#events.discard();
        await this.#cancel(new TransportError(TransportErrorCode.Aborted, 'Turn cancelled'));
    }
    /** Releases this local view while accepted server work continues for other subscribers. */
    public detach(): void {
        this.#events.discard();
        this.#end(new TransportError(TransportErrorCode.Aborted, 'Turn view detached'));
    }
    /**
     * Consuming partially and breaking cancels the remaining server run.
     *
     * @throws TransportError with code `limit` when unread events exceeded this stream's bounds. The
     * server run goes on, {@link result} still settles with its end, and the missed events are in the
     * conversation's saved history.
     */
    public async *[Symbol.asyncIterator](): AsyncGenerator<WireTurnEvent, void> {
        let stopped: boolean = true;
        try {
            for (;;) {
                let next: IteratorResult<WireTurnEvent, undefined>;
                try {
                    next = await this.#events.next();
                } catch (error: unknown) {
                    stopped = false;
                    throw error;
                }
                if (next.done === true) {
                    return;
                }
                yield next.value;
            }
        } finally {
            await this.#events.return();
            if (stopped && !this.#ended) {
                await this.cancel();
            }
        }
    }
    async #observeStart(): Promise<void> {
        const client: ClientConnection | undefined = this.#client;
        try {
            const accepted: StreamAccepted = await this.#accepted;
            if (accepted.streamId !== this.streamId) {
                await this.#cancel(
                    new TransportError(
                        TransportErrorCode.Protocol,
                        'Stream acknowledgement mismatch',
                    ),
                );
                return;
            }
            if (
                !this.#ended &&
                this.#resumable &&
                accepted.sessionKey !== undefined &&
                client !== undefined
            ) {
                this.#unwatchSession = ClientResources.watchSession(
                    client,
                    accepted.sessionKey,
                    (failure: TransportError): void => this.#loseConversation(failure),
                );
            }
            if (this.#requiresLiveInput) {
                this.#liveReceiptId =
                    accepted.inputId === undefined ? null : `end:${accepted.inputId}`;
                const early: TurnEndData | undefined = this.#earlyTerminal;
                this.#earlyTerminal = undefined;
                if (early !== undefined) {
                    this.#finishLive(early);
                    if (!this.#ended && accepted.sessionKey !== undefined && client !== undefined) {
                        // Another input may have used the same stream id before this acknowledgement.
                        // The retained receipt can disambiguate without buffering more frames.
                        void this.#restore(client);
                        return;
                    }
                }
            }
            if (
                !this.#ended &&
                this.#resumable &&
                accepted.sessionKey !== undefined &&
                client !== undefined
            ) {
                await this.#follow(client, accepted.sessionKey);
            }
        } catch (error: unknown) {
            this.#end(asError(error));
            if (error instanceof TransportError && error.code === TransportErrorCode.Timeout) {
                client?.close();
            }
        }
    }
    /**
     * Subscribes to the turn's conversation, so a run another gateway process continues (which
     * may send it through another connection of the same account) still reaches this stream; the
     * client restores the subscription after a reconnect. The originating connection gets no
     * mirrored copy of its own turn, so nothing arrives twice.
     */
    async #follow(
        client: ClientConnection,
        sessionId: string,
        signal?: AbortSignal,
    ): Promise<void> {
        try {
            if (!client.hello.features.methods.includes(Method.SessionsSubscribe)) {
                return;
            }
            await client.call(
                Method.SessionsSubscribe,
                { sessionId },
                signal === undefined ? undefined : { signal },
            );
            if (this.#ended) {
                await client.call(Method.SessionsUnsubscribe, { sessionId });
                return;
            }
            this.#following = sessionId;
        } catch (error: unknown) {
            if (signal?.aborted !== true && isConversationUnavailable(error)) {
                this.#loseConversation(conversationUnavailable(error));
            }
        }
    }

    /**
     * Ends the stream when its connection closes, unless a resumable stream's client is
     * reconnecting. Reads the connection from the stream rather than from a constructor closure,
     * so the closures the stream keeps (its abort handler) never retain a disposed client.
     */
    #connectionClosed(error: Error): void {
        this.#recovery?.abort();
        const client: ClientConnection | undefined = this.#client;
        if (!this.#resumable || client === undefined || !client.reconnecting) {
            this.#end(error);
        }
    }

    /** Reconciles a resumable stream after its client restored the connection. */
    #connectionRestored(): void {
        this.#reconnected = true;
        const client: ClientConnection | undefined = this.#client;
        if (client !== undefined) {
            void this.#restore(client);
        }
    }

    /** The subscription is live before looking for a receipt missed by the replaced socket. */
    async #restore(client: ClientConnection): Promise<void> {
        this.#recovery?.abort();
        const recovery: AbortController = new AbortController();
        this.#recovery = recovery;
        const signal: AbortSignal = AbortSignal.any([recovery.signal, AbortSignal.timeout(5000)]);
        try {
            const { sessionKey, inputId }: StreamAccepted = await this.#accepted;
            if (sessionKey === undefined || this.#ended || signal.aborted) {
                return;
            }
            if (this.#following !== sessionKey) {
                await this.#follow(client, sessionKey, signal);
            }
            if (
                this.#following !== sessionKey ||
                this.#ended ||
                signal.aborted ||
                client.hello.features.sessionHistory !== true ||
                !client.hello.features.methods.includes(Method.SessionsTranscript)
            ) {
                return;
            }
            let terminal: TurnEndData | undefined;
            if (
                this.#indexedReceiptsAtOpen &&
                inputId !== undefined &&
                client.hello.features.methods.includes(Method.SessionsTurnReceipt)
            ) {
                terminal = await SessionTerminalReader.receipt(
                    client,
                    { id: sessionKey, inputId, streamId: this.streamId },
                    recovery.signal,
                );
            } else if (this.#generatedStreamId) {
                // The older transcript fallback can only identify a transport-generated stream.
                terminal = await SessionTerminalReader.read(
                    client,
                    sessionKey,
                    this.streamId,
                    signal,
                );
            }
            if (terminal !== undefined && !recovery.signal.aborted) {
                this.#finish(terminal);
            }
        } catch (error: unknown) {
            if (!recovery.signal.aborted && isConversationUnavailable(error)) {
                this.#loseConversation(conversationUnavailable(error));
            }
        } finally {
            if (this.#recovery === recovery) {
                this.#recovery = undefined;
            }
        }
    }

    async #observeResult(): Promise<void> {
        try {
            await this.result;
        } catch {
            /** Consumers observe failure through result or iteration. */
        }
    }
    async #cancel(error: Error): Promise<void> {
        if (this.#ended) {
            return;
        }
        const client: ClientConnection | undefined = this.#client;
        this.#end(error);
        try {
            const accepted: StreamAccepted = await this.#accepted;
            if (client?.connected !== true) {
                return;
            }
            const runId: string | undefined = this.#reconnected
                ? (await client.call(Method.TasksList, {})).find(
                      (task: { readonly streamId: string; readonly runId: string }): boolean =>
                          task.streamId === this.streamId,
                  )?.runId
                : accepted.runId;
            if (runId !== undefined) {
                await client.call(Method.TasksCancel, { id: runId });
            }
        } catch {
            /** A failed start or disconnected socket already has no locally owned run. */
        }
    }
    #receive(frame: GatewayEvent): void {
        if (frame.event !== 'turn.event' && frame.event !== 'turn.end') {
            return;
        }
        const data: JsonValue = frame.data;
        if (!TurnStream.#record(data) || data['streamId'] !== this.streamId) {
            return;
        }
        if (frame.event === 'turn.event') {
            this.#receiveEvent(data);
            return;
        }
        if (validators.turnEnd(data)) {
            this.#finishLive(data);
            return;
        }
        const historyId: JsonValue | undefined = data['historyId'];
        if (typeof this.#liveReceiptId === 'string' && historyId !== this.#liveReceiptId) {
            return;
        }
        this.#end(
            new TransportError(
                TransportErrorCode.Protocol,
                'The reply has ended, but this version of the app cannot read its result. Reload or update the app to see it.',
            ),
        );
    }

    /**
     * Queues one event. What this client cannot keep or read never stops the server run: a reader
     * that fell behind loses its live view, and an event kind from a newer server is skipped.
     */
    #receiveEvent(data: JsonObject): void {
        if (this.#lagged) {
            return;
        }
        const event: JsonValue | undefined = data['event'];
        let bytes: number = 0;
        try {
            if (event !== undefined) {
                bytes = this.#measure.measure(event);
            }
            if (validators.turnEvent(data)) {
                this.#events.push(data.event, bytes);
                return;
            }
        } catch (error: unknown) {
            this.#lagged = true;
            this.#events.end(
                error instanceof RangeError
                    ? new TransportError(TransportErrorCode.Limit, 'Stream consumer fell behind')
                    : asError(error),
            );
            return;
        }
        if (!this.#reportedUnreadable) {
            this.#reportedUnreadable = true;
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Skipped a turn event this client version cannot read',
            );
        }
    }

    /** Routes by the validated JSON envelope's identity before inspecting its potentially large event. */
    static #record(value: JsonValue): value is JsonObject {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    /** A caller-chosen stream id can recur on another connection; its input id cannot. */
    #finishLive(data: TurnEndData): void {
        if (this.#requiresLiveInput) {
            if (this.#liveReceiptId === undefined) {
                this.#earlyTerminal ??= data;
                return;
            }
            if (this.#liveReceiptId !== null && data.historyId !== this.#liveReceiptId) {
                return;
            }
        }
        this.#finish(data);
    }

    /** A live or saved receipt settles this observer without issuing a cancellation. */
    #finish(data: TurnEndData): void {
        if (this.#ended) {
            return;
        }
        if (data.ok && data.result !== undefined) {
            this.#completion.resolve(data.result);
            this.#end();
        } else {
            this.#end(
                new TransportError(
                    TransportErrorCode.Remote,
                    data.error?.message ?? 'Turn failed without a result',
                    data.error,
                ),
            );
        }
    }

    /** Authorization loss settles this local view without a remote cancellation or unsubscribe. */
    #loseConversation(failure: TransportError): void {
        this.#following = undefined;
        this.#events.discard();
        this.#end(failure);
    }

    #end(error?: Error): void {
        if (this.#ended) {
            return;
        }
        this.#ended = true;
        this.#earlyTerminal = undefined;
        this.#recovery?.abort();
        this.#recovery = undefined;
        const following: string | undefined = this.#following;
        const client: ClientConnection | undefined = this.#client;
        this.#following = undefined;
        if (following !== undefined && client?.connected === true) {
            void client
                .call(Method.SessionsUnsubscribe, { sessionId: following })
                .catch((): void => undefined);
        }
        this.#releaseSlot?.();
        this.#releaseSlot = undefined;
        this.#unlisten?.();
        this.#unclose?.();
        this.#unreconnect?.();
        this.#unwatchSession?.();
        this.#unlisten = undefined;
        this.#unclose = undefined;
        this.#unreconnect = undefined;
        this.#unwatchSession = undefined;
        this.#client = undefined;
        clearTimeout(this.#timer);
        this.#timer = undefined;
        this.#signal?.removeEventListener('abort', this.#abort);
        this.#signal = undefined;
        if (error !== undefined) {
            this.#completion.reject(error);
        }
        this.#events.end(error);
    }
}
/** Converts a rejection only at the asynchronous error boundary. */
function asError(error: unknown): Error {
    return error instanceof Error
        ? error
        : new TransportError(TransportErrorCode.Connection, 'Streaming operation failed');
}
