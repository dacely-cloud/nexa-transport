// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ServerResponse } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import type { DataUploadTransfer } from 'nexa-protocol/analytics/DataUploadTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import type { DataUploadFailure } from '../src/networking/DataUploadFailure.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TestGateway, type HttpRequest, type Request } from './Support.js';
import {
    failedUpload,
    uploadContext,
    uploadedFile,
    uploadFailureReason,
    uploadId,
    uploadReply,
    uploadTransfer,
} from './support/UploadWireFixture.js';

let gateway: TestGateway | undefined;
let client: NexaClient | undefined;

afterEach(async (): Promise<void> => {
    client?.close();
    await gateway?.close();
    client = undefined;
    gateway = undefined;
});

/** One part request as the gateway route reads it. */
interface PartAddress {
    readonly uploadId: string;
    readonly offset: number;
    readonly capability: string;
}

/** A part the test gateway holds before it answers. */
interface HeldPart {
    readonly request: HttpRequest;
    readonly response: ServerResponse;
}

/** Reads the address of a part request, or fails the test on another path. */
function address(request: HttpRequest): PartAddress {
    const match: RegExpExecArray | null =
        /^\/v1\/uploads\/([0-9a-f-]{36})\/([0-9]+)\?c=([A-Za-z0-9_-]+)$/u.exec(request.url);
    if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
        throw new Error(`Unexpected part request ${request.url}`);
    }
    return { uploadId: match[1], offset: Number(match[2]), capability: match[3] };
}

/** Answers a part with a JSON body. */
function reply(response: ServerResponse, status: number, body: JsonValue): void {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

/** A gateway that offers `transfers` from successive data.upload.start calls and answers the rest. */
async function partsGateway(
    filename: string,
    byteLength: number,
    transfers: readonly DataUploadTransfer[],
): Promise<TestGateway> {
    const peer: TestGateway = new TestGateway();
    let starts: number = 0;
    peer.handler = (socket: WebSocket, request: Request): void => {
        const offer: DataUploadTransfer | undefined =
            transfers[Math.min(starts, transfers.length - 1)];
        if (request.method === 'data.upload.start') {
            starts += 1;
        }
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: uploadReply(
                    request,
                    { id: uploadId, filename, byteLength: String(byteLength) },
                    offer,
                ),
            }),
        );
    };
    client = await NexaClient.connect({ url: await peer.url(), reconnect: false });
    return peer;
}

/** Methods the client called after its handshake. */
function methods(peer: TestGateway): readonly string[] {
    return peer.requests
        .map((request: Request): string => request.method)
        .filter((method: string): boolean => method !== 'connect');
}

/** The open test client. */
function connected(): NexaClient {
    if (client === undefined) {
        throw new Error('Missing test client');
    }
    return client;
}

/** Orders acknowledged byte counts. */
function ascending(left: bigint, right: bigint): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

it('sends parallel raw HTTP parts at exact offsets and takes the file from the completing part', async (): Promise<void> => {
    const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(350_000);
    for (let index: number = 0; index < bytes.length; index += 1) {
        bytes[index] = index % 251;
    }
    const peer: TestGateway = await partsGateway('original.bin', bytes.length, [
        uploadTransfer(100_000, 3),
    ]);
    gateway = peer;
    const received: Uint8Array = new Uint8Array(bytes.length);
    const held: HeldPart[] = [];
    let stored: number = 0;
    let answered: number = 0;
    const answer = (part: HeldPart): void => {
        received.set(part.request.body, address(part.request).offset);
        stored += part.request.body.length;
        answered += 1;
        reply(part.response, 200, {
            id: uploadId,
            offset: String(stored),
            ...(stored === bytes.length
                ? {
                      file: uploadedFile('original.bin', bytes.length, '/workspace/original.bin'),
                  }
                : {}),
        });
    };
    /** Holds the first parts until three are in flight at once, so a sequential client never ends. */
    peer.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        held.push({ request, response });
        if (held.length === 3 || answered >= 3) {
            for (const part of held.splice(0)) {
                answer(part);
            }
        }
    };
    const progress: bigint[] = [];
    const file: ConversationDataFile = await connected().uploadData(
        new Blob([bytes]),
        'original.bin',
        {
            context: uploadContext,
            requestId: 'original',
            onProgress: (loaded: bigint): void => {
                progress.push(loaded);
            },
        },
    );
    expect(file.path).toBe('/workspace/original.bin');
    expect(received).toEqual(bytes);
    expect(
        peer.httpRequests
            .map((request: HttpRequest): number => address(request).offset)
            .sort((left: number, right: number): number => left - right),
    ).toEqual([0, 100_000, 200_000, 300_000]);
    for (const part of peer.httpRequests) {
        expect(part.method).toBe('POST');
        expect(address(part).capability).toBe('c'.repeat(43));
        expect(part.headers['content-type']).toBeUndefined();
        expect(part.headers['authorization']).toBeUndefined();
        expect(part.headers['cookie']).toBeUndefined();
        expect(
            Object.keys(part.headers).filter((name: string): boolean => name.startsWith('x-')),
        ).toEqual([]);
    }
    expect(methods(peer)).toEqual([Method.DataUploadStart]);
    expect(progress[0]).toBe(0n);
    expect(progress.at(-1)).toBe(BigInt(bytes.length));
    expect(progress).toEqual(progress.toSorted(ascending));
});

