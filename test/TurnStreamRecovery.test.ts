// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { HistoryEnd, SessionHistoryRange } from 'nexa-protocol/gateway/HistoryTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { TurnEndData, WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import type { TurnStream } from '../src/networking/TurnStream.js';
import { hello, result, TestGateway, type Request } from './Support.js';

const conversation: string = 'test::recovered';
const independent: string = 'test::independent';
const inputId: string = '73e64fa7-3fcb-4d10-a755-2453896c6337';
const stopped: WireError = { code: 'aborted', message: 'Stopped.', retryable: false };
const timeLimit: WireError = {
    code: 'timeout',
    message: 'The turn reached its time limit',
    retryable: false,
};
const missingConversation: WireError = {
    code: 'not-found',
    message: 'Conversation unavailable',
    retryable: false,
};
const forbiddenConversation: WireError = {
    code: 'forbidden',
    message: 'Conversation ownership changed',
    retryable: false,
};

/** A reconnecting peer with a bounded transcript view and observable transport traffic. */
class ReconnectPeer {
    public readonly gateway: TestGateway;
    public client: NexaClient | undefined;
    public journal: Buffer = Buffer.alloc(0);
    public pageLimit: number = 1024 * 1024;
    public replies: number = 0;
    public bytesRead: number = 0;
    public holdPage: ((send: () => void) => void) | undefined;
    public receipt: SessionHistoryRange | null = null;
    public receiptFailure: WireError | undefined;
    public subscriptionFailure: WireError | undefined;
    public holdSubscription: boolean = false;
    public beforeAccept: ((streamId: string) => void) | undefined;
    public readonly firstReceiptRequest: PromiseWithResolvers<undefined> =
        Promise.withResolvers<undefined>();
    readonly #methods: string[];
    #socket: WebSocket | undefined;
    #sequence: number = 1;

