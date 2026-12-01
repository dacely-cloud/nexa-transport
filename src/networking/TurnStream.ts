import { Method } from 'nexa-protocol/gateway/Method.js';
import type { StreamOptions } from '../interface/StreamOptions.js';
import type { AskResult, WireTurnEvent } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { StreamAccepted, StreamParams } from 'nexa-protocol/gateway/ProtocolTypes.js';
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

/** A turn's events, terminal result, and server-side cancellation handle. */
export class TurnStream implements AsyncIterable<WireTurnEvent> {
    readonly #events: EventStream<WireTurnEvent>;
    #client: ClientConnection | undefined;
    readonly #accepted: Promise<StreamAccepted>;
    readonly #completion: PromiseWithResolvers<AskResult> = Promise.withResolvers<AskResult>();
    #unlisten: (() => void) | undefined;
    #unclose: (() => void) | undefined;
    #unreconnect: (() => void) | undefined;
    /** Set once the connection was restored after the stream started; its server run id changed. */
    #reconnected: boolean = false;
    readonly #resumable: boolean;
    /** The conversation this stream subscribed to so a resumed run reaches it, until it ends. */
    #following: string | undefined;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #signal: AbortSignal | undefined;
    readonly #abort: () => void;
    #ended: boolean = false;
    #releaseSlot: (() => void) | undefined;
    readonly #measure: JsonSerializedBytes;
    /** Client-chosen id, registered before any RPC can emit events. */
    public readonly streamId: string;
    /** Settles when turn.end arrives, even if events have not yet been consumed. */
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
                if (options.resumable !== true || !client.reconnecting) {
                    this.#end(error);
                }
            });
            if (options.resumable === true) {
                this.#unreconnect = client.onReconnect((): void => {
                    this.#reconnected = true;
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
    public async steer(message: string): Promise<boolean> {
        if (!message.trim() || message.length > 16_384) {
            throw new RangeError('Invalid steering message');
        }
        if (this.#ended) {
            return false;
        }
        const accepted: StreamAccepted = await this.#accepted;
        if (this.#ended || this.#client === undefined) {
            return false;
        }
        const result: ResultOf<typeof Method.AgentSteer> = await this.#client.call(
            Method.AgentSteer,
            {
                runId: accepted.runId,
                message,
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
    /** Consuming partially and breaking cancels the remaining server run. */
    public async *[Symbol.asyncIterator](): AsyncGenerator<WireTurnEvent, void> {
        try {
            for await (const event of this.#events) {
                yield event;
            }
        } finally {
            if (!this.#ended) {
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
            if (this.#resumable && accepted.sessionKey !== undefined && client !== undefined) {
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
    async #follow(client: ClientConnection, sessionId: string): Promise<void> {
        if (!client.hello.features.methods.includes(Method.SessionsSubscribe)) {
            return;
        }
        try {
            await client.call(Method.SessionsSubscribe, { sessionId });
            if (this.#ended) {
                await client.call(Method.SessionsUnsubscribe, { sessionId });
                return;
            }
            this.#following = sessionId;
        } catch {
            /** Without the subscription the stream still receives a run that continues on this connection. */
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
        try {
            if (frame.event !== 'turn.event' && frame.event !== 'turn.end') {
                return;
            }
            const data: JsonValue = frame.data;
            if (!TurnStream.#record(data) || data['streamId'] !== this.streamId) {
                return;
            }
            if (frame.event === 'turn.event') {
                const event: JsonValue | undefined = data['event'];
                if (event === undefined) {
                    throw new TransportError(TransportErrorCode.Protocol, 'Missing turn event');
                }
                let bytes: number;
                try {
                    bytes = this.#measure.measure(event);
                } catch (error: unknown) {
                    if (error instanceof RangeError) {
                        throw new TransportError(
                            TransportErrorCode.Limit,
                            'Stream consumer fell behind',
                        );
                    }
                    throw error;
                }
                if (!validators.turnEvent(frame.data)) {
                    throw new TransportError(TransportErrorCode.Protocol, 'Invalid turn event');
                }
                if (frame.data.streamId === this.streamId) {
                    this.#events.push(frame.data.event, bytes);
                }
            } else if (frame.event === 'turn.end') {
                if (!validators.turnEnd(frame.data)) {
                    throw new TransportError(
                        TransportErrorCode.Protocol,
                        'Invalid turn completion',
                    );
                }
                if (frame.data.streamId !== this.streamId) {
                    return;
                }
                if (frame.data.ok && frame.data.result !== undefined) {
                    this.#completion.resolve(frame.data.result);
                    this.#end();
                } else {
                    throw new TransportError(
                        TransportErrorCode.Remote,
                        frame.data.error?.message ?? 'Turn failed without a result',
                        frame.data.error,
                    );
                }
            }
        } catch (error: unknown) {
            void this.#cancel(asError(error));
        }
    }

    /** Routes by the validated JSON envelope's identity before inspecting its potentially large event. */
    static #record(value: JsonValue): value is JsonObject {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
    #end(error?: Error): void {
        if (this.#ended) {
            return;
        }
        this.#ended = true;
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
        this.#unlisten = undefined;
        this.#unclose = undefined;
        this.#unreconnect = undefined;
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
