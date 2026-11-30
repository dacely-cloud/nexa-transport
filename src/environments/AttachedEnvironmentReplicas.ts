// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type {
    AttachEnvironmentParams,
    AttachedEnvironment,
    AttachedEnvironmentDiscard,
    AttachedEnvironmentDoneResult,
    AttachedEnvironmentProcesses,
    AttachedEnvironmentPromote,
    AttachedEnvironmentPromotedResult,
    AttachedEnvironmentReplicaResult,
    AttachedEnvironmentReplicate,
    AttachedEnvironmentReplication,
} from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import { AttachedEnvironmentFailure } from './AttachedEnvironmentFailure.js';
import type {
    AttachedEnvironmentHandlers,
    AttachedEnvironmentRequestContext,
} from './AttachedEnvironmentHandlers.js';

/** A replica a provider made, ready to be attached and served. */
export interface AttachedEnvironmentReplicaSource<R> {
    /**
     * How the replica is described to Nexa. The host sets `replicaOf` and, when `replicas` is
     * given, `replication`; values given here for either are ignored.
     */
    readonly definition: AttachEnvironmentParams;
    /** Serves the replica's own operations. */
    readonly handlers: AttachedEnvironmentHandlers;
    /** Whether the source's running processes run in the replica too. */
    readonly processes: AttachedEnvironmentProcesses;
    /** The provider's own handle, given back to {@link AttachedEnvironmentReplicaProvider.promote} and discard. */
    readonly replica: R;
    /** Makes replicas of this replica; absent when it cannot be replicated itself. */
    readonly replicas?: AttachedEnvironmentReplicaProvider<R>;
}

/**
 * Makes, promotes and destroys copies of one attached environment.
 *
 * @remarks
 * Give one to {@link AttachedEnvironmentHost.attach} through its options and the host declares
 * `replication` when the gateway advertises `attachedReplicas`. The host attaches every replica on
 * the same connection with `replicaOf`, routes its operations to the replica's own handlers, and
 * discards it when Nexa asks, when Nexa refuses the replicate answer (the request was cancelled),
 * when the source is detached and when the client reconnects. Throw
 * {@link AttachedEnvironmentFailure} with `unsupported` or `unavailable` to refuse a replicate;
 * throw it with `partial` from {@link AttachedEnvironmentReplicaProvider.promote} only when the
 * source may have been changed and could not be restored. A promote must otherwise leave the
 * source unchanged when it fails.
 *
 * @typeParam R - The provider's handle for one replica.
 */
