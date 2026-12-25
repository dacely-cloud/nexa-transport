// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import { ErrorCode } from 'nexa-protocol/core/ErrorTypes.js';
import type { BrowserFilesTarget } from 'nexa-protocol/workspace/BrowserFilesTypes.js';
import {
    WORKSPACE_FILES,
    type WorkspaceDownloadRequest,
} from 'nexa-protocol/workspace/WorkspaceFileDownloads.js';
import type { WorkspaceFileLink } from '../src/interface/WorkspaceFileDownloadOptions.js';
import { DataUploadQueue } from '../src/networking/DataUploadQueue.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import type { HttpRequest, Request } from './Support.js';
import { accept, refuse, UploadPeer, type SentPart } from './support/UploadWireFixture.js';

const target: BrowserFilesTarget = { path: 'folder/film.bin', assignment: 'a'.repeat(64) };
const whole: Buffer = randomBytes(300_000);
let peer: UploadPeer;
let asked: WorkspaceDownloadRequest[];

beforeEach(async (): Promise<void> => {
    peer = await UploadPeer.open();
    asked = [];
});

afterEach(async (): Promise<void> => {
    await peer.close();
});

/** Answers download requests in turn, and questions about the last one with `sha256`. */
function serve(
    answers: readonly ((response: ServerResponse) => void)[],
    sha256: string = createHash('sha256').update(whole).digest('hex'),
): void {
    peer.gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        expect(request.method).toBe('POST');
        expect(request.url).toBe(WORKSPACE_FILES.path);
        expect(request.headers['content-type']).toBe('text/plain;charset=UTF-8');
        asked.push(JSON.parse(request.body.toString('utf8')) as WorkspaceDownloadRequest);
        answers[asked.length - 1]?.(response);
    };
    const passes: (socket: WebSocket, request: Request) => void = peer.gateway.handler;
    peer.gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.method !== 'workspace.files.download') {
            passes(socket, request);
            return;
        }
        const result: object = { state: 'sent', sha256 };
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
}

/** Sends the file from `start`, and breaks the line at `end`. */
function bytes(start: number = 0, end: number = whole.byteLength, revision: string = 'one') {
    return (response: ServerResponse): void => {
        response.writeHead(200, {
            'content-length': whole.byteLength - start,
            etag: `"${revision}"`,
            [WORKSPACE_FILES.downloadHeader]: 'd'.repeat(65),
        });
        response.write(whole.subarray(start, end), (): void => {
            if (end === whole.byteLength) {
                response.end();
            } else {
                setTimeout((): void => void response.destroy(), 50);
            }
        });
    };
}

async function read(): Promise<Buffer> {
    return Buffer.from(await (await peer.client.readWorkspaceFile(target)).arrayBuffer());
}

it('stores a file in Files, withdraws it there, and keeps the turns of messages free', async (): Promise<void> => {
    const held: ServerResponse[] = [];
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if ('file' in part.head.target) {
            held.push(response);
        } else {
            refuse(response, 400, {
                code: ErrorCode.InvalidRequest,
                message: 'chat',
                retryable: false,
            });
        }
    };
    const stop: AbortController = new AbortController();
    const place = { ...target, extractZip: false };
    const files: Promise<void>[] = Array.from(
        { length: DataUploadQueue.places },
        (_unused: unknown, index: number): Promise<void> =>
            peer.client.uploadWorkspaceFile(new Blob(['x']), place, {
                requestId: `file-${String(index)}`,
                ...(index === 0 ? { signal: stop.signal } : {}),
            }),
    );
    await expect.poll((): number => held.length).toBe(DataUploadQueue.places);
    expect(peer.parts[0]?.head).toMatchObject({ filename: 'film.bin', target: { file: place } });
    await expect(
        peer.client.uploadData(new Blob(['x']), 'chat', {
            target: { create: 'chat' },
            requestId: 'chat',
        }),
    ).rejects.toThrow('chat');
    stop.abort(new Error('Not wanted'));
    await expect(files[0]).rejects.toThrow('Not wanted');
    expect(peer.gateway.requests.at(-1)).toMatchObject({
        method: 'data.upload.cancel',
        params: { requestId: 'file-0', file: place },
    });
    for (const response of held) {
        accept(response, { state: 'stored' });
    }
    await Promise.all(files.slice(1));
    expect(DATA_UPLOAD.path).toBe('/v1/uploads');
});

it('reads a whole file and compares the digest of the gateway', async (): Promise<void> => {
    serve([bytes()]);
    expect(Buffer.compare(await read(), whole)).toBe(0);
    expect(asked).toMatchObject([{ way: 'bytes', file: target }]);
    expect(asked[0]).not.toHaveProperty('resume');
});

