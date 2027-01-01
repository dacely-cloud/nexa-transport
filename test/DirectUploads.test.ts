// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TestGateway, type Request } from './Support.js';
import {
    uploadContext,
    uploadedFile,
    uploadId,
    uploadReply,
    uploadTransfer,
} from './support/UploadWireFixture.js';

/** What one run of an upload did on the wire. */
interface DirectRun {
    readonly result: ConversationDataFile;
    readonly stored: Buffer;
    readonly through: Buffer;
    readonly asked: readonly string[];
    /** Parts that the store took. */
    readonly sent: number;
}

/**
 * Uploads `bytes` in parts of four through a gateway that offers a file store.
 *
 * @param answers - The statuses with which the store answers; `null` breaks the connection
 * @param lost - How many confirmations the gateway answers first as a broken proxy, or as too early
 */
async function upload(
    bytes: Buffer,
    answers: (number | null)[],
    lost: number = 0,
): Promise<DirectRun> {
    let sent: number = 0;
    let broken: number = lost;
    const stored: Map<number, Buffer> = new Map();
    const through: Map<number, Buffer> = new Map();
    const asked: string[] = [];
    const store: Server = createServer((request, response): void => {
        void (async (): Promise<void> => {
            const body: Buffer = await buffer(request);
            const status: number | null | undefined = answers.shift();
            if (status === null) {
                request.socket.destroy();
                return;
            }
            expect(request.headers['x-amz-content-sha256']).toBe(
                createHash('sha256').update(body).digest('hex'),
            );
            sent += 1;
            stored.set(Number(request.url?.slice(1)), body);
            response.writeHead(status ?? 200).end();
        })();
    });
    await new Promise<void>((done): void => void store.listen(0, '127.0.0.1', done));
    const origin: string = `http://127.0.0.1:${String((store.address() as AddressInfo).port)}`;
    const gateway: TestGateway = new TestGateway();
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: uploadReply(
                    request,
                    { id: uploadId, filename: 'film.bin', byteLength: String(bytes.byteLength) },
                    { ...uploadTransfer(4, 2), direct: true },
                ),
            }),
        );
    };
    gateway.httpHandler = (request, response): void => {
        const url: URL = new URL(request.url, 'http://gateway');
        const offset: number = Number(url.pathname.split('/').at(-1));
        const step: string | null = url.searchParams.get('step');
        asked.push(step ?? 'bytes');
        response.setHeader('content-type', 'application/json');
        if (step === 'address') {
            const sha256: string = url.searchParams.get('sha256') ?? '';
            response.end(
                JSON.stringify({
                    url: `${origin}/${String(offset)}`,
                    headers: { 'x-amz-content-sha256': sha256 },
                    expiresAt: Date.now() + 60_000,
                }),
            );
            return;
        }
        if (step === 'stored' && broken > 0) {
            broken -= 1;
            response.writeHead(broken % 2 === 0 ? 502 : 409).end(
                broken % 2 === 0
                    ? ''
                    : JSON.stringify({
                          error: {
                              code: 'conflict',
                              message: 'This part is still being taken; ask again',
                              retryable: true,
                          },
                      }),
            );
            return;
        }
        if (step === null) {
            through.set(offset, request.body);
        }
        const held: number = [...stored.values(), ...through.values()].reduce(
            (sum: number, part: Buffer): number => sum + part.byteLength,
            0,
        );
        response.end(
            JSON.stringify({
                id: uploadId,
                offset: String(held),
                ...(held === bytes.byteLength
                    ? { file: uploadedFile('film.bin', held, '/workspace/film.bin') }
                    : {}),
            }),
        );
    };
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    const whole = (parts: ReadonlyMap<number, Buffer>): Buffer =>
        Buffer.concat(
            [...parts].toSorted(([left], [right]) => left - right).map(([, part]) => part),
        );
    try {
        const result: ConversationDataFile = await client.uploadData(
            new Blob([new Uint8Array(bytes)]),
            'film.bin',
            { context: uploadContext, requestId: uploadId },
        );
        return { result, stored: whole(stored), through: whole(through), asked, sent };
    } finally {
        client.close();
        await gateway.close();
        store.close();
    }
}

it('sends parts straight to the file store and only tells the gateway about them', async (): Promise<void> => {
    const bytes: Buffer = randomBytes(10);
    const run: DirectRun = await upload(bytes, [412, 503]);
    expect(run.result.path).toBe('/workspace/film.bin');
    expect(run.stored.equals(bytes)).toBe(true);
    expect(run.asked).not.toContain('bytes');
});

it('does not send a part again when only its confirmation was lost', async (): Promise<void> => {
    const bytes: Buffer = randomBytes(10);
    const run: DirectRun = await upload(bytes, [], 14);
    expect(run.stored.equals(bytes)).toBe(true);
    expect(run.sent).toBe(3);
});

it('goes through the gateway where the file store cannot be reached', async (): Promise<void> => {
    const bytes: Buffer = randomBytes(10);
    const run: DirectRun = await upload(bytes, Array<null>(9).fill(null));
    expect(run.result.path).toBe('/workspace/film.bin');
    expect(run.through.equals(bytes)).toBe(true);
    expect(run.stored).toHaveLength(0);
});

it('says which limit of the account a file is over, before any byte is sent', async (): Promise<void> => {
    const message: string = 'Your storage is full: 5 GB of 5 GB are used.';
    const gateway: TestGateway = new TestGateway();
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: false,
                error: {
                    code: 'budget-exhausted',
                    message,
                    retryable: false,
                    details: { storage: 'total' },
                },
            }),
        );
    };
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    try {
        await expect(
            client.uploadData(new Blob(['file']), 'film.bin', {
                context: uploadContext,
                requestId: uploadId,
            }),
        ).rejects.toThrow(message);
        expect(gateway.httpRequests).toHaveLength(0);
    } finally {
        client.close();
        await gateway.close();
    }
});
