import { afterEach, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { EventName, isEventData } from '../src/protocol/Events.js';
import type { SessionHistoryRecord } from 'nexa-protocol/gateway/HistoryTypes.js';
import { hello, TestGateway, type Request } from './Support.js';

let gateway: TestGateway | undefined;
let client: NexaClient | undefined;
afterEach(async (): Promise<void> => {
    client?.close();
    await gateway?.close();
});

/** Splits journals at arbitrary byte boundaries, as a large file page can. */
async function connect(
    text: string,
    pageBytes: number | ((offset: number) => number),
    maxPendingRequests: number = 64,
): Promise<NexaClient> {
    gateway = new TestGateway({
        ...hello,
        features: {
            ...hello.features,
            sessionHistory: true,
        },
    });
    const bytes: Buffer = Buffer.from(text, 'utf8');
    gateway.handler = (socket: WebSocket, request: Request): void => {
        const offset: number = Number(request.params['cursor'] ?? '0');
        const length: number = typeof pageBytes === 'number' ? pageBytes : pageBytes(offset);
        const end: number = Math.min(bytes.length, offset + length);
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: {
                    format: 1,
                    chunk: bytes.subarray(offset, end).toString('base64'),
                    endCursor: bytes.length.toString(),
                    ...(end < bytes.length ? { nextCursor: end.toString() } : {}),
                },
            }),
        );
    };
    client = await NexaClient.connect({ url: await gateway.url(), maxPendingRequests });
    return client;
}

it('decodes split UTF-8 characters and split records without losing rich native fields', async (): Promise<void> => {
    const record: SessionHistoryRecord = {
        id: 'event',
        at: 1000,
        kind: 'event',
        data: {
            streamId: 'stream',
            event: {
                type: 'native',
                source: 'worker',
                data: { workerId: 'worker', event: { type: 'text', text: '🙂 Café' } },
            },
        },
    };
    const connected: NexaClient = await connect(`${JSON.stringify(record)}\n`, 7);
    expect(connected.supportsSessionHistory).toBe(true);
    expect(await connected.readHistory('saved')).toEqual([record]);
    expect(
        gateway?.requests
            .slice(2)
            .every((request: Request): boolean => typeof request.params['endCursor'] === 'string'),
    ).toBe(true);
});

it('accepts summary-only approval notices and keeps their resolutions in paged history', async (): Promise<void> => {
    const notice = {
        approvalId: 'approval',
        sessionId: 'saved',
        principalId: 'owner',
        tool: 'edit_file',
        summary: 'Review the project edits',
        risk: 'write',
        requestedAt: 1000,
        expiresAt: 2000,
    } as const;
    expect(isEventData(EventName.ApprovalRequested, notice)).toBe(true);
    const records: readonly SessionHistoryRecord[] = [
        { id: 'request', at: 1000, kind: 'approval-requested', runId: 'run', data: notice },
        {
            id: 'resolution',
            at: 1100,
            kind: 'approval-resolved',
            data: {
                approvalId: notice.approvalId,
                approved: false,
                outcome: 'answered',
                by: 'operator',
            },
        },
    ];
    const connected: NexaClient = await connect(
        records
            .map((record: SessionHistoryRecord): string => JSON.stringify(record) + '\n')
            .join(''),
        51,
    );
    expect(await connected.readHistory('saved')).toEqual(records);
});

it.each([1, 4, 64])(
    'pipelines ordered reads despite reordered replies, within a pending limit of %i',
    async (limit: number): Promise<void> => {
        const records: SessionHistoryRecord[] = Array.from(
            { length: 12 },
            (_, index: number): SessionHistoryRecord => ({
                id: `event:${index}`,
                at: index,
                kind: 'event',
                data: { streamId: 'stream', event: { type: 'text', text: `🙂 Café ${index}` } },
            }),
        );
        const connected: NexaClient = await connect(
            records.map((record): string => JSON.stringify(record) + '\n').join(''),
            37,
            limit,
        );
        if (gateway === undefined) {
            throw new Error('Missing gateway');
        }
        const reply: typeof gateway.handler = gateway.handler;
        let active: number = 0;
        let peak: number = 0;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            peak = Math.max(peak, ++active);
            setTimeout(
                (): void => {
                    active -= 1;
                    reply(socket, request);
                },
                Number(request.params['cursor'] ?? '0') % 2 ? 1 : 10,
            );
        };
        expect(await connected.readHistory('saved')).toEqual(records);
        expect(peak).toBeLessThanOrEqual(Math.max(1, Math.min(16, Math.floor(limit / 2))));
        if (limit > 1) {
            expect(peak).toBeGreaterThan(1);
        }
        expect(
            gateway.requests
                .slice(2)
                .every((request): boolean => typeof request.params['endCursor'] === 'string'),
        ).toBe(true);
    },
);

