// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { Method } from 'nexa-protocol/gateway/Method.js';
import type {
    AttachEnvironmentParams,
    AttachedEnvironment,
    AttachedEnvironmentErrorResult,
    AttachedEnvironmentExec,
    AttachedEnvironmentExecResult,
    AttachedEnvironmentOperation,
    AttachedEnvironmentReplication,
    AttachedEnvironmentRequestData,
    AttachedEnvironmentRespondResult,
    AttachedEnvironmentResult,
} from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import type { NexaClient } from '../networking/NexaClient.js';
import { TransportError, TransportErrorCode } from '../networking/TransportError.js';
import { EventName } from '../protocol/Events.js';
import { AttachedEnvironmentFailure } from './AttachedEnvironmentFailure.js';
import type {
    AttachedEnvironmentHandlers,
    AttachedEnvironmentRequestContext,
} from './AttachedEnvironmentHandlers.js';
import {
    AttachedEnvironmentReplicas,
    type AttachedEnvironmentReplicaAttachment,
    type AttachedEnvironmentReplicaProvider,
    type AttachedEnvironmentReplicaService,
} from './AttachedEnvironmentReplicas.js';
import { AttachedEnvironmentResults } from './AttachedEnvironmentResults.js';

export { AttachedEnvironmentFailure } from './AttachedEnvironmentFailure.js';
export type { AttachedEnvironmentFailureOptions } from './AttachedEnvironmentFailure.js';
export type {
    AttachedEnvironmentHandlers,
    AttachedEnvironmentRequestContext,
} from './AttachedEnvironmentHandlers.js';
export type {
    AttachedEnvironmentReplicaProvider,
    AttachedEnvironmentReplicaSource,
} from './AttachedEnvironmentReplicas.js';

/**
 * How an attached environment is served.
 *
 * @typeParam R - The replica provider's handle for one replica.
 */
export interface AttachedEnvironmentHostOptions<R = never> {
    /** Attach again after the client reconnects, under a new id. Default true. */
    readonly reattach?: boolean;
    /** Receives failures to answer a request or to attach again. */
    readonly onError?: (error: Error) => void;
    /**
     * Largest JSON frame an answer may use. Defaults to the gateway's `maxPayloadBytes`; set it
     * lower when the client was connected with a smaller `maxMessageBytes`.
     */
    readonly maximumFrameBytes?: number;
    /**
     * Makes replicas of the environment. When the gateway advertises `attachedReplicas`, the
     * environment is attached with the provider's `replication` and Nexa may ask for replicas;
     * otherwise the provider is never used. A `replication` in the definition itself is ignored.
     */
    readonly replicas?: AttachedEnvironmentReplicaProvider<R>;
}

/** Receives one validated request for an environment this client attached. */
type RequestListener = (data: AttachedEnvironmentRequestData) => void;

/** Routes `environment.request` events of one client to its hosts with a single subscription. */
class AttachedEnvironmentDispatch {
    static readonly #clients: WeakMap<NexaClient, AttachedEnvironmentDispatch> = new WeakMap();
    readonly #listeners: Map<string, RequestListener> = new Map();
    readonly #client: NexaClient;
    #unsubscribe: (() => void) | null = null;

    private constructor(client: NexaClient) {
        this.#client = client;
    }

    /** The client's dispatcher, created on first use. */
    public static of(client: NexaClient): AttachedEnvironmentDispatch {
        let dispatch: AttachedEnvironmentDispatch | undefined = this.#clients.get(client);
        if (dispatch === undefined) {
            dispatch = new AttachedEnvironmentDispatch(client);
            this.#clients.set(client, dispatch);
        }
        return dispatch;
    }

    /** Routes requests for `id` to `listener`. */
    public add(id: string, listener: RequestListener): void {
        this.#listeners.set(id, listener);
        this.#unsubscribe ??= this.#client.on(
            EventName.EnvironmentRequest,
            (data: AttachedEnvironmentRequestData): void => {
                this.#listeners.get(data.environmentId)?.(data);
            },
        );
    }

    /** Stops routing requests for `id`; the last removal drops the subscription. */
    public remove(id: string): void {
        this.#listeners.delete(id);
        if (this.#listeners.size === 0) {
            this.#unsubscribe?.();
            this.#unsubscribe = null;
            AttachedEnvironmentDispatch.#clients.delete(this.#client);
        }
    }
}