export interface AttachedEnvironmentReplicaProvider<R> {
    /** The replication contract the provider implements. */
    readonly replication: AttachedEnvironmentReplication;
    /** Creates an independent copy of the source in its current state. */
    replicate(
        operation: AttachedEnvironmentReplicate,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaSource<R>>;
    /** Carries the replica's created, changed and removed files into the source. */
    promote(
        replica: R,
        operation: AttachedEnvironmentPromote,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentPromotedResult>;
    /** Destroys the replica. Called once per replica; the host has already detached it. */
    discard(replica: R): Promise<void>;
}

/** An attached replica as the host serving it reports it. */
export interface AttachedEnvironmentReplicaAttachment {
    readonly environment: AttachedEnvironment;
    /** Detaches the replica and stops serving it, discarding its own replicas first. */
    detach(): Promise<void>;
}

/** Attaches one replica on the source's connection; supplied by the source's host. */
export type AttachedEnvironmentReplicaAttach<R> = (
    definition: AttachEnvironmentParams,
    handlers: AttachedEnvironmentHandlers,
    replicas: AttachedEnvironmentReplicaProvider<R> | undefined,
) => Promise<AttachedEnvironmentReplicaAttachment>;

/** The replica operations one source host serves, independent of the provider's handle type. */
export interface AttachedEnvironmentReplicaService {
    /** The contract to declare on attach. */
    readonly replication: AttachedEnvironmentReplication;
    /** Replicas currently held. */
    readonly size: number;
    replicate(
        operation: AttachedEnvironmentReplicate,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaResult>;
    promote(
        operation: AttachedEnvironmentPromote,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentPromotedResult>;
    discard(operation: AttachedEnvironmentDiscard): Promise<AttachedEnvironmentDoneResult>;
    /** Discards every replica; the failures are returned, never thrown. */
    discardAll(): Promise<readonly Error[]>;
}

/** One replica the service holds. */
interface HeldReplica<R> {
    readonly attachment: AttachedEnvironmentReplicaAttachment;
    readonly replica: R;
}

/**
 * The replicas of one source environment, keyed by the id Nexa knows them under.
 *
 * @typeParam R - The provider's handle for one replica.
 */
export class AttachedEnvironmentReplicas<R> implements AttachedEnvironmentReplicaService {
    readonly #provider: AttachedEnvironmentReplicaProvider<R>;
    readonly #attach: AttachedEnvironmentReplicaAttach<R>;
    readonly #held: Map<string, HeldReplica<R>> = new Map();

    /**
     * @param provider - Makes, promotes and destroys the copies.
     * @param attach - Attaches a made copy on the source's connection with `replicaOf` set.
     */
    public constructor(
        provider: AttachedEnvironmentReplicaProvider<R>,
        attach: AttachedEnvironmentReplicaAttach<R>,
    ) {
        this.#provider = provider;
        this.#attach = attach;
    }

    public get replication(): AttachedEnvironmentReplication {
        return this.#provider.replication;
    }

    public get size(): number {
        return this.#held.size;
    }

    /** Makes a copy, attaches it and answers with its view; a copy that cannot be attached is destroyed. */
    public async replicate(
        operation: AttachedEnvironmentReplicate,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaResult> {
        const made: AttachedEnvironmentReplicaSource<R> = await this.#provider.replicate(
            operation,
            context,
        );
        let attachment: AttachedEnvironmentReplicaAttachment;
        try {
            context.signal.throwIfAborted();
            attachment = await this.#attach(made.definition, made.handlers, made.replicas);
        } catch (error: unknown) {
            await this.#provider.discard(made.replica);
            throw error;
        }
        this.#held.set(attachment.environment.id, { attachment, replica: made.replica });
        return { kind: 'replica', environment: attachment.environment, processes: made.processes };
    }

    /** Carries a held replica's changes into the source. */
    public promote(
        operation: AttachedEnvironmentPromote,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentPromotedResult> {
        const held: HeldReplica<R> | undefined = this.#held.get(operation.replicaId);
        if (held === undefined) {
            return Promise.reject(
                new AttachedEnvironmentFailure(
                    'not-found',
                    `'${operation.replicaId}' is not a replica of this environment`,
                ),
            );
        }
        return this.#provider.promote(held.replica, operation, context);
    }

    /** Detaches and destroys a held replica; an unknown id is already discarded. */
    public async discard(
        operation: AttachedEnvironmentDiscard,
    ): Promise<AttachedEnvironmentDoneResult> {
        const failures: readonly Error[] = await this.#release(operation.replicaId);
        if (failures.length > 0) {
            throw new AttachedEnvironmentFailure(
                'failed',
                failures.map((failure: Error): string => failure.message).join('; '),
            );
        }
        return { kind: 'done' };
    }

    public async discardAll(): Promise<readonly Error[]> {
        const results: readonly (readonly Error[])[] = await Promise.all(
            [...this.#held.keys()].map((id: string): Promise<readonly Error[]> =>
                this.#release(id),
            ),
        );
        return results.flat();
    }

    /** Forgets, detaches and destroys one replica, returning what failed. */
    async #release(id: string): Promise<readonly Error[]> {
        const held: HeldReplica<R> | undefined = this.#held.get(id);
        if (held === undefined) {
            return [];
        }
        this.#held.delete(id);
        const failures: Error[] = [];
        try {
            await held.attachment.detach();
        } catch (error: unknown) {
            failures.push(AttachedEnvironmentReplicas.#asError(error));
        }
        try {
            await this.#provider.discard(held.replica);
        } catch (error: unknown) {
            failures.push(AttachedEnvironmentReplicas.#asError(error));
        }
        return failures;
    }

    static #asError(error: unknown): Error {
        return error instanceof Error ? error : new Error(String(error));
    }
}
