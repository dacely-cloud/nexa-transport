// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it, vi, type MockInstance } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { DataUploadFailure } from '../src/networking/DataUploadFailure.js';
import type { DataUploadOptions } from '../src/interface/DataUploadOptions.js';
import { TransportError } from '../src/networking/TransportError.js';
import type {
    ConversationDataUpload,
    ConversationDataFile,
} from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { ServerResponse } from 'node:http';
import { TestGateway, type HttpRequest, type Request } from './Support.js';
import { uploadContext, failedUpload, uploadTransfer } from './support/UploadWireFixture.js';

/** A current bounded metadata result never includes source bytes or permission overrides. */
function admission(
    size: number,
    offset: number,
    state: ConversationDataUpload['state'],
): ConversationDataUpload {
    return {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        filename: 'source.bin',
        byteLength: String(size),
        context: uploadContext,
        offset: String(offset),
        state,
    };
}
/** A strict current completion has its original target and exact acknowledged total. */
function completed(size: number): ConversationDataFile {
    return {
        ...admission(size, size, 'complete'),
        state: 'complete',
        path: '/workspace/source.bin',
        sha256: null,
    };
}

/** The gateway commits before the HTTP client sees a complete JSON body. */
function cutReply(response: ServerResponse): void {
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
    response.write('{"id":', (): void => {
        setTimeout((): void => {
            response.socket?.destroy();
        }, 20);
    });
}

it.each(['replay', 'renew', 'cancel', 'mismatch', 'lost body', 'partial JSON'])(
    'handles a dropped final HTTP response followed by %s for the same original',
    async (outcome: string): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        const client: NexaClient = await NexaClient.connect({
            url: await gateway.url(),
            reconnect: false,
        });
        const source: Blob = new Blob(['abcdefgh']);
        const file: ConversationDataFile = completed(source.size);
        const options: DataUploadOptions = { context: uploadContext, requestId: 'lost-part' };
        const accepted: boolean = outcome === 'lost body' || outcome === 'partial JSON';
        let saved: boolean = false;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            let result: ConversationDataUpload | ConversationDataFile;
            if (request.method === 'data.upload.finish') {
                result = file;
            } else if (!saved) {
                result = { ...admission(8, 0, 'receiving'), transfer: uploadTransfer(4, 1) };
            } else if (outcome === 'cancel') {
                result = admission(8, 4, 'canceled');
            } else if (outcome === 'mismatch') {
                result = {
                    ...admission(8, 8, 'complete'),
                    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                };
            } else {
                result = admission(8, 8, 'complete');
            }
            socket.send(JSON.stringify({ id: request.id, ok: true, result }));
        };
        gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
            if (request.body.toString() === 'abcd') {
                response.end(JSON.stringify({ id: file.id, offset: '4' }));
            } else if (!saved) {
                saved = true;
                if (outcome === 'lost body') {
                    cutReply(response);
                } else if (outcome === 'partial JSON') {
                    response.writeHead(200).end('{"id":');
                } else {
                    response.socket?.destroy();
                }
            } else if (outcome === 'replay') {
                response.end(JSON.stringify({ id: file.id, offset: '8', file }));
            } else {
                response.writeHead(401).end();
            }
        };
        try {
            const upload: Promise<ConversationDataFile> = client.uploadData(
                source,
                file.filename,
                options,
            );
            if (outcome === 'cancel' || outcome === 'mismatch') {
                const failure: DataUploadFailure = await failedUpload(upload);
                expect(failure.state).toBe(outcome === 'cancel' ? 'canceled' : 'unconfirmed');
                expect(failure.uploadId).toBe(file.id);
                expect(failure.original.requestId).toBe(options.requestId);
            } else {
                await expect(upload).resolves.toEqual(file);
            }
            expect(
                gateway.httpRequests.map((part: HttpRequest): string => part.body.toString()),
            ).toEqual(accepted ? ['abcd', 'efgh'] : ['abcd', 'efgh', 'efgh']);
            if (!accepted) {
                expect(gateway.httpRequests[1]?.url).toBe(gateway.httpRequests[2]?.url);
            }
            expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
                'connect',
                'data.upload.start',
                ...(outcome === 'replay' ? [] : ['data.upload.start']),
                ...(outcome === 'renew' || accepted ? ['data.upload.finish'] : []),
            ]);
            if (outcome !== 'replay') {
                expect(gateway.requests[2]?.params).toEqual(gateway.requests[1]?.params);
            }
        } finally {
            client.close();
            await gateway.close();
        }
    },
);