    public constructor(exactReceipts: boolean = false) {
        this.#methods = hello.features.methods.filter(
            (method: string): boolean => exactReceipts || method !== 'sessions.turnReceipt',
        );
        this.gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                sessionHistory: true,
                methods: this.#methods,
            },
        });
        this.gateway.handler = (socket: WebSocket, request: Request): void => {
            if (this.#socket !== socket) {
                this.#sequence = 1;
            }
            this.#socket = socket;
            if (request.method === 'agent.stream') {
                const streamId: string = String(request.params['streamId']);
                const sessionKey: string = String(request.params['conversationId'] ?? conversation);
                this.beforeAccept?.(streamId);
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: {
                            streamId,
                            runId: 'active-run',
                            sessionKey,
                            inputId,
                        },
                    }),
                );
            } else if (request.method === 'sessions.turnReceipt') {
                expect(request.params['inputId']).toBe(inputId);
                if (request.params['id'] === conversation) {
                    socket.send(
                        JSON.stringify(
                            this.receiptFailure === undefined
                                ? { id: request.id, ok: true, result: this.receipt }
                                : { id: request.id, ok: false, error: this.receiptFailure },
                        ),
                    );
                    this.firstReceiptRequest.resolve(undefined);
                } else {
                    expect(request.params['id']).toBe(independent);
                    socket.send(JSON.stringify({ id: request.id, ok: true, result: null }));
                }
            } else if (request.method === 'sessions.transcript') {
                this.#history(socket, request);
            } else if (
                request.method === 'sessions.subscribe' &&
                request.params['sessionId'] === conversation &&
                this.holdSubscription
            ) {
                return;
            } else if (
                request.method === 'sessions.subscribe' &&
                request.params['sessionId'] === conversation &&
                this.subscriptionFailure !== undefined
            ) {
                socket.send(
                    JSON.stringify({ id: request.id, ok: false, error: this.subscriptionFailure }),
                );
            } else {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
            }
        };
    }

    public async startIndependent(): Promise<TurnStream> {
        const client: NexaClient | undefined = this.client;
        if (client === undefined) {
            throw new Error('The original connection is unavailable');
        }
        const turn: TurnStream = client.stream(
            { message: 'Unrelated work', conversationId: independent },
            { resumable: true, turnTimeoutMs: null },
        );
        await turn.accepted;
        await vi.waitFor((): void => {
            expect(
                this.requests(Method.SessionsSubscribe).some(
                    (request: Request): boolean => request.params['sessionId'] === independent,
                ),
            ).toBe(true);
        });
        return turn;
    }

    public advertiseReceiptIndex(): void {
        this.#methods.push('sessions.turnReceipt');
    }

    public async start(streamId?: string): Promise<TurnStream> {
        const client: NexaClient = await NexaClient.connect({ url: await this.gateway.url() });
        this.client = client;
        const turn: TurnStream = client.stream(
            { message: 'Work', ...(streamId === undefined ? {} : { streamId }) },
            { resumable: true, turnTimeoutMs: null },
        );
        await turn.accepted;
        if (this.beforeAccept === undefined) {
            await vi.waitFor((): void => {
                expect(this.requests(Method.SessionsSubscribe)).toHaveLength(1);
            });
        }
        return turn;
    }

    public async reconnect(): Promise<void> {
        const client: NexaClient | undefined = this.client;
        if (client === undefined || this.#socket === undefined) {
            throw new Error('The initial connection is unavailable');
        }
        const restored: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const unsubscribe: () => void = client.onReconnect((): void => restored.resolve(undefined));
        const lost: () => void = client.onClose((): void => client.resumeReconnect());
        this.#socket.terminate();
        try {
            await restored.promise;
        } finally {
            unsubscribe();
            lost();
        }
    }

    public requests(method: string): readonly Request[] {
        return this.gateway.requests.filter(
            (request: Request): boolean => request.method === method,
        );
    }

    public terminal(terminal: TurnEndData): void {
        this.#socket?.send(
            JSON.stringify({ event: 'turn.end', seq: ++this.#sequence, data: terminal }),
        );
    }

    public checkpoint(sessionId: string = conversation): void {
        this.#socket?.send(
            JSON.stringify({
                event: 'session.history',
                seq: ++this.#sequence,
                data: { sessionId, cursor: '0', endCursor: String(this.journal.byteLength) },
            }),
        );
    }

    public async close(): Promise<void> {
        this.client?.close();
        await this.gateway.close();
    }

    #history(socket: WebSocket, request: Request): void {
        expect(request.params['id']).toBe(conversation);
        const cursor: number = Number(request.params['cursor'] ?? 0);
        const limit: number = Math.min(Number(request.params['pageBytes']), this.pageLimit);
        const boundary: number = Number(request.params['endCursor'] ?? this.journal.byteLength);
        const end: number = Math.min(boundary, cursor + limit);
        const bytes: Buffer = this.journal.subarray(cursor, end);
        const send: () => void = (): void => {
            this.replies += 1;
            this.bytesRead += bytes.byteLength;
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: {
                        format: 1,
                        chunk: bytes.toString('base64'),
                        endCursor: String(boundary),
                        ...(end === boundary ? {} : { nextCursor: String(end) }),
                    },
                }),
            );
        };
        if (cursor !== 0 && this.holdPage !== undefined) {
            this.holdPage(send);
        } else {
            send();
        }
    }
}

let peer: ReconnectPeer;
afterEach(async (): Promise<void> => {
    await peer?.close();
});

/** History records use original byte ranges, including multibyte reply text. */
function saved(terminal: TurnEndData, id: string = `record-${terminal.streamId}`): string {
    const record: HistoryEnd = {
        at: 1,
        id,
        kind: 'end',
        data: terminal,
    };
    return `${JSON.stringify(record)}\n`;
}

/** Places one projected receipt after unrelated records and captures its immutable byte range. */
function indexReceipt(peer: ReconnectPeer, data: TurnEndData, origin: string = inputId): number {
    const prefix: string = 'x'.repeat(1_200_000) + '\n';
    const line: string = saved(data, `end:${origin}`);
    peer.journal = Buffer.from(prefix + line);
    peer.receipt = { cursor: String(prefix.length), endCursor: String(peer.journal.byteLength) };
    return Buffer.byteLength(line);
}