/**
 * Lends an environment to a client's turns and answers every request Nexa sends for it.
 *
 * @remarks
 * Attach once, name {@link AttachedEnvironmentHost.id} in a turn's `attachedEnvironments`, and
 * the turn's tools run through the handlers. Requests are served concurrently. The environment
 * lives as long as the connection: after a reconnect it is attached again under a new id (see
 * {@link AttachedEnvironmentHost.onAttach}), and {@link AttachedEnvironmentHost.detach} or
 * disposal ends it, cancelling requests still running.
 *
 * @example
 * ```ts
 * const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(client, definition, handlers);
 * const turn = client.stream({ message: 'Run the tests', attachedEnvironments: [host.id] });
 * ```
 */
export class AttachedEnvironmentHost implements AsyncDisposable {
    readonly #client: NexaClient;
    readonly #definition: AttachEnvironmentParams;
    readonly #handlers: AttachedEnvironmentHandlers;
    readonly #options: AttachedEnvironmentHostOptions;
    readonly #attachListeners: Set<(environment: AttachedEnvironment) => void> = new Set();
    readonly #lifetime: AbortController = new AbortController();
    readonly #running: Set<Promise<void>> = new Set();
    #environment: AttachedEnvironment;
    #verification: AttachEnvironmentParams['verification'];
    #replicas: AttachedEnvironmentReplicaService | null = null;
    #generation: AbortController = new AbortController();
    #unsubscribeReconnect: (() => void) | null = null;

    private constructor(
        client: NexaClient,
        definition: AttachEnvironmentParams,
        handlers: AttachedEnvironmentHandlers,
        options: AttachedEnvironmentHostOptions<never>,
        environment: AttachedEnvironment,
        verification: AttachEnvironmentParams['verification'],
    ) {
        this.#client = client;
        this.#definition = definition;
        this.#handlers = handlers;
        this.#options = options;
        this.#environment = environment;
        this.#verification = verification;
    }

    /** Whether the client's gateway serves attached environments. */
    public static supported(client: NexaClient): boolean {
        return (
            client.connected &&
            client.hello.features.attachedEnvironments === true &&
            [
                Method.EnvironmentsAttach,
                Method.EnvironmentsDetach,
                Method.EnvironmentsRespond,
            ].every((method: Method): boolean => client.hello.features.methods.includes(method))
        );
    }

    /** Whether the client's gateway lets attached environments offer replicas. */
    public static replicasSupported(client: NexaClient): boolean {
        return (
            AttachedEnvironmentHost.supported(client) &&
            client.hello.features.attachedReplicas === true
        );
    }