it('resumes an upload after each of two cuts that outlast its tries', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({ url: await gateway.url() });
    const file: ConversationDataFile = completed(12);
    const cuts: Set<string> = new Set(['efgh', 'ijkl']);
    let line: WebSocket | undefined;
    let stored: number = 0;
    let lost: number = 0;
    let refused: number = 0;
    gateway.admits = (): boolean => {
        if (lost > 0 && lost < 5) {
            return false;
        }
        refused += 1;
        return refused > 2;
    };
    gateway.handler = (socket: WebSocket, request: Request): void => {
        line = socket;
        lost = 0;
        refused = 0;
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: { ...admission(12, stored, 'receiving'), transfer: uploadTransfer(4, 1) },
            }),
        );
    };
    gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        if (cuts.delete(request.body.toString()) || lost > 0) {
            lost += 1;
            line?.terminate();
            response.socket?.destroy();
            return;
        }
        stored += request.body.length;
        response.end(
            JSON.stringify({
                id: file.id,
                offset: String(stored),
                ...(stored === 12 ? { file } : {}),
            }),
        );
    };
    const release: () => void = client.onClose((): void => {
        setTimeout((): void => client.resumeReconnect(), 100);
    });
    try {
        await expect(
            client.uploadData(new Blob(['abcdefghijkl']), file.filename, {
                context: uploadContext,
                requestId: 'long-cut',
            }),
        ).resolves.toEqual(file);
        expect(cuts.size).toBe(0);
    } finally {
        release();
        client.close();
        await gateway.close();
    }
}, 30_000);

it.each(['resume', 'abort', 'offline'])(
    'preserves a committed original after losing the finish WebSocket (%s)',
    async (mode: string): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        const client: NexaClient = await NexaClient.connect({
            url: await gateway.url(),
            reconnect: mode !== 'offline',
        });
        const controller: AbortController = new AbortController();
        const file: ConversationDataFile = completed(4);
        const options: DataUploadOptions = {
            context: uploadContext,
            requestId: 'lost-finish',
            signal: controller.signal,
        };
        let published: boolean = false;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'data.upload.finish' && !published) {
                published = true;
                socket.terminate();
                return;
            }
            const result: ConversationDataUpload | ConversationDataFile =
                request.method === 'data.upload.finish'
                    ? file
                    : published
                      ? admission(4, 4, 'complete')
                      : { ...admission(4, 0, 'receiving'), transfer: uploadTransfer(4, 1) };
            socket.send(JSON.stringify({ id: request.id, ok: true, result }));
        };
        gateway.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
            response.end(JSON.stringify({ id: file.id, offset: '4' }));
        };
        const release: () => void = client.onClose((): void => {
            if (mode === 'resume') {
                client.resumeReconnect();
            }
            if (mode === 'abort') {
                setImmediate((): void => controller.abort());
            }
        });
        try {
            const upload: Promise<ConversationDataFile> = client.uploadData(
                new Blob(['data']),
                file.filename,
                options,
            );
            if (mode === 'resume') {
                await expect(upload).resolves.toEqual(file);
                expect(gateway.requests[4]?.params).toEqual(gateway.requests[1]?.params);
            } else {
                const failure: DataUploadFailure = await failedUpload(upload);
                expect(failure.state).toBe('unconfirmed');
                expect(failure.uploadId).toBe(file.id);
                expect(failure.original.requestId).toBe(options.requestId);
                if (mode === 'abort') {
                    expect(failure.cause).toBe(controller.signal.reason);
                } else {
                    expect(failure.cause).toBeInstanceOf(TransportError);
                }
            }
            expect(gateway.httpRequests).toHaveLength(1);
            expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
                'connect',
                'data.upload.start',
                'data.upload.finish',
                ...(mode === 'resume'
                    ? ['connect', 'data.upload.start', 'data.upload.finish']
                    : []),
            ]);
        } finally {
            release();
            client.close();
            await gateway.close();
        }
    },
);