/** The launch receipt identifies the conversation the transport may ask to restore. */
function success(streamId: string, text: string, sessionId: string = conversation): TurnEndData {
    return { streamId, sessionId, ok: true, result: { ...result, text, sessionKey: sessionId } };
}

test('recovers a missed terminal after subscribing, from the exact conversation and stream in two reads', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start();
    const matching: TurnEndData = success(turn.streamId, 'The work finished. 🔧');
    peer.journal = Buffer.from(
        `${'x'.repeat(100_000)}\n` +
            saved(success(turn.streamId, 'Wrong conversation', 'test::other')) +
            saved(success('different-stream', 'Wrong stream')) +
            saved(matching),
    );

    await peer.reconnect();
    await expect(turn.result).resolves.toEqual(matching.result);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(2);
    expect(peer.bytesRead).toBe(32 * 1024 + 1);
    const methods: readonly string[] = peer.gateway.requests.map(
        (request: Request): string => request.method,
    );
    expect(methods.lastIndexOf(Method.SessionsSubscribe)).toBeLessThan(
        methods.indexOf(Method.SessionsTranscript),
    );
});

test.each([stopped, timeLimit])(
    'recovers the %o terminal error without sending a cancellation',
    async (error: WireError): Promise<void> => {
        peer = new ReconnectPeer();
        const turn: TurnStream = await peer.start();
        peer.journal = Buffer.from(
            saved({ streamId: turn.streamId, sessionId: conversation, ok: false, error }),
        );

        await peer.reconnect();
        await expect(turn.result).rejects.toMatchObject({
            code: TransportErrorCode.Remote,
            remote: error,
        });
        expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
        expect(peer.requests(Method.AgentStream)).toHaveLength(1);
    },
);

test('a live terminal wins the race with the saved range and is settled once', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start();
    peer.journal = Buffer.from(
        `${'x'.repeat(64_000)}\n` + saved(success(turn.streamId, 'Saved answer')),
    );
    const held: PromiseWithResolvers<() => void> = Promise.withResolvers<() => void>();
    peer.holdPage = held.resolve;

    await peer.reconnect();
    const reply: () => void = await held.promise;
    const live: TurnEndData = success(turn.streamId, 'Live answer');
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
    reply();
    await expect(turn.result).resolves.toEqual(live.result);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
});

test('an active or parked turn stays live and recovery does not read an unbounded journal', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start();
    peer.journal = Buffer.from(
        `${'x'.repeat(2 * 1024 * 1024)}\n` + saved(success('another', 'Unrelated answer')),
    );

    await peer.reconnect();
    await vi.waitFor((): void => {
        expect(peer.bytesRead).toBe(1024 * 1024 + 1);
    });
    expect(peer.requests(Method.SessionsTranscript).length).toBeLessThanOrEqual(9);
    expect(peer.requests(Method.SessionsUnsubscribe)).toHaveLength(0);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
    const live: TurnEndData = success(turn.streamId, 'Still live');
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
});

test('a valid terminal spanning clamped ranges and a multibyte boundary is preserved verbatim', async (): Promise<void> => {
    peer = new ReconnectPeer();
    peer.pageLimit = 17 * 1024;
    const turn: TurnStream = await peer.start();
    const matching: TurnEndData = success(turn.streamId, '🔧'.repeat(14_000));
    peer.journal = Buffer.from(saved(matching));

    await peer.reconnect();
    await expect(turn.result).resolves.toEqual(matching.result);
    expect(peer.replies).toBeGreaterThan(3);
    expect(peer.bytesRead).toBe(peer.journal.byteLength + 1);
});

test('a caller-chosen stream id cannot match an earlier unindexed completion', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start('reused-by-caller');
    peer.journal = Buffer.from(saved(success(turn.streamId, 'Earlier run')));

    await peer.reconnect();
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(0);
    const live: TurnEndData = success(turn.streamId, 'Current run');
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
});