it('finishes over the connection when no part answered with the file', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 10, [uploadTransfer(4, 2)]);
    gateway = peer;
    let stored: number = 0;
    peer.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        stored += request.body.length;
        reply(response, 200, { id: uploadId, offset: String(stored) });
    };
    const file: ConversationDataFile = await connected().uploadData(
        new Blob([new Uint8Array(10)]),
        'source.bin',
        { context: uploadContext, requestId: 'original' },
    );
    expect(file.state).toBe('complete');
    expect(peer.httpRequests).toHaveLength(3);
    expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadFinish]);
});

it('sends a part again after a retryable refusal and after a dropped connection', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 8, [uploadTransfer(4, 2)]);
    gateway = peer;
    const attempts: Map<number, number> = new Map();
    let stored: number = 0;
    peer.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        const offset: number = address(request).offset;
        const attempt: number = (attempts.get(offset) ?? 0) + 1;
        attempts.set(offset, attempt);
        if (offset === 0 && attempt === 1) {
            response.writeHead(503, { 'retry-after': '0' }).end('busy');
            return;
        }
        if (offset === 4 && attempt === 1) {
            response.socket?.destroy();
            return;
        }
        stored += request.body.length;
        reply(response, 200, { id: uploadId, offset: String(stored) });
    };
    await connected().uploadData(new Blob([new Uint8Array(8)]), 'source.bin', {
        context: uploadContext,
        requestId: 'original',
    });
    expect([...attempts.entries()].toSorted()).toEqual([
        [0, 2],
        [4, 2],
    ]);
    expect(stored).toBe(8);
});

it('sends a part again after an edge proxy answered with a broken-origin status and no gateway error', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 8, [uploadTransfer(4, 2)]);
    gateway = peer;
    const attempts: Map<number, number> = new Map();
    let stored: number = 0;
    peer.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        const offset: number = address(request).offset;
        const attempt: number = (attempts.get(offset) ?? 0) + 1;
        attempts.set(offset, attempt);
        if (attempt === 1) {
            response
                .writeHead(offset === 0 ? 520 : 524, { 'content-type': 'text/html' })
                .end('<html>origin error</html>');
            return;
        }
        stored += request.body.length;
        reply(response, 200, { id: uploadId, offset: String(stored) });
    };
    await connected().uploadData(new Blob([new Uint8Array(8)]), 'source.bin', {
        context: uploadContext,
        requestId: 'original',
    });
    expect([...attempts.entries()].toSorted()).toEqual([
        [0, 2],
        [4, 2],
    ]);
    expect(stored).toBe(8);
});

it('stops at a gateway refusal that is not retryable even with a server status', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 4, [uploadTransfer(4, 1)]);
    gateway = peer;
    let attempts: number = 0;
    peer.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
        attempts += 1;
        reply(response, 500, {
            error: { code: 'internal', message: 'storage refused the part', retryable: false },
        });
    };
    expect(
        await uploadFailureReason(
            connected().uploadData(new Blob([new Uint8Array(4)]), 'source.bin', {
                context: uploadContext,
                requestId: 'original',
            }),
        ),
    ).toContain('storage refused the part');
    expect(attempts).toBe(1);
});

it('renews an expired capability once for every part in flight', async (): Promise<void> => {
    const expired: DataUploadTransfer = uploadTransfer(4, 2, 'a'.repeat(43));
    const fresh: DataUploadTransfer = uploadTransfer(4, 2, 'b'.repeat(43));
    const peer: TestGateway = await partsGateway('source.bin', 8, [expired, fresh]);
    gateway = peer;
    let stored: number = 0;
    peer.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        if (address(request).capability === expired.capability) {
            reply(response, 401, {
                error: { code: 'auth', message: 'Upload capability expired', retryable: false },
            });
            return;
        }
        stored += request.body.length;
        reply(response, 200, { id: uploadId, offset: String(stored) });
    };
    await connected().uploadData(new Blob([new Uint8Array(8)]), 'source.bin', {
        context: uploadContext,
        requestId: 'original',
    });
    expect(stored).toBe(8);
    expect(methods(peer)).toEqual([
        Method.DataUploadStart,
        Method.DataUploadStart,
        Method.DataUploadFinish,
    ]);
});