it('resumes only the acknowledged original offset and never reads the preceding source slices again', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const source: Blob = new Blob([new Uint8Array(400000).fill(173)]);
    const slices: MockInstance<Blob['slice']> = vi.spyOn(source, 'slice');
    let offset: number = 300000;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        let result: unknown;
        if (request.method === 'data.upload.start') {
            result = {
                ...admission(source.size, offset, 'receiving'),
                context: { ...uploadContext },
                transfer: uploadTransfer(1024 * 1024, 4),
            };
        } else {
            result = { ...completed(source.size), context: { ...uploadContext } };
        }
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
    gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        expect(request.url).toContain(`/${String(offset)}?c=`);
        offset += request.body.length;
        response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ id: admission(0, 0, 'receiving').id, offset: String(offset) }));
    };
    try {
        const result: ConversationDataFile = await client.uploadData(source, 'source.bin', {
            context: uploadContext,
            requestId: 'same-original',
        });
        expect(result.offset).toBe('400000');
        expect(slices).toHaveBeenCalledTimes(1);
        expect(slices.mock.calls[0]?.[0]).toBe(300000);
    } finally {
        slices.mockRestore();
        client.close();
        await gateway.close();
    }
});

it('observes an already completed original without reading or sending any Blob bytes', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const source: Blob = new Blob(['content']);
    const slices: MockInstance<Blob['slice']> = vi.spyOn(source, 'slice');
    gateway.handler = (socket: WebSocket, request: Request): void =>
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result:
                    request.method === 'data.upload.start'
                        ? admission(source.size, source.size, 'complete')
                        : completed(source.size),
            }),
        );
    try {
        expect(
            (
                await client.uploadData(source, 'source.bin', {
                    context: uploadContext,
                    requestId: 'completed-original',
                })
            ).state,
        ).toBe('complete');
        expect(slices).not.toHaveBeenCalled();
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
            'data.upload.start',
            'data.upload.finish',
        ]);
    } finally {
        slices.mockRestore();
        client.close();
        await gateway.close();
    }
});

it('does not cancel or send bytes to a mismatched original returned by a malformed peer', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    gateway.handler = (socket: WebSocket, request: Request): void =>
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: {
                    ...admission(1, 0, 'receiving'),
                    context: { ...uploadContext, ownerSha256: 'e'.repeat(64) },
                },
            }),
        );
    try {
        const failure: DataUploadFailure = await failedUpload(
            client.uploadData(new Blob(['a']), 'source.bin', {
                context: uploadContext,
                requestId: 'mismatched',
            }),
        );
        expect(failure.uploadId).toBeNull();
        if (!(failure.cause instanceof Error)) {
            throw failure;
        }
        expect(failure.cause.message).toBe('Gateway returned another upload original');
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
            'data.upload.start',
        ]);
    } finally {
        client.close();
        await gateway.close();
    }
});

it('checks the previously acknowledged upload ID before a new caller can send or cancel bytes', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const originalId: string = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const started = vi.fn();
    gateway.handler = (socket: WebSocket, request: Request): void => {
        const result: ConversationDataUpload = {
            ...admission(2, 0, 'receiving'),
            transfer: uploadTransfer(2, 1),
        };
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
    try {
        const failure: DataUploadFailure = await failedUpload(
            client.uploadData(new Blob(['ab']), 'source.bin', {
                context: uploadContext,
                requestId: 'previous-attempt',
                uploadId: originalId,
                onStarted: started,
            }),
        );
        expect(failure.uploadId).toBe(originalId);
        expect(failure.state).toBe('unconfirmed');
        expect(started).not.toHaveBeenCalled();
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
            'data.upload.start',
        ]);
        expect(gateway.requests[1]?.params).toEqual({ ...failure.original, direct: true });
        expect(gateway.httpRequests).toHaveLength(0);
    } finally {
        client.close();
        await gateway.close();
    }
});

it('keeps an unconfirmed publication without repeating a part even under a transient HTTP status', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const target: ConversationDataUpload = {
        ...admission(1, 0, 'receiving'),
        transfer: uploadTransfer(1, 1),
    };
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(JSON.stringify({ id: request.id, ok: true, result: target }));
    };
    gateway.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
        response.writeHead(503, { 'retry-after': '0' }).end(
            JSON.stringify({
                error: {
                    code: 'delivery-unconfirmed',
                    retryable: true,
                    message: 'Private transport details',
                },
            }),
        );
    };
    try {
        const failure: DataUploadFailure = await failedUpload(
            client.uploadData(new Blob(['x']), 'source.bin', {
                context: uploadContext,
                requestId: 'uncertain-receipt',
            }),
        );
        expect(failure.uploadId).toBe(target.id);
        expect(failure.state).toBe('unconfirmed');
        expect(failure.message).toContain('confirmed saving');
        expect(failure.message).not.toContain('Private');
        expect(failure.cause).toMatchObject({ remote: { code: 'delivery-unconfirmed' } });
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
            'data.upload.start',
        ]);
        expect(gateway.httpRequests).toHaveLength(1);
    } finally {
        client.close();
        await gateway.close();
    }
});