test('an old gateway opening keeps its compatible receipt when the replacement advertises the index', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start();
    const matching: TurnEndData = success(turn.streamId, 'Saved by the old gateway');
    peer.journal = Buffer.from(saved(matching));
    peer.advertiseReceiptIndex();

    await peer.reconnect();
    await expect(turn.result).resolves.toEqual(matching.result);
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(0);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(2);
});

test('a caller id accepted by an old gateway does not replay an unrelated terminal after the upgrade', async (): Promise<void> => {
    peer = new ReconnectPeer();
    const turn: TurnStream = await peer.start('reused-through-upgrade');
    peer.journal = Buffer.from(saved(success(turn.streamId, 'Another input’s answer')));
    peer.advertiseReceiptIndex();

    await peer.reconnect();
    const live: TurnEndData = success(turn.streamId, 'Current answer');
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(0);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(0);
});

test('uses the accepted input identity for a reused stream and reads only the indexed terminal record', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start('reused-by-caller');
    const matching: TurnEndData = {
        streamId: turn.streamId,
        ok: true,
        result: { ...result, text: 'Exact', sessionKey: conversation },
    };
    const bytes: number = indexReceipt(peer, matching);

    await peer.reconnect();
    await expect(turn.result).resolves.toEqual(matching.result);
    expect(
        peer.requests(Method.SessionsTurnReceipt).map((request: Request) => request.params),
    ).toEqual([{ id: conversation, streamId: turn.streamId, inputId }]);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(1);
    expect(peer.bytesRead).toBe(bytes);
});

test('recovers an exact receipt committed after the first probe when a matching checkpoint arrives', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start();
    await peer.reconnect();
    await peer.firstReceiptRequest.promise;
    const bytes: number = indexReceipt(peer, {
        streamId: turn.streamId,
        ok: false,
        error: stopped,
    });
    peer.checkpoint();
    await expect(turn.result).rejects.toMatchObject({ remote: stopped });
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(2);
    expect(peer.bytesRead).toBe(bytes);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
});

test('an indexed record from another input cannot complete a reused stream', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start('reused-by-caller');
    indexReceipt(peer, success(turn.streamId, 'Earlier run'), 'old-input');
    await peer.reconnect();
    await vi.waitFor((): void => {
        expect(peer.replies).toBe(1);
    });
    const wrongLive: TurnEndData = {
        ...success(turn.streamId, 'Another connection’s run'),
        historyId: 'end:another-input',
    };
    const live: TurnEndData = {
        ...success(turn.streamId, 'Current run'),
        historyId: `end:${inputId}`,
    };
    peer.terminal(wrongLive);
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
});

test('later durable checkpoints wake an idle observer after eager repair, and coalesce a burst', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start();
    await peer.reconnect();
    await peer.firstReceiptRequest.promise;
    await delay(5100);
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(3);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(0);
    const matching: TurnEndData = success(turn.streamId, 'The journal finally committed');
    indexReceipt(peer, matching);
    for (let index: number = 0; index < 10; index += 1) {
        peer.checkpoint();
    }
    await expect(turn.result).resolves.toEqual(matching.result);
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(4);
    expect(peer.requests(Method.SessionsTranscript)).toHaveLength(1);
}, 9000);

test.each([true, false])(
    'settles only the accepted input when two terminal frames arrive before acknowledgement, matched first=%s',
    async (matchedFirst: boolean): Promise<void> => {
        peer = new ReconnectPeer(true);
        peer.beforeAccept = (streamId: string): void => {
            const matching: TurnEndData = {
                ...success(streamId, 'Accepted answer'),
                historyId: `end:${inputId}`,
            };
            const unrelated: TurnEndData = {
                ...success(streamId, 'Another connection’s answer'),
                historyId: 'end:another-input',
            };
            indexReceipt(peer, matching);
            peer.terminal(matchedFirst ? matching : unrelated);
            peer.terminal(matchedFirst ? unrelated : matching);
        };

        const turn: TurnStream = await peer.start('reused-before-accept');
        await expect(turn.result).resolves.toEqual(
            success(turn.streamId, 'Accepted answer').result,
        );
        expect(
            peer.gateway.requests.filter(
                (request: Request): boolean => request.method === 'connect',
            ),
        ).toHaveLength(1);
        expect(peer.requests(Method.AgentStream)).toHaveLength(1);
        expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
        expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(matchedFirst ? 0 : 1);
    },
);