it('adapts to changing page sizes without losing split UTF-8 or JSON', async (): Promise<void> => {
    const record: SessionHistoryRecord = {
        id: 'variable',
        at: 1000,
        kind: 'event',
        data: { streamId: 'stream', event: { type: 'text', text: '🙂 Café'.repeat(100) } },
    };
    const connected: NexaClient = await connect(
        JSON.stringify(record) + '\n',
        (offset: number): number => (offset < 128 ? 31 : 7),
    );
    expect(await connected.readHistory('saved')).toEqual([record]);
});

it.each(['boundary', 'cursor', 'short', 'missing-newline'])(
    'rejects a malformed prefetched %s page without leaving pending reads',
    async (failure: string): Promise<void> => {
        const record: SessionHistoryRecord = {
            id: 'broken',
            at: 1000,
            kind: 'event',
            data: { streamId: 'stream', event: { type: 'text', text: 'Café 🙂'.repeat(100) } },
        };
        const text: string = JSON.stringify(record) + '\n';
        const connected: NexaClient = await connect(text, 31);
        if (gateway === undefined) {
            throw new Error('Missing gateway');
        }
        const reply: typeof gateway.handler = gateway.handler;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            const bytes: Buffer = Buffer.from(text);
            const offset: number = Number(request.params['cursor']);
            const end: number = Math.min(bytes.length, offset + 31);
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: {
                        format: 1,
                        chunk: bytes
                            .subarray(
                                offset,
                                failure === 'short' && offset > 0
                                    ? end - 1
                                    : failure === 'missing-newline' && end === bytes.length
                                      ? end - 1
                                      : end,
                            )
                            .toString('base64'),
                        endCursor: String(
                            failure === 'boundary' && offset > 0 ? bytes.length + 1 : bytes.length,
                        ),
                        ...(end < bytes.length
                            ? {
                                  nextCursor: String(
                                      failure === 'cursor' && offset > 0 ? offset : end,
                                  ),
                              }
                            : {}),
                    },
                }),
            );
        };
        await expect(connected.readHistory('saved')).rejects.toThrow();
        // All prefetched failures are observed and cancellations release local RPC capacity.
        gateway.handler = reply;
        expect(
            await connected.readHistorySnapshot('saved', String(Buffer.byteLength(text))),
        ).toEqual({
            records: [],
            endCursor: String(Buffer.byteLength(text)),
            unreadable: [],
            unreadableCount: 0,
        });
    },
);

it('rejects an incomplete saved line, because the byte stream itself is cut short', async (): Promise<void> => {
    const connected: NexaClient = await connect(
        '{"id":"event","at":1000,"kind":"event","data":{}}',
        1000,
    );
    await expect(connected.readHistory('saved')).rejects.toThrow('Incomplete saved history record');
});

it.each([
    ['invalid', '{"id":"event","at":1000,"kind":"event","data":{}}\n'],
    [
        'duplicate',
        '{"id":"event","at":1000,"kind":"event","data":{"streamId":"stream","event":{"type":"text","text":"answer"}}}\n'.repeat(
            2,
        ),
    ],
])(
    'withholds a %s saved line and reports it instead of failing the conversation',
    async (reason: string, text: string): Promise<void> => {
        const connected: NexaClient = await connect(text, 1000);
        const snapshot = await connected.readHistorySnapshot('saved');
        expect(snapshot.unreadableCount).toBe(1);
        expect(snapshot.unreadable).toEqual([
            {
                line: reason === 'duplicate' ? 2 : 1,
                reason,
                id: 'event',
                ...(reason === 'duplicate' ? { after: 'event' } : {}),
            },
        ]);
        expect(snapshot.records.map((record: SessionHistoryRecord): string => record.id)).toEqual(
            reason === 'duplicate' ? ['event'] : [],
        );
    },
);

it('returns a complete cursor and reads only records after a prior snapshot', async (): Promise<void> => {
    const first: SessionHistoryRecord = {
        id: 'first',
        at: 1000,
        kind: 'event',
        data: { streamId: 'stream', event: { type: 'text', text: '🙂 First' } },
    };
    const second: SessionHistoryRecord = {
        id: 'second',
        at: 1001,
        kind: 'event',
        data: { streamId: 'stream', event: { type: 'text', text: 'Second' } },
    };
    const prefix: string = `${JSON.stringify(first)}\n`;
    const text: string = prefix + `${JSON.stringify(second)}\n`;
    const connected: NexaClient = await connect(text, 7);
    const snapshot = await connected.readHistorySnapshot(
        'saved',
        Buffer.byteLength(prefix).toString(),
    );
    expect(snapshot).toEqual({
        records: [second],
        endCursor: Buffer.byteLength(text).toString(),
        unreadable: [],
        unreadableCount: 0,
    });
    expect(await connected.readHistorySnapshot('saved', snapshot.endCursor)).toEqual({
        records: [],
        endCursor: snapshot.endCursor,
        unreadable: [],
        unreadableCount: 0,
    });
    expect(gateway?.requests[1]?.params['cursor']).toBe(Buffer.byteLength(prefix).toString());
});