    /**
     * Attaches an environment and starts answering its requests.
     *
     * @throws {TransportError} When the gateway does not serve attached environments.
     */
    public static async attach<R = never>(
        client: NexaClient,
        definition: AttachEnvironmentParams,
        handlers: AttachedEnvironmentHandlers,
        options: AttachedEnvironmentHostOptions<R> = {},
    ): Promise<AttachedEnvironmentHost> {
        if (!AttachedEnvironmentHost.supported(client)) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Attached environments require an updated Nexa gateway',
            );
        }
        const { replicas: provider, ...serving } = options;
        const replication: AttachedEnvironmentReplication | undefined =
            provider !== undefined && AttachedEnvironmentHost.replicasSupported(client)
                ? provider.replication
                : undefined;
        const params: AttachEnvironmentParams = AttachedEnvironmentHost.#attachParams(
            client,
            definition,
            replication,
        );
        const environment: AttachedEnvironment = await client.call(
            Method.EnvironmentsAttach,
            params,
        );
        const host: AttachedEnvironmentHost = new AttachedEnvironmentHost(
            client,
            definition,
            handlers,
            serving,
            environment,
            params.verification,
        );
        if (provider !== undefined && replication !== undefined) {
            host.#replicas = new AttachedEnvironmentReplicas<R>(
                provider,
                (made, served, nested): Promise<AttachedEnvironmentReplicaAttachment> =>
                    AttachedEnvironmentHost.attach<R>(
                        client,
                        { ...made, replicaOf: host.id },
                        served,
                        {
                            ...serving,
                            reattach: false,
                            ...(nested === undefined ? {} : { replicas: nested }),
                        },
                    ),
            );
        }
        host.#listen();
        if (options.reattach !== false) {
            host.#unsubscribeReconnect = client.onReconnect((): void => {
                void host.#reattach();
            });
        }
        return host;
    }

    /**
     * The attach request: scoped execution only when negotiated, replication only from a provider
     * and `replicaOf` only when the gateway serves replicas.
     */
    static #attachParams(
        client: NexaClient,
        definition: AttachEnvironmentParams,
        replication: AttachedEnvironmentReplication | undefined,
    ): AttachEnvironmentParams {
        const {
            verification,
            replication: _declared,
            replicaOf,
            ...base
        }: AttachEnvironmentParams = definition;
        const replicas: boolean = client.hello.features.attachedReplicas === true;
        return {
            ...base,
            ...(verification !== undefined && client.hello.features.attachedScopedExec === true
                ? { verification }
                : {}),
            ...(replication === undefined ? {} : { replication }),
            ...(replicas && replicaOf !== undefined ? { replicaOf } : {}),
        };
    }

    /** The environment as currently attached. */
    public get environment(): AttachedEnvironment {
        return this.#environment;
    }

    /** The id to name in a turn's `attachedEnvironments`; it changes when the client reconnects. */
    public get id(): string {
        return this.#environment.id;
    }

    /** Requests being served right now. */
    public get active(): number {
        return this.#running.size;
    }

    /** Replicas of this environment that are attached and not yet discarded. */
    public get replicaCount(): number {
        return this.#replicas?.size ?? 0;
    }

    /** Observes each new attachment after a reconnect. Returns an unsubscribe function. */
    public onAttach(listener: (environment: AttachedEnvironment) => void): () => void {
        this.#attachListeners.add(listener);
        return (): void => {
            this.#attachListeners.delete(listener);
        };
    }

    /** Detaches the environment, cancels requests still running and waits for them to settle. Idempotent. */
    public async detach(): Promise<void> {
        if (this.#lifetime.signal.aborted) {
            await Promise.allSettled([...this.#running]);
            return;
        }
        this.#lifetime.abort();
        this.#generation.abort();
        this.#unsubscribeReconnect?.();
        AttachedEnvironmentDispatch.of(this.#client).remove(this.#environment.id);
        try {
            if (this.#client.connected) {
                await this.#client.call(Method.EnvironmentsDetach, { id: this.#environment.id });
            }
        } finally {
            await Promise.allSettled([...this.#running]);
            await this.#discardReplicas();
        }
    }

    /** Detaches the environment. */
    public async [Symbol.asyncDispose](): Promise<void> {
        await this.detach();
    }

    #listen(): void {
        const generation: AbortController = this.#generation;
        AttachedEnvironmentDispatch.of(this.#client).add(
            this.#environment.id,
            (data: AttachedEnvironmentRequestData): void => {
                const work: Promise<void> = this.#serve(data, generation.signal);
                this.#running.add(work);
                void work.finally((): void => {
                    this.#running.delete(work);
                });
            },
        );
    }

    async #reattach(): Promise<void> {
        if (this.#lifetime.signal.aborted) {
            return;
        }
        AttachedEnvironmentDispatch.of(this.#client).remove(this.#environment.id);
        this.#generation.abort();
        this.#generation = new AbortController();
        await this.#discardReplicas();
        try {
            const params: AttachEnvironmentParams = AttachedEnvironmentHost.#attachParams(
                this.#client,
                this.#definition,
                this.#replicas !== null && AttachedEnvironmentHost.replicasSupported(this.#client)
                    ? this.#replicas.replication
                    : undefined,
            );
            this.#environment = await this.#client.call(Method.EnvironmentsAttach, params);
            this.#verification = params.verification;
        } catch (error: unknown) {
            this.#report(error);
            return;
        }
        if (this.#lifetime.signal.aborted) {
            return;
        }
        this.#listen();
        for (const listener of this.#attachListeners) {
            try {
                listener(this.#environment);
            } catch (error: unknown) {
                this.#report(error);
            }
        }
    }

    /** Runs one request and answers it, unless the environment ended meanwhile. */
    async #serve(data: AttachedEnvironmentRequestData, signal: AbortSignal): Promise<void> {
        const context: AttachedEnvironmentRequestContext = {
            signal,
            environment: this.#environment,
            requestId: data.requestId,
        };
        let result: AttachedEnvironmentResult;
        try {
            result = await this.#run(data.operation, context);
        } catch (error: unknown) {
            result = AttachedEnvironmentHost.#error(error);
        }
        if (signal.aborted) {
            return;
        }
        const budget: number =
            this.#options.maximumFrameBytes ?? this.#client.hello.policy.maxPayloadBytes;
        let accepted: boolean = false;
        try {
            const answer: AttachedEnvironmentRespondResult = await this.#client.call(
                Method.EnvironmentsRespond,
                {
                    requestId: data.requestId,
                    result: AttachedEnvironmentResults.fit(result, budget),
                },
            );
            accepted = answer.accepted;
        } catch (error: unknown) {
            if (!signal.aborted) {
                this.#report(error);
            }
        }
        if (!accepted && result.kind === 'replica') {
            await this.#discardUnclaimed(result.environment.id);
        }
    }

    /** Discards a replica whose answer Nexa did not take, so it never outlives its request. */
    async #discardUnclaimed(replicaId: string): Promise<void> {
        try {
            await this.#replicas?.discard({ kind: 'discard', replicaId });
        } catch (error: unknown) {
            this.#report(error);
        }
    }

    /** Discards every replica, reporting what could not be destroyed. */
    async #discardReplicas(): Promise<void> {
        for (const failure of (await this.#replicas?.discardAll()) ?? []) {
            this.#report(failure);
        }
    }

    #run(
        operation: AttachedEnvironmentOperation,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentResult> {
        switch (operation.kind) {
            case 'exec':
                return this.#exec(operation, context);
            case 'read':
                return this.#handlers.read(operation, context);
            case 'write':
                return this.#handlers.write(operation, context);
            case 'list':
                return this.#handlers.list(operation, context);
            case 'stat':
                return this.#handlers.stat(operation, context);
            case 'remove':
                return this.#handlers.remove(operation, context);
            case 'replicate':
                return this.#replicaService().replicate(operation, context);
            case 'promote':
                return this.#replicaService().promote(operation, context);
            case 'discard':
                return this.#replicaService().discard(operation);
        }
    }

    /** The replica service, which exists only when this environment declared replication. */
    #replicaService(): AttachedEnvironmentReplicaService {
        if (this.#replicas === null) {
            throw new AttachedEnvironmentFailure(
                'unsupported',
                'This attached environment cannot be replicated',
            );
        }
        return this.#replicas;
    }

    async #exec(
        operation: AttachedEnvironmentExec,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentExecResult> {
        if (operation.verification !== undefined && operation.verification !== this.#verification) {
            throw new AttachedEnvironmentFailure(
                'denied',
                'Scoped execution was not negotiated for this attachment',
            );
        }
        if (operation.verification !== undefined && operation.timeoutMs === undefined) {
            throw new AttachedEnvironmentFailure('denied', 'Scoped execution requires a deadline');
        }
        const result: AttachedEnvironmentExecResult = await this.#handlers.exec(operation, context);
        if (operation.verification === undefined && result.cleanup !== undefined) {
            const { cleanup: _cleanup, ...legacy } = result;
            return legacy;
        }
        return result;
    }

    #report(error: unknown): void {
        this.#options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }

    static #error(error: unknown): AttachedEnvironmentErrorResult {
        return error instanceof AttachedEnvironmentFailure
            ? {
                  kind: 'error',
                  code: error.code,
                  message: error.message,
                  ...(error.partial ? { partial: true } : {}),
              }
            : {
                  kind: 'error',
                  code: 'failed',
                  message: error instanceof Error ? error.message : String(error),
              };
    }
}
