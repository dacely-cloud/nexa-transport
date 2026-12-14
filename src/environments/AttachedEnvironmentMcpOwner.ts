// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import {
    attachedEnvironmentMcpName,
    attachedEnvironmentMcpSize,
} from 'nexa-protocol/environments/AttachedEnvironmentMcp.js';
import {
    type AttachedEnvironmentMcpCall,
    AttachedEnvironmentMcpLimit as Limit,
    type AttachedEnvironmentMcpList,
    type AttachedEnvironmentMcpResult,
} from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import type { HelloOk } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { NexaClient } from '../networking/NexaClient.js';
import { AttachedEnvironmentFailure } from './AttachedEnvironmentFailure.js';
import type {
    AttachedEnvironmentHandlers,
    AttachedEnvironmentRequestContext,
} from './AttachedEnvironmentHandlers.js';

/** A tools/list or tools/call for one owner-hosted server. */
export type McpOperation = AttachedEnvironmentMcpList | AttachedEnvironmentMcpCall;

/** One connection's negotiated set of owner-hosted servers. Never retained for replay. */
export class AttachedEnvironmentMcpOwner {
    readonly #abort: AbortController = new AbortController();
    readonly #greeting: HelloOk;
    /** A replica loses its authority as soon as its source does. */
    public readonly signal: AbortSignal;

    private constructor(
        client: NexaClient,
        public readonly servers: readonly string[],
        parent: AttachedEnvironmentMcpOwner | undefined,
    ) {
        this.#greeting = client.hello;
        this.signal =
            parent === undefined
                ? this.#abort.signal
                : AbortSignal.any([this.#abort.signal, parent.signal]);
    }

    /** Snapshot the owner's declarations once so caller mutations cannot add permissions. */
    public static snapshot(servers: unknown): readonly string[] {
        if (!Array.isArray(servers) || servers.length === 0 || servers.length > Limit.Servers) {
            throw new TypeError('Expected a bounded list of MCP servers');
        }
        const snapshot: string[] = [];
        for (let index: number = 0; index < servers.length; index++) {
            const name: unknown = servers[index];
            if (!attachedEnvironmentMcpName(name, Limit.ServerChars) || snapshot.includes(name)) {
                throw new TypeError('Expected distinct bounded MCP server names');
            }
            snapshot.push(name);
        }
        return Object.freeze(snapshot);
    }

    /** Negotiate only servers available from the active source on this same client. */
    public static offer(
        client: NexaClient,
        servers: readonly string[],
        replicaOf: string | undefined,
        parent: AttachedEnvironmentMcpOwner | undefined,
    ): AttachedEnvironmentMcpOwner | undefined {
        if (replicaOf === undefined) {
            return new AttachedEnvironmentMcpOwner(client, servers, undefined);
        }
        if (client.hello.features.attachedReplicas !== true || !parent?.active(client)) {
            return undefined;
        }
        const shared: readonly string[] = servers.filter((name: string): boolean =>
            parent.servers.includes(name),
        );
        return shared.length === 0
            ? undefined
            : new AttachedEnvironmentMcpOwner(client, Object.freeze(shared), parent);
    }

    /** The original greeting and the source's grant must still be live. */
    public active(client: NexaClient): boolean {
        return !this.signal.aborted && client.connected && client.hello === this.#greeting;
    }

    /** Stop all work from the ending connection, including work on descendants. */
    public close(): void {
        this.#abort.abort();
    }

    /** Check server ownership and payload bounds before invoking the owner's handler. */
    public async invoke(
        operation: McpOperation,
        handlers: AttachedEnvironmentHandlers,
        context: AttachedEnvironmentRequestContext,
    ): Promise<AttachedEnvironmentMcpResult> {
        if (handlers.mcp === undefined || !this.servers.includes(operation.server)) {
            throw new AttachedEnvironmentFailure(
                'unsupported',
                'This environment does not offer that MCP server',
            );
        }
        if (
            operation.kind === 'mcp-call' &&
            (!attachedEnvironmentMcpName(operation.name, Limit.ToolChars) ||
                attachedEnvironmentMcpSize(operation.arguments) === null)
        ) {
            throw new AttachedEnvironmentFailure('failed', 'Invalid or oversized MCP tool call');
        }
        const answer: AttachedEnvironmentMcpResult = await handlers.mcp(operation, context);
        if (answer.kind !== 'mcp-result') {
            throw new AttachedEnvironmentFailure('failed', 'Invalid MCP result');
        }
        return { kind: 'mcp-result', result: answer.result };
    }
}