it('refuses bytes that are not the ones the gateway read', async (): Promise<void> => {
    serve([bytes()], 'f'.repeat(64));
    await expect(read()).rejects.toMatchObject({ code: TransportErrorCode.Protocol });
});

it('goes on where a line broke, and never joins two generations', async (): Promise<void> => {
    serve([bytes(0, 200_000), bytes(200_000)]);
    expect(Buffer.compare(await read(), whole)).toBe(0);
    expect(asked[1]?.resume).toEqual({ offset: '200000', revision: 'one' });
    asked = [];
    serve([bytes(0, 200_000), bytes(200_000, whole.byteLength, 'two')]);
    await expect(read()).rejects.toMatchObject({ code: TransportErrorCode.Protocol });
});

it('waits for a busy gateway, takes a new pass once, and says what a refusal said', async (): Promise<void> => {
    const refusal =
        (status: number, code: ErrorCode, retryable: boolean) =>
        (response: ServerResponse): void =>
            refuse(response, status, { code, message: `Refused ${code}`, retryable });
    serve([refusal(429, ErrorCode.RateLimit, true), refusal(401, ErrorCode.Auth, false), bytes()]);
    expect(Buffer.compare(await read(), whole)).toBe(0);
    expect(asked[2]?.pass).not.toBe(asked[1]?.pass);
    asked = [];
    serve([refusal(404, ErrorCode.NotFound, false)]);
    await expect(read()).rejects.toThrow('Refused');
    expect(asked).toHaveLength(1);
});

it('leaves a file that is too large for memory to the browser', async (): Promise<void> => {
    serve([
        (response: ServerResponse): void => {
            response.writeHead(200, {
                'content-length': WORKSPACE_FILES.memoryBytes + 1,
                etag: '"one"',
            });
            response.write('x');
        },
    ]);
    await expect(read()).rejects.toMatchObject({ code: TransportErrorCode.Limit });
});

it('hands a file over at the pace of the writer, across a broken line, and stops when it is told to', async (): Promise<void> => {
    serve([
        bytes(0, 200_000),
        (response: ServerResponse): void => {
            const offset: number = Number(asked[1]?.resume?.offset);
            expect(offset).toBe(Buffer.concat(pieces).byteLength);
            bytes(offset)(response);
        },
        bytes(),
        bytes(),
    ]);
    const pieces: Buffer[] = [];
    let writing: number = 0;
    await peer.client.copyWorkspaceFile(
        target,
        async (piece: Uint8Array<ArrayBuffer>, total: bigint): Promise<boolean> => {
            expect(++writing).toBe(1);
            expect(total).toBe(BigInt(whole.byteLength));
            await new Promise<void>((resolve: () => void): void => void setTimeout(resolve, 5));
            pieces.push(Buffer.from(piece));
            /** A writer may give the buffer to a worker, which empties it here. */
            structuredClone(piece.buffer, { transfer: [piece.buffer] });
            writing--;
            return true;
        },
    );
    expect(Buffer.compare(Buffer.concat(pieces), whole)).toBe(0);
    let calls: number = 0;
    await peer.client.copyWorkspaceFile(target, (): boolean => {
        calls++;
        return false;
    });
    expect(calls).toBe(1);
    const full: Error = new Error('The disk is full');
    await expect(
        peer.client.copyWorkspaceFile(target, (): Promise<boolean> => Promise.reject(full)),
    ).rejects.toBe(full);
    expect(asked).toHaveLength(4);
});

it('names the address of a link and asks whether the browser can open it', async (): Promise<void> => {
    const id: string = 'l'.repeat(65);
    serve([
        (response: ServerResponse): void => {
            response
                .writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ id, byteLength: '300000', revision: 'one' }));
        },
    ]);
    const link: WorkspaceFileLink = await peer.client.workspaceFileLink(target);
    expect(link).toEqual({
        id,
        byteLength: '300000',
        revision: 'one',
        url: `${peer.client.httpOrigin}${WORKSPACE_FILES.path}/${id}`,
    });
    expect(asked[0]?.way).toBe('link');
    const statuses: number[] = [200, 404];
    peer.gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
        expect(request.method).toBe('HEAD');
        response.writeHead(statuses.shift() ?? 500).end();
    };
    expect(await peer.client.workspaceFileLinkOpens(link)).toBe(true);
    expect(await peer.client.workspaceFileLinkOpens(link)).toBe(false);
});