it('cancels queued history pages and can reopen the same conversation on the same connection', async (): Promise<void> => {
    const record: SessionHistoryRecord = {
        id: 'cancelled',
        at: 1000,
        kind: 'event',
        data: { streamId: 'stream', event: { type: 'text', text: 'Café'.repeat(100) } },
    };
    const connected: NexaClient = await connect(JSON.stringify(record) + '\n', 31, 4);
    if (gateway === undefined) {
        throw new Error('Missing gateway');
    }
    const reply: typeof gateway.handler = gateway.handler;
    const prefetched: PromiseWithResolvers<boolean> = Promise.withResolvers<boolean>();
    gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.params['cursor'] === '0') {
            reply(socket, request);
        } else {
            prefetched.resolve(true);
        }
    };
    const controller: AbortController = new AbortController();
    const read: Promise<import('../src/networking/ClientEvents.js').SavedHistorySnapshot> =
        connected.readHistorySnapshot('saved', undefined, undefined, controller.signal);
    const rejected: Promise<void> = expect(read).rejects.toThrow('Request aborted');
    await prefetched.promise;
    controller.abort(new Error('Changed chat'));
    await rejected;
    gateway.handler = reply;
    expect(await connected.readHistory('saved')).toEqual([record]);
});

const savedWatcher = {
    id: 'ccf20382-420f-4cc0-adb8-2bc780b0f4c0',
    taskId: '7215a9a6-8d61-47c8-bf36-68d3cd1a0aaa',
    builder: 'saved-builder',
} as const;

it('skips the identity read on earlier gateways', async (): Promise<void> => {
    gateway = new TestGateway({
        ...hello,
        features: { ...hello.features, methods: ['sessions.transcript'] },
    });
    client = await NexaClient.connect({ url: await gateway.url() });
    expect(await client.readWatcherParticipants('owned', [savedWatcher])).toEqual([]);
    expect(gateway.requests.map((request: Request): string => request.method)).toEqual(['connect']);
});

it('pins both snapshot boundaries while batching remaining owned watcher ticks', async (): Promise<void> => {
    gateway = new TestGateway();
    const expired = { ...savedWatcher, id: '3dde696f-ff8e-4dc4-a8e6-b563984fda2f' };
    const row = {
        ...savedWatcher,
        watcherModel: 'Athena',
        watcherProvider: 'nerva',
        watcherModelId: 'athena',
    };
    gateway.handler = (socket: WebSocket, request: Request): void => {
        const first: boolean = request.params['cursor'] === undefined;
        expect(request.params['ticks']).toEqual(first ? [savedWatcher, expired] : [savedWatcher]);
        if (!first) {
            expect(request.params).toMatchObject({
                cursor: '2097152',
                endCursor: '3000000',
                sourceEndCursor: '5200000',
            });
        }
        const result = {
            endCursor: '3000000',
            sourceEndCursor: '5200000',
            participants: first ? [] : [row],
            checkedIds: first ? [expired.id] : [savedWatcher.id],
            ...(first ? { nextCursor: '2097152' } : {}),
        };
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
    client = await NexaClient.connect({ url: await gateway.url() });
    expect(await client.readWatcherParticipants('owned', [savedWatcher, expired])).toEqual([row]);
    expect(gateway.requests).toHaveLength(3);
    await expect(
        client.readWatcherParticipants('owned', [savedWatcher, savedWatcher]),
    ).rejects.toThrow('Duplicate watcher');
    await expect(
        client.readWatcherParticipants(
            'owned',
            Array.from({ length: 65 }, () => savedWatcher),
        ),
    ).rejects.toThrow('Too many');
});

it.each(['builder', 'duplicates', 'continuation', 'unchecked'])(
    'rejects unexpected watcher %s at the response boundary',
    async (invalid: string): Promise<void> => {
        gateway = new TestGateway();
        gateway.handler = (socket: WebSocket, request: Request): void => {
            const row = {
                ...savedWatcher,
                builder: invalid === 'builder' ? 'another-builder' : savedWatcher.builder,
            };
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: {
                        participants: invalid === 'duplicates' ? [row, row] : [row],
                        checkedIds: invalid === 'unchecked' ? [] : [row.id],
                        endCursor: '200',
                        sourceEndCursor: '300',
                        ...(invalid === 'continuation' ? { nextCursor: '0' } : {}),
                    },
                }),
            );
        };
        client = await NexaClient.connect({ url: await gateway.url() });
        await expect(client.readWatcherParticipants('owned', [savedWatcher])).rejects.toThrow(
            /watcher/i,
        );
    },
);
