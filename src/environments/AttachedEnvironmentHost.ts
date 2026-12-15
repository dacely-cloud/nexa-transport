// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { Method } from 'nexa-protocol/gateway/Method.js';
import type { HelloOk } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type {
    AttachEnvironmentParams,
    AttachedEnvironment,
    AttachedEnvironmentErrorResult,
    AttachedEnvironmentExcelText,
    AttachedEnvironmentExcelTextResult,
    AttachedEnvironmentExec,
    AttachedEnvironmentExecResult,
    AttachedEnvironmentOperation,
    AttachedEnvironmentReplicaResult,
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
import { AttachedEnvironmentMcpOwner, type McpOperation } from './AttachedEnvironmentMcpOwner.js';
import { AttachedEnvironmentResults } from './AttachedEnvironmentResults.js';

export { AttachedEnvironmentFailure } from './AttachedEnvironmentFailure.js';
export type { AttachedEnvironmentFailureOptions } from './AttachedEnvironmentFailure.js';
export type {
    AttachedEnvironmentHandlers,
    AttachedEnvironmentRequestContext,
} from './AttachedEnvironmentHandlers.js';
export type {
    AttachedEnvironmentReplicaProvider,
    AttachedEnvironmentReplicaReservations,
    AttachedEnvironmentReplicaSource,
} from './AttachedEnvironmentReplicas.js';

/**
 * How an attached environment is served.
 *
 * @typeParam R - The replica provider's handle for one replica.
 */
export interface AttachedEnvironmentHostOptions<R = never> {
    /**
     * Attach again after the client reconnects. Default true. Under a {@link key} the environment
     * keeps its id; without one it gets a new id.
     */
    readonly reattach?: boolean;
    /**
     * A stable key for the environment, unique to it among the principal's environments (a trial
     * or sandbox id). When the gateway serves keys, the environment keeps its id across reconnects,
     * gateway restarts and replicas, the turns that use it keep running while the client
     * reconnects, and requests Nexa sends again after a reconnect are answered once: a request
     * still running is answered when it finishes, one already answered gets the same answer again.
     * MCP requests end on disconnect and are never replayed.
     * Excel text requests are scoped to one attachment and are read again if sent after reattachment.
     */
    readonly key?: string;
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

/** Dispatch target and its current opt-in to scoped workbook reads. */
interface RequestOwner {
    readonly listen: RequestListener;
    readonly studioAvailable?: () => boolean;
    readonly mcp?: () => AttachedEnvironmentMcpOwner | undefined;
    readonly reservationsAvailable?: () => boolean;
    readonly excelAvailable?: () => boolean;
}

/** A workbook read cannot carry output from a previous connection or attachment. */
interface ExcelAttachment {
    readonly greeting: HelloOk;
    readonly abort: AbortController;
    readonly serving: Set<string>;
    readonly parentAvailable: (() => boolean) | undefined;
    pending: Promise<AttachedEnvironment> | undefined;
}

/** Operations with the existing cross-connection answer behavior. */
type OrdinaryOperation = Exclude<
    AttachedEnvironmentOperation,
    AttachedEnvironmentExcelText | McpOperation
>;

/** Routes `environment.request` events of one client to its hosts with a single subscription. */
class AttachedEnvironmentDispatch {
    static readonly #clients: WeakMap<NexaClient, AttachedEnvironmentDispatch> = new WeakMap();
    readonly #listeners: Map<string, RequestOwner> = new Map();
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
    public add(id: string, owner: RequestOwner): void {
        this.#listeners.set(id, owner);
        this.#unsubscribe ??= this.#client.on(
            EventName.EnvironmentRequest,
            (data: AttachedEnvironmentRequestData): void => {
                this.#listeners.get(data.environmentId)?.listen(data);
            },
        );
    }

    /** Whether the parent actively grants snapshot support on this connection. */
    public reservationsAvailable(id: string): boolean {
        return this.#listeners.get(id)?.reservationsAvailable?.() === true;
    }

    /** A replica may offer Studio only when its live source opted in on this connection. */
    public studioAvailable(id: string): boolean {
        return this.#listeners.get(id)?.studioAvailable?.() === true;
    }

    /** The source authority on this client, if it offers Excel. */
    public excelOwner(id: string): (() => boolean) | undefined {
        return this.#listeners.get(id)?.excelAvailable;
    }

    /** The source's current MCP authority, scoped to this client. */
    public mcpOwner(id: string): AttachedEnvironmentMcpOwner | undefined {
        return this.#listeners.get(id)?.mcp?.();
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
    /** Answers kept for requests Nexa may send again after a reconnect. */
    static readonly #keptAnswers: number = 64;
    readonly #client: NexaClient;
    readonly #definition: AttachEnvironmentParams;
    readonly #handlers: AttachedEnvironmentHandlers;
    readonly #options: AttachedEnvironmentHostOptions;
    readonly #attachListeners: Set<(environment: AttachedEnvironment) => void> = new Set();
    readonly #lifetime: AbortController = new AbortController();
    readonly #running: Set<Promise<void>> = new Set();
    #environment: AttachedEnvironment;
    #verification: AttachEnvironmentParams['verification'];
    #studioGreeting: HelloOk | undefined;
    #replicas: AttachedEnvironmentReplicaService | null = null;
    #snapshotLifetime: AbortController | undefined;
    #generation: AbortController = new AbortController();
    #unsubscribeReconnect: (() => void) | null = null;
    #unsubscribeOwnerClose: (() => void) | undefined;
    #mcp: AttachedEnvironmentMcpOwner | undefined;
    #excel: ExcelAttachment | undefined;
    /** Requests being served, by request id, so one sent again is not run twice. */
    readonly #serving: Set<string> = new Set();
    /** The latest answers, by request id, for requests sent again after a reconnect. */
    readonly #answers: Map<string, AttachedEnvironmentResult> = new Map();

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

    /** Whether this connection supports single-use sibling snapshots. */
    public static replicaReservationsSupported(client: NexaClient): boolean {
        return (
            AttachedEnvironmentHost.replicasSupported(client) &&
            client.hello.features.attachedReplicaReservations === true
        );
    }

    /** Whether the gateway may request isolated text decoding from an opted-in owner. */
    public static pdfTextSupported(client: NexaClient): boolean {
        return (
            AttachedEnvironmentHost.supported(client) &&
            client.hello.features.attachedPdfText === true
        );
    }

    /** Whether the gateway permits a scoped owner to render PDF pages. */
    public static pdfPageSupported(client: NexaClient): boolean {
        return (
            AttachedEnvironmentHost.supported(client) &&
            client.hello.features.attachedScopedExec === true &&
            client.hello.features.attachedPdfPage === true
        );
    }

    /** Whether the gateway accepts legacy Excel reads from a scoped attachment owner. */
    public static excelTextSupported(client: NexaClient): boolean {
        return (
            AttachedEnvironmentHost.supported(client) &&
            client.hello.features.attachedScopedExec === true &&
            client.hello.features.attachedExcelText === true
        );
    }

    /** Whether owners can offer MCP tools through this gateway. */
    public static mcpSupported(client: NexaClient): boolean {
        return this.supported(client) && client.hello.features.attachedMcp === true;
    }

    /** Whether the gateway accepts Linux owners offering their preinstalled Rustudio runtime. */
    public static robloxStudioSupported(client: NexaClient): boolean {
        return this.supported(client) && client.hello.features.attachedRobloxStudio === true;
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
        const {
            pdfText,
            pdfPage,
            excelText,
            mcpServers,
            replicaReservations,
            ...base
        }: AttachEnvironmentParams = definition;
        const offered: AttachEnvironmentParams = {
            ...base,
            ...(replicaReservations === true && provider?.reservations !== undefined
                ? { replicaReservations }
                : {}),
            ...(mcpServers !== undefined && handlers.mcp !== undefined
                ? { mcpServers: AttachedEnvironmentMcpOwner.snapshot(mcpServers) }
                : {}),
            ...(pdfText === true && handlers.pdfText !== undefined ? { pdfText } : {}),
            ...(pdfPage === true && handlers.pdfPage !== undefined ? { pdfPage } : {}),
            ...(excelText === true && handlers.excelText !== undefined ? { excelText } : {}),
        };
        const replication: AttachedEnvironmentReplication | undefined =
            provider !== undefined && AttachedEnvironmentHost.replicasSupported(client)
                ? provider.replication
                : undefined;
        const mcp: AttachedEnvironmentMcpOwner | undefined = this.#mcpOffer(client, offered);
        const params: AttachEnvironmentParams = AttachedEnvironmentHost.#attachParams(
            client,
            mcp,
            offered,
            replication,
            options.key,
        );
        const snapshotGreeting: HelloOk | undefined =
            params.replicaReservations === true ? client.hello : undefined;
        const greeting: HelloOk | undefined = params.excelText === true ? client.hello : undefined;
        const studio: HelloOk | undefined = params.robloxStudio === true ? client.hello : undefined;
        const environment: AttachedEnvironment = await client.call(
            Method.EnvironmentsAttach,
            params,
        );
        const host: AttachedEnvironmentHost = new AttachedEnvironmentHost(
            client,
            offered,
            handlers,
            serving,
            environment,
            params.verification,
        );
        if (offered.excelText === true) {
            if (greeting !== undefined && client.connected && client.hello === greeting) {
                host.#beginExcel(greeting, undefined);
            }
        }
        host.#beginSnapshots(snapshotGreeting);
        host.#studioGreeting = studio;
        if (
            offered.excelText === true ||
            offered.mcpServers !== undefined ||
            offered.replicaReservations === true
        ) {
            host.#mcp = mcp;
            host.#unsubscribeOwnerClose = client.onClose((): void => host.#endOwner());
        }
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

    static #mcpOffer(
        client: NexaClient,
        definition: AttachEnvironmentParams,
    ): AttachedEnvironmentMcpOwner | undefined {
        const { mcpServers, replicaOf }: AttachEnvironmentParams = definition;
        if (mcpServers === undefined || !this.mcpSupported(client)) {
            return undefined;
        }
        return AttachedEnvironmentMcpOwner.offer(
            client,
            mcpServers,
            replicaOf,
            replicaOf === undefined
                ? undefined
                : AttachedEnvironmentDispatch.of(client).mcpOwner(replicaOf),
        );
    }

    /**
     * The attach request: scoped execution only when negotiated, replication only from a provider,
     * `replicaOf` only when the gateway serves replicas, and declared roots and exclusions only
     * when it serves them. A gateway without them keeps its file tools at `root`.
     */
    static #attachParams(
        client: NexaClient,
        mcp: AttachedEnvironmentMcpOwner | undefined,
        definition: AttachEnvironmentParams,
        replication: AttachedEnvironmentReplication | undefined,
        key: string | undefined,
    ): AttachEnvironmentParams {
        const {
            verification,
            pdfText,
            pdfPage,
            excelText,
            mcpServers: _servers,
            robloxStudio,
            replication: _declared,
            replicaReservations,
            replicaOf,
            key: _key,
            roots,
            excluded,
            ...base
        }: AttachEnvironmentParams = definition;
        const replicas: boolean = client.hello.features.attachedReplicas === true;
        const declared: boolean = client.hello.features.attachedRoots === true;
        return {
            ...base,
            ...(mcp === undefined ? {} : { mcpServers: mcp.servers }),
            ...(robloxStudio === true &&
            definition.platform === 'linux' &&
            this.robloxStudioSupported(client) &&
            (replicaOf === undefined ||
                (replicas && AttachedEnvironmentDispatch.of(client).studioAvailable(replicaOf)))
                ? { robloxStudio }
                : {}),
            ...(roots !== undefined && declared ? { roots } : {}),
            ...(excluded !== undefined && roots !== undefined && declared ? { excluded } : {}),
            ...(key !== undefined &&
            replicaOf === undefined &&
            client.hello.features.attachedEnvironmentKeys === true
                ? { key }
                : {}),
            ...(verification !== undefined && client.hello.features.attachedScopedExec === true
                ? { verification }
                : {}),
            ...(pdfText === true &&
            verification !== undefined &&
            client.hello.features.attachedScopedExec === true &&
            client.hello.features.attachedPdfText === true
                ? { pdfText }
                : {}),
            ...(pdfPage === true && verification !== undefined && this.pdfPageSupported(client)
                ? { pdfPage }
                : {}),
            ...(excelText === true &&
            verification !== undefined &&
            this.excelTextSupported(client) &&
            (replicaOf === undefined ||
                (replicas &&
                    AttachedEnvironmentDispatch.of(client).excelOwner(replicaOf)?.() === true))
                ? { excelText }
                : {}),
            ...(replication === undefined ? {} : { replication }),
            ...(replicaReservations === true &&
            replication !== undefined &&
            AttachedEnvironmentHost.replicaReservationsSupported(client) &&
            (replicaOf === undefined ||
                AttachedEnvironmentDispatch.of(client).reservationsAvailable(replicaOf))
                ? { replicaReservations }
                : {}),
            ...(replicas && replicaOf !== undefined ? { replicaOf } : {}),
        };
    }

    /** The environment as currently attached. */
    public get environment(): AttachedEnvironment {
        return this.#environment;
    }

    /**
     * The id to name in a turn's `attachedEnvironments`; it changes when the client reconnects,
     * unless the environment was attached under a key the gateway serves.
     */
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
        this.#unsubscribeOwnerClose?.();
        this.#endOwner();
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
        AttachedEnvironmentDispatch.of(this.#client).add(this.#environment.id, {
            ...(this.#definition.robloxStudio === true
                ? {
                      studioAvailable: (): boolean =>
                          this.#client.connected && this.#studioGreeting === this.#client.hello,
                  }
                : {}),
            ...(this.#definition.replicaReservations === true
                ? { reservationsAvailable: (): boolean => this.#snapshotsAvailable() }
                : {}),
            ...(this.#definition.mcpServers === undefined
                ? {}
                : { mcp: (): AttachedEnvironmentMcpOwner | undefined => this.#mcp }),
            ...(this.#definition.excelText === true
                ? { excelAvailable: (): boolean => this.#excelAvailable(this.#excel) }
                : {}),
            listen: (data: AttachedEnvironmentRequestData): void => {
                const operation: AttachedEnvironmentOperation = data.operation;
                const work: Promise<void> | undefined =
                    operation.kind === 'excel-text'
                        ? this.#serveExcel(data, operation)
                        : operation.kind === 'mcp-list' || operation.kind === 'mcp-call'
                          ? this.#serveMcp(data, operation)
                          : this.#ordinary(data.requestId, operation);
                if (work === undefined) {
                    return;
                }
                this.#running.add(work);
                void work.finally((): void => {
                    this.#running.delete(work);
                });
            },
        });
    }

    /** Keeps existing in-flight deduplication and cross-connection replies for ordinary operations. */
    #ordinary(requestId: string, operation: OrdinaryOperation): Promise<void> | undefined {
        if (this.#serving.has(requestId)) {
            return undefined;
        }
        const snapshot: boolean =
            operation.kind === 'materialize' ||
            operation.kind === 'releaseReservation' ||
            (operation.kind === 'replicate' && operation.reserve === true);
        const answered: AttachedEnvironmentResult | undefined = snapshot
            ? undefined
            : this.#answers.get(requestId);
        const signal: AbortSignal =
            (snapshot ? this.#snapshotLifetime : undefined)?.signal ?? this.#generation.signal;
        return answered === undefined
            ? this.#serve(requestId, operation, signal, snapshot)
            : this.#respond(requestId, answered, signal).then((): void => undefined);
    }

    async #reattach(): Promise<void> {
        if (this.#lifetime.signal.aborted) {
            return;
        }
        const keyed: boolean =
            this.#options.key !== undefined &&
            this.#client.hello.features.attachedEnvironmentKeys === true;
        const previous: string = this.#environment.id;
        if (!keyed) {
            // Without a key the gateway ended the environment with the connection: its requests
            // can never be answered, so they stop.
            AttachedEnvironmentDispatch.of(this.#client).remove(previous);
            this.#generation.abort();
            this.#generation = new AbortController();
        }
        // A keyed environment keeps listening under its id: the gateway sends the requests still
        // waiting as soon as it attaches it again, before its answer to the attach arrives.
        await this.#discardReplicas();
        try {
            const mcp: AttachedEnvironmentMcpOwner | undefined = AttachedEnvironmentHost.#mcpOffer(
                this.#client,
                this.#definition,
            );
            const params: AttachEnvironmentParams = AttachedEnvironmentHost.#attachParams(
                this.#client,
                mcp,
                this.#definition,
                this.#replicas !== null && AttachedEnvironmentHost.replicasSupported(this.#client)
                    ? this.#replicas.replication
                    : undefined,
                this.#options.key,
            );
            const greeting: HelloOk | undefined =
                params.excelText === true ? this.#client.hello : undefined;
            const snapshotGreeting: HelloOk | undefined =
                params.replicaReservations === true ? this.#client.hello : undefined;
            const studio: HelloOk | undefined =
                params.robloxStudio === true ? this.#client.hello : undefined;
            const attaching: Promise<AttachedEnvironment> = this.#client.call(
                Method.EnvironmentsAttach,
                params,
            );
            const excel: ExcelAttachment | undefined =
                greeting === undefined ? undefined : this.#beginExcel(greeting, attaching);
            this.#environment = await attaching;
            this.#studioGreeting = studio;
            this.#beginSnapshots(snapshotGreeting);
            if (mcp?.active(this.#client) === true && !this.#lifetime.signal.aborted) {
                this.#mcp = mcp;
            }
            if (excel !== undefined) {
                excel.pending = undefined;
            }
            this.#verification = params.verification;
        } catch (error: unknown) {
            this.#report(error);
            return;
        }
        if (this.#lifetime.signal.aborted) {
            return;
        }
        if (!keyed || this.#environment.id !== previous) {
            AttachedEnvironmentDispatch.of(this.#client).remove(previous);
            this.#listen();
        }
        for (const listener of this.#attachListeners) {
            try {
                listener(this.#environment);
            } catch (error: unknown) {
                this.#report(error);
            }
        }
    }

    /** Runs one request and answers it, unless the environment ended meanwhile. */
    async #serve(
        requestId: string,
        operation: OrdinaryOperation,
        signal: AbortSignal,
        snapshot: boolean,
    ): Promise<void> {
        const context: AttachedEnvironmentRequestContext = {
            signal,
            environment: this.#environment,
            requestId,
        };
        let result: AttachedEnvironmentResult;
        this.#serving.add(requestId);
        try {
            result = await this.#run(operation, context);
        } catch (error: unknown) {
            result = AttachedEnvironmentHost.#error(error);
        } finally {
            this.#serving.delete(requestId);
        }
        if (signal.aborted) {
            if (result.kind === 'replica') {
                await this.#discardUnclaimed(result);
            }
            return;
        }
        const budget: number =
            this.#options.maximumFrameBytes ?? this.#client.hello.policy.maxPayloadBytes;
        const fitted: AttachedEnvironmentResult = AttachedEnvironmentResults.fit(result, budget);
        if (this.#options.key !== undefined && result.kind !== 'replica' && !snapshot) {
            this.#remember(requestId, fitted);
        }
        const accepted: boolean = await this.#respond(requestId, fitted, signal);
        if (
            result.kind === 'replica' &&
            (!accepted || fitted.kind !== 'replica' || signal.aborted)
        ) {
            await this.#discardUnclaimed(result);
        }
    }

    #beginSnapshots(greeting: HelloOk | undefined): void {
        if (
            greeting !== undefined &&
            this.#client.connected &&
            greeting === this.#client.hello &&
            this.#environment.replicaReservations === true &&
            !this.#lifetime.signal.aborted
        ) {
            this.#snapshotLifetime = new AbortController();
        }
    }

    #snapshotsAvailable(): boolean {
        return (
            this.#snapshotLifetime !== undefined &&
            this.#client.connected &&
            AttachedEnvironmentHost.replicaReservationsSupported(this.#client)
        );
    }

    #endOwner(): void {
        this.#snapshotLifetime?.abort();
        this.#snapshotLifetime = undefined;
        if (!this.#lifetime.signal.aborted && this.#replicas !== null) {
            const releasing: Promise<void> = this.#releaseSnapshot();
            this.#running.add(releasing);
            void releasing.finally((): void => {
                this.#running.delete(releasing);
            });
        }
        this.#mcp?.close();
        this.#mcp = undefined;
        this.#endExcel();
    }

    /** MCP calls can have side effects. They never enter the cross-connection replay cache. */
    async #serveMcp(data: AttachedEnvironmentRequestData, operation: McpOperation): Promise<void> {
        const { requestId, environmentId }: AttachedEnvironmentRequestData = data;
        const owner: AttachedEnvironmentMcpOwner | undefined = this.#mcp;
        if (this.#serving.has(requestId)) {
            return;
        }
        this.#serving.add(requestId);
        const signal: AbortSignal =
            owner?.active(this.#client) === true ? owner.signal : this.#generation.signal;
        try {
            let result: AttachedEnvironmentResult;
            try {
                if (!owner?.active(this.#client) || environmentId !== this.id) {
                    throw new AttachedEnvironmentFailure(
                        'unsupported',
                        'MCP tools are unavailable on this attachment',
                    );
                }
                result = await owner.invoke(operation, this.#handlers, {
                    requestId,
                    signal,
                    environment: this.#environment,
                });
            } catch (error: unknown) {
                result = AttachedEnvironmentHost.#error(error);
            }
            if (!signal.aborted && this.#client.connected && owner === this.#mcp) {
                const budget: number =
                    this.#options.maximumFrameBytes ?? this.#client.hello.policy.maxPayloadBytes;
                await this.#respond(
                    requestId,
                    AttachedEnvironmentResults.fit(result, budget),
                    signal,
                );
            }
        } finally {
            this.#serving.delete(requestId);
        }
    }

    /** Starts scoped reads for one exact gateway greeting and attach request. */
    #beginExcel(
        greeting: HelloOk,
        pending: Promise<AttachedEnvironment> | undefined,
    ): ExcelAttachment | undefined {
        this.#endExcel();
        const parent: string | undefined = this.#definition.replicaOf;
        const parentAvailable: (() => boolean) | undefined =
            parent === undefined
                ? undefined
                : AttachedEnvironmentDispatch.of(this.#client).excelOwner(parent);
        if (parent !== undefined && parentAvailable === undefined) {
            return undefined;
        }
        const attachment: ExcelAttachment = {
            greeting,
            abort: new AbortController(),
            serving: new Set(),
            parentAvailable,
            pending,
        };
        this.#excel = attachment;
        return attachment;
    }

    #endExcel(): void {
        const attachment: ExcelAttachment | undefined = this.#excel;
        this.#excel = undefined;
        attachment?.abort.abort();
    }

    /** Requires a successful attach and, for a replica, a still-authorized parent. */
    #excelAvailable(attachment: ExcelAttachment | undefined): boolean {
        return (
            attachment !== undefined &&
            this.#excel === attachment &&
            !attachment.abort.signal.aborted &&
            attachment.pending === undefined &&
            this.#client.connected &&
            this.#client.hello === attachment.greeting &&
            (attachment.parentAvailable === undefined || attachment.parentAvailable())
        );
    }

    /** Decodes afresh under the current attachment and never caches workbook text across a reconnect. */
    async #serveExcel(
        data: AttachedEnvironmentRequestData,
        operation: AttachedEnvironmentExcelText,
    ): Promise<void> {
        const { requestId, environmentId }: AttachedEnvironmentRequestData = data;
        const attachment: ExcelAttachment | undefined = this.#excel;
        if (attachment?.serving.has(requestId) === true) {
            return;
        }
        attachment?.serving.add(requestId);
        const signal: AbortSignal = attachment?.abort.signal ?? this.#generation.signal;
        let result: AttachedEnvironmentResult;
        try {
            if (attachment?.pending !== undefined) {
                await attachment.pending;
            }
            if (
                !this.#excelAvailable(attachment) ||
                environmentId !== this.#environment.id ||
                this.#handlers.excelText === undefined
            ) {
                throw new AttachedEnvironmentFailure(
                    'unsupported',
                    'This environment does not offer Excel text extraction',
                );
            }
            const decoded: AttachedEnvironmentExcelTextResult = await this.#handlers.excelText(
                operation,
                {
                    signal,
                    environment: this.#environment,
                    requestId,
                },
            );
            if (!this.#excelAvailable(attachment)) {
                throw new AttachedEnvironmentFailure(
                    'unavailable',
                    'The scoped workbook attachment ended',
                );
            }
            if (
                !Number.isSafeInteger(decoded.sheets) ||
                decoded.sheets < 1 ||
                decoded.sheets > operation.maxSheets
            ) {
                throw new AttachedEnvironmentFailure(
                    'failed',
                    'The Excel text receipt exceeds the requested sheet bounds',
                );
            }
            if (
                decoded.kind !== 'excel-text' ||
                typeof decoded.text !== 'string' ||
                typeof decoded.truncated !== 'boolean' ||
                typeof decoded.includesNumericCaches !== 'boolean'
            ) {
                throw new AttachedEnvironmentFailure('failed', 'The Excel text receipt is invalid');
            }
            result = {
                kind: 'excel-text',
                text: decoded.text,
                sheets: decoded.sheets,
                truncated: decoded.truncated,
                includesNumericCaches: decoded.includesNumericCaches,
            };
        } catch (error: unknown) {
            result = AttachedEnvironmentHost.#error(error);
        } finally {
            attachment?.serving.delete(requestId);
        }
        if (!signal.aborted && this.#client.connected) {
            const budget: number =
                this.#options.maximumFrameBytes ?? this.#client.hello.policy.maxPayloadBytes;
            await this.#respond(requestId, AttachedEnvironmentResults.fit(result, budget), signal);
        }
    }

    /** Sends one answer; false when Nexa did not take it or the connection was gone. */
    async #respond(
        requestId: string,
        result: AttachedEnvironmentResult,
        signal: AbortSignal,
    ): Promise<boolean> {
        try {
            const answer: AttachedEnvironmentRespondResult = await this.#client.call(
                Method.EnvironmentsRespond,
                { requestId, result },
                { signal },
            );
            return answer.accepted;
        } catch (error: unknown) {
            if (!signal.aborted && this.#client.connected) {
                if (
                    result.kind !== 'error' &&
                    error instanceof TransportError &&
                    error.code === TransportErrorCode.Limit
                ) {
                    await this.#respond(
                        requestId,
                        {
                            kind: 'error',
                            code: 'failed',
                            message:
                                'The environment answer exceeds the available transport budget',
                        },
                        signal,
                    );
                }
                this.#report(error);
            }
            return false;
        }
    }

    /** Keeps an answer for a request Nexa may send again after a reconnect; the latest 64 stay. */
    #remember(requestId: string, result: AttachedEnvironmentResult): void {
        this.#answers.set(requestId, result);
        while (this.#answers.size > AttachedEnvironmentHost.#keptAnswers) {
            const oldest: string | undefined = this.#answers.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.#answers.delete(oldest);
        }
    }

    async #releaseSnapshot(reservation?: string): Promise<void> {
        try {
            await this.#replicas?.releaseReservation(reservation);
        } catch (error: unknown) {
            this.#report(error);
        }
    }

    /** Discards a replica whose answer Nexa did not take, so it never outlives its request. */
    async #discardUnclaimed(result: AttachedEnvironmentReplicaResult): Promise<void> {
        const replicaId: string = result.environment.id;
        if (result.reservation !== undefined) {
            await this.#releaseSnapshot(result.reservation);
        }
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
        operation: OrdinaryOperation,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentResult> {
        switch (operation.kind) {
            case 'exec':
                return this.#exec(operation, context);
            case 'read':
                return this.#handlers.read(operation, context);
            case 'pdf-text':
                if (
                    this.#definition.pdfText !== true ||
                    this.#verification === undefined ||
                    this.#handlers.pdfText === undefined ||
                    this.#client.hello.features.attachedPdfText !== true
                ) {
                    throw new AttachedEnvironmentFailure(
                        'unsupported',
                        'This environment does not offer PDF text extraction',
                    );
                }
                return this.#handlers.pdfText(operation, context);
            case 'pdf-page':
                if (
                    this.#definition.pdfPage !== true ||
                    this.#verification === undefined ||
                    this.#handlers.pdfPage === undefined ||
                    this.#client.hello.features.attachedPdfPage !== true
                ) {
                    throw new AttachedEnvironmentFailure(
                        'unsupported',
                        'This environment does not offer PDF page rendering',
                    );
                }
                return this.#handlers.pdfPage(operation, context);
            case 'write':
                return this.#handlers.write(operation, context);
            case 'list':
                return this.#handlers.list(operation, context);
            case 'stat':
                return this.#handlers.stat(operation, context);
            case 'remove':
                return this.#handlers.remove(operation, context);
            case 'replicate':
                return this.#replicaService(operation.reserve).replicate(operation, context);
            case 'materialize':
                return this.#replicaService(true).materialize(operation, context);
            case 'releaseReservation':
                return this.#replicaService(true).releaseReservation(operation.reservation);
            case 'promote':
                return this.#replicaService().promote(operation, context);
            case 'discard':
                return this.#replicaService().discard(operation);
        }
    }

    /** The replica service, which exists only when this environment declared replication. */
    #replicaService(snapshot: boolean = false): AttachedEnvironmentReplicaService {
        if (snapshot && !this.#snapshotsAvailable()) {
            throw new AttachedEnvironmentFailure(
                'unsupported',
                'No snapshot grant for this source',
            );
        }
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

    /** Reports a failure once and contains errors from the owner's observer. */
    #report(error: unknown): void {
        if (this.#options.onError === undefined) {
            return;
        }
        try {
            void Promise.resolve(
                this.#options.onError(error instanceof Error ? error : new Error(String(error))),
            ).catch((): void => undefined);
        } catch {
            /** Error observers cannot change the operation's settlement. */
        }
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