it('stops waiting for other HTTP replies when a parallel part returns the complete file', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const result: ConversationDataUpload = {
        ...admission(8, 0, 'receiving'),
        transfer: uploadTransfer(4, 2),
    };
    const file: ConversationDataFile = completed(8);
    const progress: bigint[] = [];
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
    gateway.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
        if (gateway.httpRequests.length === 2) {
            response.end(JSON.stringify({ id: file.id, offset: file.offset, file }));
        }
    };
    try {
        await expect(
            client.uploadData(new Blob(['abcdefgh']), 'source.bin', {
                context: uploadContext,
                requestId: 'parallel-receipt',
                onProgress: (bytes: bigint): void => {
                    progress.push(bytes);
                },
            }),
        ).resolves.toEqual(file);
        expect(progress).toEqual([0n, 8n]);
        expect(gateway.httpRequests).toHaveLength(2);
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
            'data.upload.start',
        ]);
    } finally {
        client.close();
        await gateway.close();
    }
});

it.each(['data.upload.start', 'data.upload.finish'])(
    'recovers a retryable %s reply with the original request and no duplicate file',
    async (lost: string): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        const client: NexaClient = await NexaClient.connect({
            url: await gateway.url(),
            reconnect: false,
        });
        let refused: boolean = false;
        let saved: boolean = false;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'data.upload.finish') {
                saved = true;
            }
            if (request.method === lost && !refused) {
                refused = true;
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: false,
                        error: {
                            code: 'timeout',
                            message: 'Lost response',
                            retryable: true,
                        },
                    }),
                );
                return;
            }
            const result: unknown =
                request.method === 'data.upload.start'
                    ? saved
                        ? admission(1, 1, 'complete')
                        : { ...admission(1, 0, 'receiving'), transfer: uploadTransfer(1, 1) }
                    : request.method === 'data.upload.finish'
                      ? completed(1)
                      : { ok: true };
            socket.send(JSON.stringify({ id: request.id, ok: true, result }));
        };
        gateway.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
            response
                .writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ id: completed(1).id, offset: '1' }));
        };
        try {
            await expect(
                client.uploadData(new Blob(['a']), 'source.bin', {
                    context: uploadContext,
                    requestId: 'lost-reply',
                }),
            ).resolves.toEqual(completed(1));
            const starts: readonly Request[] = gateway.requests.filter(
                (request: Request): boolean => request.method === 'data.upload.start',
            );
            expect(starts).toHaveLength(2);
            expect(starts[0]?.params).toEqual(starts[1]?.params);
            expect(gateway.httpRequests).toHaveLength(1);
            expect(
                gateway.requests.some(
                    (request: Request): boolean => request.method === 'data.upload.cancel',
                ),
            ).toBe(false);
        } finally {
            client.close();
            await gateway.close();
        }
    },
);

it('keeps a publishing original uncertain without admitting another byte range or replacement identity', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.method === 'data.upload.finish') {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: false,
                    error: {
                        code: 'delivery-unconfirmed',
                        message: 'Exact native publication remains retained',
                        retryable: false,
                    },
                }),
            );
        } else {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result:
                        request.method === 'data.upload.start'
                            ? admission(1, 1, 'publishing')
                            : { ok: true },
                }),
            );
        }
    };
    try {
        for (let attempt: number = 0; attempt < 2; attempt++) {
            await expect(
                client.uploadData(new Blob(['a']), 'source.bin', {
                    context: uploadContext,
                    requestId: 'publishing-original',
                }),
            ).rejects.toBeInstanceOf(DataUploadFailure);
        }
        const starts: readonly Request[] = gateway.requests.filter(
            (request: Request): boolean => request.method === 'data.upload.start',
        );
        expect(starts).toHaveLength(2);
        expect(starts[0]?.params).toEqual(starts[1]?.params);
        expect(
            gateway.requests.some(
                (request: Request): boolean => request.method === 'data.upload.cancel',
            ),
        ).toBe(false);
        expect(gateway.httpRequests).toEqual([]);
    } finally {
        client.close();
        await gateway.close();
    }
});
