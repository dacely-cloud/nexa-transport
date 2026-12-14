// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { GatewayLimits } from 'nexa-protocol/gateway/GatewayLimits.js';
import type { AttachedEnvironmentRespondResult } from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import { JsonFrameMemory } from 'nexa-protocol/media/JsonFrameMemory.js';
import { EnvironmentResponseBudget } from '../src/networking/EnvironmentResponseBudget.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { hello, TestGateway, type Request } from './Support.js';

const limits: GatewayLimits = {
    maxConnections: 20,
    maxRequests: 20,
    maxRequestsPerConnection: 10,
    maxRequestsPerPrincipal: 10,
    maxRequestBytes: 512 * 1024,
    maxRequestBytesPerPrincipal: 128 * 1024,
    maxStreams: 10,
    maxStreamsPerConnection: 5,
    maxStreamsPerPrincipal: 5,
    maxSubscriptionsPerConnection: 10,
    maxOutboundBytes: 128 * 1024,
    handshakeTimeoutMs: 10000,
};

/** An unrelated request gives a deterministic send barrier without wall clock assumptions. */
async function barrier(client: NexaClient): Promise<void> {
    await client.call(Method.Health, {});
}

function reply(
    client: NexaClient,
    requestId: string,
    size: number,
    signal?: AbortSignal,
): Promise<AttachedEnvironmentRespondResult> {
    return client.call(
        Method.EnvironmentsRespond,
        {
            requestId,
            result: { kind: 'read', data: 'A'.repeat(size) },
        },
        signal === undefined ? {} : { signal },
    );
}

it.each([true, false])(
    'paces attached answers across the client until acknowledgement, principal limit %s',
    async (principal: boolean): Promise<void> => {
        const { maxRequestBytesPerPrincipal, ...older } = limits;
        const gateway: TestGateway = new TestGateway({
            ...hello,
            policy: {
                ...hello.policy,
                limits: principal
                    ? limits
                    : {
                          ...older,
                          maxRequestBytes: maxRequestBytesPerPrincipal ?? limits.maxRequestBytes,
                      },
            },
        });
        const arrivals: string[] = [];
        const releases: Array<() => void> = [];
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'health') {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: {
                            ok: true,
                            connections: 1,
                            protocol: 1,
                            uptimeMs: 1,
                            version: 'test',
                        },
                    }),
                );
                return;
            }
            arrivals.push(String(request.params['requestId']));
            releases.push((): void =>
                socket.send(
                    JSON.stringify({ id: request.id, ok: true, result: { accepted: true } }),
                ),
            );
        };
        const client: NexaClient = await NexaClient.connect({
            url: await gateway.url(),
            reconnect: false,
        });
        const abort: AbortController = new AbortController();
        const first: Promise<AttachedEnvironmentRespondResult> = reply(client, 'a', 6000);
        const second: Promise<AttachedEnvironmentRespondResult> = reply(client, 'b', 6000);
        const waiting: Promise<AttachedEnvironmentRespondResult> = reply(
            client,
            'c',
            14000,
            abort.signal,
        );
        const last: Promise<AttachedEnvironmentRespondResult> = reply(client, 'd', 14000);
        const done: Promise<PromiseSettledResult<AttachedEnvironmentRespondResult>[]> =
            Promise.allSettled([first, second, waiting, last]);
        try {
            await barrier(client);
            expect(arrivals).toEqual(['a', 'b']);
            abort.abort();
            releases[0]?.();
            await first;
            await barrier(client);
            expect(arrivals).toEqual(['a', 'b']);
            releases[1]?.();
            await second;
            await barrier(client);
            expect(arrivals).toEqual(['a', 'b', 'd']);
            releases[2]?.();
            expect(
                (await done).map(
                    (entry: PromiseSettledResult<AttachedEnvironmentRespondResult>): string =>
                        entry.status,
                ),
            ).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled']);
        } finally {
            client.close();
            await gateway.close();
            await done;
        }
    },
);

it('bounds queued bytes and discards pending replies on disconnect', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway({
        ...hello,
        policy: { ...hello.policy, limits, maxBufferedBytes: 20000 },
    });
    const arrivals: string[] = [];
    gateway.handler = (_socket: WebSocket, request: Request): void => {
        arrivals.push(String(request.params['requestId']));
    };
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    try {
        const done: Promise<PromiseSettledResult<AttachedEnvironmentRespondResult>[]> =
            Promise.allSettled([reply(client, 'first', 14000), reply(client, 'waiting', 14000)]);
        await expect(reply(client, 'over-capacity', 14000)).rejects.toMatchObject({
            code: 'limit',
        });
        await expect(reply(client, 'oversized', 24000)).rejects.toMatchObject({ code: 'limit' });
        await expect.poll((): number => arrivals.length).toBe(1);
        client.close();
        expect(
            (await done).every(
                (entry: PromiseSettledResult<AttachedEnvironmentRespondResult>): boolean =>
                    entry.status === 'rejected',
            ),
        ).toBe(true);
        expect(arrivals).toEqual(['first']);
    } finally {
        client.close();
        await gateway.close();
    }
});

it.each(['A'.repeat(65536), 'é,[{'.repeat(16384)])(
    'admits a large single answer at the exact protocol ceiling and refuses one byte less %#',
    (data: string): void => {
        const payload: string = JSON.stringify({
            params: { result: { kind: 'exec', stdout: data } },
        });
        const encoded: Uint8Array = new TextEncoder().encode(payload);
        const charge: number = JsonFrameMemory.measure(encoded, 1024 * 1024) + 512;
        const sent: string[] = [];
        const queue: EnvironmentResponseBudget = new EnvironmentResponseBudget(
            (id: string): void => {
                sent.push(id);
            },
        );
        queue.submit(
            'ok',
            payload,
            encoded,
            { ...limits, maxRequestBytes: charge, maxRequestBytesPerPrincipal: charge },
            encoded.length,
        );
        queue.settle('ok');
        expect((): void =>
            queue.submit(
                'too-large',
                payload,
                encoded,
                { ...limits, maxRequestBytes: charge - 1, maxRequestBytesPerPrincipal: charge - 1 },
                encoded.length,
            ),
        ).toThrow('exceeds gateway input memory');
        expect(sent).toEqual(['ok']);
    },
);

it('limits concurrent large answers and drains queued work even if the head times out', async (): Promise<void> => {
    const sent: string[] = [];
    const queue: EnvironmentResponseBudget = new EnvironmentResponseBudget((id: string): void => {
        sent.push(id);
    });
    const submit = (id: string, size: number): void => {
        const payload: string = JSON.stringify({
            params: { result: { kind: 'read', data: 'A'.repeat(size) } },
        });
        queue.submit(
            id,
            payload,
            new TextEncoder().encode(payload),
            { ...limits, maxRequestBytesPerPrincipal: limits.maxRequestBytes },
            limits.maxRequestBytes,
        );
    };
    submit('first', 40000);
    submit('waiting', 50000);
    submit('small', 4000);
    expect(sent).toEqual(['first']);
    queue.settle('waiting');
    await Promise.resolve();
    expect(sent).toEqual(['first', 'small']);
    queue.settle('small');
    queue.settle('first');
    submit('last', 50000);
    expect(sent).toEqual(['first', 'small', 'last']);
    queue.settle('last');
});
