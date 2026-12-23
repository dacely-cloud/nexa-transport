// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { Method } from 'nexa-protocol/gateway/Method.js';
import type { WireTurnEvent } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { JsonObject } from 'nexa-protocol/json/JsonValue.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type { SequenceGap } from '../src/networking/ClientEvents.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import type { TurnStream } from '../src/networking/TurnStream.js';
import { EventName } from '../src/protocol/Events.js';
import { hello, result, TestGateway, type Request } from './Support.js';

const cancelMethod: string = Method.TasksCancel;
const streamMethod: string = Method.AgentStream;
let gateway: TestGateway;
let client: NexaClient;
let peer: WebSocket | undefined;
let sequence: number;
const reported: Error[] = [];

/** Sends one gateway event in the connection's order. */
function send(event: string, data: JsonObject): void {
    sequence += 1;
    peer?.send(JSON.stringify({ event, seq: sequence, data }));
}

/** Sends one event of a turn, whatever its kind. */
function turnEvent(turn: TurnStream, event: JsonObject): void {
    send('turn.event', { streamId: turn.streamId, event });
}

/** Sends a successful end and lets the client receive everything before it. */
async function end(turn: TurnStream): Promise<void> {
    peer?.send(
        JSON.stringify({
            event: 'turn.end',
            seq: ++sequence,
            data: { streamId: turn.streamId, ok: true, result },
        }),
    );
    await expect(turn.result).resolves.toEqual(result);
}

/** Runs the client asked the gateway to stop. */
function cancelled(): readonly Request[] {
    return gateway.requests.filter((request: Request): boolean => request.method === cancelMethod);
}

/** Reads one event, stays busy until the gateway sent `burst`, then goes on reading. */
async function readSlowly(turn: TurnStream, burst: () => Promise<void>): Promise<WireTurnEvent[]> {
    const read: WireTurnEvent[] = [];
    for await (const event of turn) {
        read.push(event);
        if (read.length === 1) {
            await burst();
        }
    }
    return read;
}

beforeEach(async (): Promise<void> => {
    sequence = 1;
    reported.length = 0;
    gateway = new TestGateway(hello);
    gateway.handler = (socket: WebSocket, request: Request): void => {
        peer = socket;
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result:
                    request.method === streamMethod
                        ? { streamId: request.params['streamId'], runId: 'server-run' }
                        : { ok: true },
            }),
        );
    };
    client = await NexaClient.connect({
        url: await gateway.url(),
        onListenerError: (error: Error): void => {
            reported.push(error);
        },
    });
});

afterEach(async (): Promise<void> => {
    client.close();
    await gateway.close();
});

test.each([
    { name: 'more than 256 unread events', count: 300, size: 10 },
    { name: 'more than 8 MB of unread events', count: 4, size: 3 * 1024 * 1024 },
])(
    'a slow reader with $name loses its live view, and the reply goes on to its end',
    async ({ count, size }): Promise<void> => {
        const turn: TurnStream = client.stream({ message: 'Work' });
        await turn.accepted;
        const reading: Promise<WireTurnEvent[]> = readSlowly(turn, async (): Promise<void> => {
            for (let index: number = 0; index < count; index += 1) {
                turnEvent(turn, { type: 'text', text: 'x'.repeat(size) });
            }
            await client.call(Method.TasksList, {}).catch((): void => undefined);
        });
        turnEvent(turn, { type: 'text', text: 'first' });
        await expect(reading).rejects.toMatchObject({ code: TransportErrorCode.Limit });
        await end(turn);
        expect(cancelled()).toEqual([]);
        expect(client.connected).toBe(true);
    },
);

test('a program that only waits for the result gets it after any number of events', async (): Promise<void> => {
    const turn: TurnStream = client.stream({ message: 'Work' });
    await turn.accepted;
    for (let index: number = 0; index < 1000; index += 1) {
        turnEvent(turn, { type: 'text', text: 'chunk' });
    }
    await end(turn);
    expect(cancelled()).toEqual([]);
});

test('a reader that fell behind can still stop the reply itself', async (): Promise<void> => {
    const byBreak: TurnStream = client.stream({ message: 'Work' }, { maxBufferedEvents: 1 });
    await byBreak.accepted;
    turnEvent(byBreak, { type: 'text', text: 'first' });
    for await (const event of byBreak) {
        expect(event.type).toBe('text');
        turnEvent(byBreak, { type: 'text', text: 'second' });
        turnEvent(byBreak, { type: 'text', text: 'third' });
        await client.call(Method.TasksList, {}).catch((): void => undefined);
        break;
    }
    await vi.waitFor((): void => {
        expect(cancelled()).toHaveLength(1);
    });

    const byCall: TurnStream = client.stream({ message: 'Work' }, { maxBufferedEvents: 1 });
    await byCall.accepted;
    turnEvent(byCall, { type: 'text', text: 'first' });
    turnEvent(byCall, { type: 'text', text: 'second' });
    await expect(byCall[Symbol.asyncIterator]().next()).resolves.toBeDefined();
    await byCall.cancel();
    expect(cancelled()).toHaveLength(2);
});

test('an unknown kind of event is skipped: the rest of the reply and its end arrive', async (): Promise<void> => {
    const heard: string[] = [];
    const gaps: SequenceGap[] = [];
    client.on(EventName.TurnEvent, (data): void => {
        heard.push(data.event.type);
    });
    client.onSequenceGap((gap: SequenceGap): void => {
        gaps.push(gap);
    });
    const turn: TurnStream = client.stream({ message: 'Work' });
    await turn.accepted;
    const reading: Promise<WireTurnEvent[]> = readSlowly(turn, (): Promise<void> =>
        Promise.resolve(),
    );
    turnEvent(turn, { type: 'text', text: 'before' });
    turnEvent(turn, { type: 'kind-of-a-newer-server', payload: 1 });
    turnEvent(turn, { type: 'kind-of-a-newer-server', payload: 2 });
    send('turn.event', { streamId: turn.streamId });
    turnEvent(turn, { type: 'text', text: 'after' });
    await end(turn);
    await expect(reading).resolves.toEqual([
        { type: 'text', text: 'before' },
        { type: 'text', text: 'after' },
    ]);
    expect(heard).toEqual(['text', 'text']);
    expect(cancelled()).toEqual([]);
    expect(client.connected).toBe(true);
    // Its saved copy is as unreadable, so no refresh is asked for; each listener reports it once.
    expect(gaps).toEqual([]);
    expect(reported).toHaveLength(2);
});

test('an end this client cannot read ends the view, asks for one refresh and cancels nothing', async (): Promise<void> => {
    const gaps: SequenceGap[] = [];
    client.onSequenceGap((gap: SequenceGap): void => {
        gaps.push(gap);
    });
    const ended = vi.fn();
    client.on(EventName.TurnEnd, ended);
    client.on(EventName.TurnEnd, ended);
    const turn: TurnStream = client.stream({ message: 'Work' });
    await turn.accepted;
    send('turn.end', { streamId: turn.streamId, ok: true, result: { shape: 'new' } });
    await expect(turn.result).rejects.toMatchObject({ code: TransportErrorCode.Protocol });
    await expect(turn.result).rejects.toThrow('Reload or update');
    expect(ended).not.toHaveBeenCalled();
    expect(gaps).toEqual([{ expected: 2n, received: 3n }]);
    expect(cancelled()).toEqual([]);
    expect(client.connected).toBe(true);
});
