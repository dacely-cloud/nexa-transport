// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { Method } from 'nexa-protocol/gateway/Method.js';
import type { TurnEndData } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { afterEach, expect, test, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import type { TurnStream } from '../src/networking/TurnStream.js';
import { hello, result, TestGateway, type Request } from './Support.js';

const conversation: string = 'test::stopped';

/** How a connection to the gateway ends: as an orderly stop ends it, or as a cut line does. */
const Ending = { Stop: 'an orderly stop', Cut: 'a cut line' } as const;
type Ending = (typeof Ending)[keyof typeof Ending];

/** A gateway that stops, refuses new connections with 503 for a while and is then back. */
class StoppingGateway {
    public readonly gateway: TestGateway = new TestGateway({
        ...hello,
        features: { ...hello.features, sessionHistory: true },
    });
    /** When each new connection was asked for since the ending. */
    public readonly tries: number[] = [];
    public takes: boolean = true;
    #socket: WebSocket | undefined;
    #sequence: number = 1;

    public constructor() {
        this.gateway.handler = (socket: WebSocket, request: Request): void => {
            this.#socket = socket;
            if (request.method !== Method.AgentStream) {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
            } else if (this.takes) {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: {
                            streamId: request.params['streamId'],
                            runId: 'active-run',
                            sessionKey: conversation,
                        },
                    }),
                );
            }
        };
    }

    /** Sends exactly what a stopping gateway sends, or nothing at all, and refuses until `backAfterMs`. */
    public end(ending: Ending, backAfterMs: number, turn?: TurnEndData): void {
        const back: number = performance.now() + backAfterMs;
        this.gateway.admits = (): boolean => {
            this.tries.push(performance.now());
            return performance.now() >= back;
        };
        if (ending === Ending.Cut) {
            this.gateway.disconnect();
            return;
        }
        if (turn !== undefined) {
            this.#send('turn.end', turn);
        }
        this.#send('gateway.shutdown', { reason: 'server stopping' });
        this.#socket?.close(1001, 'server stopping');
    }

    #send(event: string, data: unknown): void {
        this.#socket?.send(JSON.stringify({ event, seq: ++this.#sequence, data }));
    }
}

let stopping: StoppingGateway;
let client: NexaClient | undefined;
afterEach(async (): Promise<void> => {
    client?.close();
    await stopping?.gateway.close();
});

async function connect(): Promise<NexaClient> {
    stopping = new StoppingGateway();
    client = await NexaClient.connect({ url: await stopping.gateway.url() });
    return client;
}

function stream(connected: NexaClient): TurnStream {
    return connected.stream({ message: 'Work' }, { resumable: true, turnTimeoutMs: null });
}

test.each([Ending.Stop, Ending.Cut])(
    'after %s the client comes back by itself, with a growing pause before every try',
    async (ending: Ending): Promise<void> => {
        const connected: NexaClient = await connect();
        await connected.call(Method.SessionsSubscribe, { sessionId: conversation });
        const lost: Error[] = [];
        connected.onClose((error: Error): void => void lost.push(error));
        const restored: PromiseWithResolvers<void> = Promise.withResolvers<void>();
        connected.onReconnect(restored.resolve);
        const ended: number = performance.now();
        stopping.end(ending, 2000);
        await restored.promise;

        expect(lost.length).toBeGreaterThan(0);
        expect(lost[0]).toMatchObject({ code: TransportErrorCode.Closed });
        const pauses: readonly number[] = stopping.tries.map(
            (moment: number, index: number): number =>
                moment - (stopping.tries[index - 1] ?? ended),
        );
        expect(Math.min(...pauses)).toBeGreaterThan(200);
        expect(pauses.length).toBeLessThanOrEqual(6);
        expect(performance.now() - ended).toBeLessThan(7000);
    },
    15_000,
);

test.each([Ending.Stop, Ending.Cut])(
    'a message without an answer counts as lost with its connection after %s, not as refused',
    async (ending: Ending): Promise<void> => {
        const connected: NexaClient = await connect();
        stopping.takes = false;
        await connected.call(Method.SessionsSubscribe, { sessionId: conversation });
        const turn: TurnStream = stream(connected);
        const refused: Promise<void> = expect(turn.accepted).rejects.toMatchObject({
            code: TransportErrorCode.Closed,
        });
        const failed: Promise<void> = expect(turn.result).rejects.toMatchObject({
            code: TransportErrorCode.Closed,
        });
        await vi.waitFor((): void => {
            expect(
                stopping.gateway.requests.some(
                    (request: Request): boolean => request.method === Method.AgentStream,
                ),
            ).toBe(true);
        });
        stopping.end(ending, 0);
        await refused;
        await failed;
    },
);

test('a reply kept for the next gateway stays open across an orderly stop and ends with its answer', async (): Promise<void> => {
    const connected: NexaClient = await connect();
    const turn: TurnStream = stream(connected);
    await turn.accepted;
    let settled: boolean = false;
    void turn.result.finally((): void => {
        settled = true;
    });
    const restored: PromiseWithResolvers<void> = Promise.withResolvers<void>();
    connected.onReconnect(restored.resolve);
    stopping.end(Ending.Stop, 0);
    await restored.promise;
    expect(settled).toBe(false);
    stopping.gateway.broadcast('turn.end', {
        streamId: turn.streamId,
        sessionId: conversation,
        ok: true,
        result: { ...result, sessionKey: conversation },
    });
    await expect(turn.result).resolves.toMatchObject({ sessionKey: conversation });
});

test('a reply that the stop interrupts is reported as interrupted, not as finished', async (): Promise<void> => {
    const turn: TurnStream = stream(await connect());
    await turn.accepted;
    const failed: Promise<void> = expect(turn.result).rejects.toMatchObject({
        code: TransportErrorCode.Remote,
        remote: { code: 'aborted' },
    });
    stopping.end(Ending.Stop, 0, {
        streamId: turn.streamId,
        sessionId: conversation,
        ok: false,
        error: { code: 'aborted', message: 'the gateway is shutting down', retryable: false },
    });
    await failed;
});