test('settles locally if the conversation is gone when the interrupted first subscription reconnects', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    peer.holdSubscription = true;
    const turn: TurnStream = await peer.start();
    peer.holdSubscription = false;
    peer.subscriptionFailure = missingConversation;

    await peer.reconnect();
    await expect(turn.result).rejects.toMatchObject({
        code: TransportErrorCode.Remote,
        remote: missingConversation,
    });
    expect(peer.requests(Method.SessionsTurnReceipt)).toHaveLength(0);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
    expect(peer.client?.connected).toBe(true);
});

test.each([missingConversation, forbiddenConversation])(
    'isolates a definitive subscription-restore refusal %o to its own conversation',
    async (failure: WireError): Promise<void> => {
        peer = new ReconnectPeer(true);
        const turn: TurnStream = await peer.start();
        const other: TurnStream = await peer.startIndependent();
        peer.subscriptionFailure = failure;

        await peer.reconnect();
        await expect(turn.result).rejects.toMatchObject({
            code: TransportErrorCode.Remote,
            remote: { ...failure, message: 'Conversation unavailable' },
        });
        const live: TurnEndData = success(
            other.streamId,
            'Other observer stayed connected',
            independent,
        );
        peer.terminal(live);
        await expect(other.result).resolves.toEqual(live.result);
        expect(
            peer
                .requests(Method.SessionsSubscribe)
                .filter(
                    (request: Request): boolean => request.params['sessionId'] === conversation,
                ),
        ).toHaveLength(2);
        expect(
            peer
                .requests(Method.SessionsTurnReceipt)
                .every((request: Request): boolean => request.params['id'] === independent),
        ).toBe(true);
        expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
        expect(peer.requests(Method.AgentStream)).toHaveLength(2);
    },
);

test('a definitive receipt refusal settles only the revoked observer after an earlier pending result', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start();
    const other: TurnStream = await peer.startIndependent();
    await peer.reconnect();
    await peer.firstReceiptRequest.promise;
    peer.receiptFailure = forbiddenConversation;
    peer.checkpoint();

    await expect(turn.result).rejects.toMatchObject({
        code: TransportErrorCode.Remote,
        remote: { ...forbiddenConversation, message: 'Conversation unavailable' },
    });
    const live: TurnEndData = success(
        other.streamId,
        'Other observer stayed connected',
        independent,
    );
    peer.terminal(live);
    await expect(other.result).resolves.toEqual(live.result);
    expect(
        peer
            .requests(Method.SessionsUnsubscribe)
            .every((request: Request): boolean => request.params['sessionId'] === independent),
    ).toBe(true);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
    expect(peer.requests(Method.AgentStream)).toHaveLength(2);
});

test('a retryable receipt refusal leaves the live observer listening for its result', async (): Promise<void> => {
    peer = new ReconnectPeer(true);
    const turn: TurnStream = await peer.start();
    peer.receiptFailure = { ...forbiddenConversation, retryable: true };

    await peer.reconnect();
    await peer.firstReceiptRequest.promise;
    const live: TurnEndData = success(turn.streamId, 'The temporary refusal cleared');
    peer.terminal(live);
    await expect(turn.result).resolves.toEqual(live.result);
    expect(peer.requests(Method.SessionsSubscribe)).toHaveLength(2);
    expect(peer.requests(Method.TasksCancel)).toHaveLength(0);
    expect(peer.requests(Method.AgentStream)).toHaveLength(1);
});
