// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type {
    AttachEnvironmentParams,
    AttachedEnvironment,
    AttachedEnvironmentDiscard,
    AttachedEnvironmentDoneResult,
    AttachedEnvironmentMaterialize,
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
    /** Single-use snapshot retained at creation only when requested. */
    readonly reservation?: string;
    /** Makes replicas of this replica; absent when it cannot be replicated itself. */
    readonly replicas?: AttachedEnvironmentReplicaProvider<R>;
}

/** Owns a sibling snapshot of one source. Both operations consume the handle. */
export interface AttachedEnvironmentReplicaReservations<R> {
    /** Opens an independent child from the retained state. */
    materialize(
        operation: AttachedEnvironmentMaterialize,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaSource<R>>;
    /** Frees an unused snapshot. Releasing a consumed snapshot is harmless. */
    release(reservation: string): Promise<void>;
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
    /** Optional immutable snapshots. The source must opt in on attach. */
    readonly reservations?: AttachedEnvironmentReplicaReservations<R>;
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
    materialize(
        operation: AttachedEnvironmentMaterialize,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaResult>;
    releaseReservation(reservation?: string): Promise<AttachedEnvironmentDoneResult>;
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
    #reservation: string | undefined;
    #reserving = false;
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
        context.signal.throwIfAborted();
        const reserve: boolean =
            operation.reserve === true &&
            !this.#reserving &&
            this.#reservation === undefined &&
            this.#provider.reservations !== undefined;
        let request: AttachedEnvironmentReplicate = operation;
        if (!reserve && operation.reserve === true) {
            const { reserve: _requested, ...ordinary }: AttachedEnvironmentReplicate = operation;
            request = ordinary;
        }
        if (reserve) {
            this.#reserving = true;
        }
        try {
            const made: AttachedEnvironmentReplicaSource<R> = await this.#provider.replicate(
                request,
                context,
            );
            return await this.#publish(made, context, reserve);
        } finally {
            if (reserve) {
                this.#reserving = false;
            }
        }
    }

    /** Consume before awaiting so two concurrent requests cannot open the same snapshot. */
    public async materialize(
        operation: AttachedEnvironmentMaterialize,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentReplicaResult> {
        context.signal.throwIfAborted();
        const owner: AttachedEnvironmentReplicaReservations<R> | undefined =
            this.#provider.reservations;
        if (owner === undefined || this.#reservation !== operation.reservation) {
            throw new AttachedEnvironmentFailure(
                'not-found',
                'No matching snapshot on this source',
            );
        }
        this.#reservation = undefined;
        let made: AttachedEnvironmentReplicaSource<R>;
        try {
            made = await owner.materialize(operation, context);
        } catch (error: unknown) {
            await owner.release(operation.reservation);
            throw error;
        }
        return this.#publish(made, context, false);
    }

    /** Releases only a ticket owned by this attachment. Omit the id for owner teardown. */
    public async releaseReservation(
        reservation: string | undefined = this.#reservation,
    ): Promise<AttachedEnvironmentDoneResult> {
        if (reservation !== undefined && reservation === this.#reservation) {
            this.#reservation = undefined;
            await this.#provider.reservations?.release(reservation);
        }
        return { kind: 'done' };
    }

    async #publish(
        made: AttachedEnvironmentReplicaSource<R>,
        context: AttachedEnvironmentRequestContext,
        reserve: boolean,
    ): Promise<AttachedEnvironmentReplicaResult> {
        const { reservation }: AttachedEnvironmentReplicaSource<R> = made;
        let attachment: AttachedEnvironmentReplicaAttachment | undefined;
        try {
            context.signal.throwIfAborted();
            if (
                reservation !== undefined &&
                (!reserve ||
                    typeof reservation !== 'string' ||
                    !/^reservation-[0-9a-f]{32}$/u.test(reservation))
            ) {
                throw new AttachedEnvironmentFailure('failed', 'Invalid replica reservation');
            }
            attachment = await this.#attach(made.definition, made.handlers, made.replicas);
            context.signal.throwIfAborted();
        } catch (error: unknown) {
            try {
                await attachment?.detach();
            } finally {
                try {
                    if (reservation !== undefined && reservation !== this.#reservation) {
                        await this.#provider.reservations?.release(reservation);
                    }
                } finally {
                    await this.#provider.discard(made.replica);
                }
            }
            throw error;
        }
        this.#held.set(attachment.environment.id, { attachment, replica: made.replica });
        if (reservation !== undefined) {
            this.#reservation = reservation;
        }
        return {
            kind: 'replica',
            environment: attachment.environment,
            processes: made.processes,
            ...(reservation === undefined ? {} : { reservation }),
        };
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
        const failures: Error[] = results.flat();
        try {
            await this.releaseReservation();
        } catch (error: unknown) {
            failures.push(AttachedEnvironmentReplicas.#asError(error));
        }
        return failures;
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