it('stops every part and cancels the upload when a part is refused', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 8, [uploadTransfer(4, 2)]);
    gateway = peer;
    peer.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
        reply(response, 403, {
            error: {
                code: 'forbidden',
                message: 'This account can no longer upload; sign in again',
                retryable: false,
            },
        });
    };
    expect(
        await uploadFailureReason(
            connected().uploadData(new Blob([new Uint8Array(8)]), 'source.bin', {
                context: uploadContext,
                requestId: 'original',
            }),
        ),
    ).toBe('This account can no longer upload; sign in again');
    expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadCancel]);
    expect(connected().connected).toBe(true);
});

it('refuses a receipt for another upload and cancels', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 4, [uploadTransfer(4, 1)]);
    gateway = peer;
    peer.httpHandler = (_request: HttpRequest, response: ServerResponse): void => {
        reply(response, 200, { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', offset: '4' });
    };
    expect(
        await uploadFailureReason(
            connected().uploadData(new Blob([new Uint8Array(4)]), 'source.bin', {
                context: uploadContext,
                requestId: 'original',
            }),
        ),
    ).toContain('with another upload');
    expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadCancel]);
});

it.each([
    { ...uploadTransfer(4, 1), path: '/v1/uploads/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    uploadTransfer(64 * 1024 * 1024 + 1, 1),
])(
    'refuses a transfer offer for another upload or with oversized parts and cancels',
    async (offer: DataUploadTransfer): Promise<void> => {
        const peer: TestGateway = await partsGateway('source.bin', 4, [offer]);
        gateway = peer;
        expect(
            await uploadFailureReason(
                connected().uploadData(new Blob([new Uint8Array(4)]), 'source.bin', {
                    context: uploadContext,
                    requestId: 'original',
                }),
            ),
        ).toContain('invalid upload transfer');
        expect(peer.httpRequests).toEqual([]);
        expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadCancel]);
    },
);

it.each([
    { ...uploadTransfer(4, 1), capability: 'short' },
    uploadTransfer(4, 0),
    uploadTransfer(4, 17),
])(
    'refuses a malformed transfer offer at the reply schema without sending a part',
    async (offer: DataUploadTransfer): Promise<void> => {
        const peer: TestGateway = await partsGateway('source.bin', 4, [offer]);
        gateway = peer;
        expect(
            await uploadFailureReason(
                connected().uploadData(new Blob([new Uint8Array(4)]), 'source.bin', {
                    context: uploadContext,
                    requestId: 'original',
                }),
            ),
        ).toContain('invalid result');
        expect(peer.httpRequests).toEqual([]);
    },
);

it('aborts parts in flight on cancellation and keeps the connection usable', async (): Promise<void> => {
    const peer: TestGateway = await partsGateway('source.bin', 8, [uploadTransfer(4, 2)]);
    gateway = peer;
    const controller: AbortController = new AbortController();
    peer.httpHandler = (): void => {
        controller.abort();
    };
    const failure: DataUploadFailure = await failedUpload(
        connected().uploadData(new Blob([new Uint8Array(8)]), 'source.bin', {
            context: uploadContext,
            requestId: 'original',
            signal: controller.signal,
        }),
    );
    expect(failure.uploadId).toBe(uploadId);
    expect(failure.cause).toBe(controller.signal.reason);
    expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadCancel]);
    expect(connected().connected).toBe(true);
});

it('refuses a receiving upload that offers no transfer and cleans up the started upload', async (): Promise<void> => {
    const peer: TestGateway = new TestGateway();
    gateway = peer;
    client = await NexaClient.connect({ url: await peer.url(), reconnect: false });
    peer.handler = (socket: WebSocket, request: Request): void => {
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: uploadReply(request, {
                    id: uploadId,
                    filename: 'source.bin',
                    byteLength: '1',
                }),
            }),
        );
    };
    expect(
        await uploadFailureReason(
            connected().uploadData(new Blob([new Uint8Array(1)]), 'source.bin', {
                context: uploadContext,
                requestId: 'original',
            }),
        ),
    ).toContain('offered no transfer');
    expect(methods(peer)).toEqual([Method.DataUploadStart, Method.DataUploadCancel]);
});
