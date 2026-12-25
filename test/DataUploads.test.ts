// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import type { DataUploadTarget } from 'nexa-protocol/analytics/DataUploadTargetTypes.js';
import {
    DataUploadTargetRequired,
    type DataUploadFailure,
} from '../src/networking/DataUploadFailure.js';
import { DataUploadQueue } from '../src/networking/DataUploadQueue.js';
import { hello } from './Support.js';
import {
    accept,
    failedUpload,
    intoChat,
    refuse,
    storedFile,
    UploadPeer,
    type SentPart,
} from './support/UploadWireFixture.js';

/** Three requests' worth of a file and a rest. */
const largeBytes: number = 3 * DATA_UPLOAD.partBytes + 100_000;
let peer: UploadPeer;

beforeEach(async (): Promise<void> => {
    peer = await UploadPeer.open();
});

afterEach(async (): Promise<void> => {
    await peer.close();
});

/** Uploads `source` into the existing conversation under one identity. */
function upload(source: Blob, filename: string = 'source.bin'): Promise<ConversationDataFile> {
    return peer.client.uploadData(source, filename, { target: intoChat, requestId: 'original' });
}

/** A file whose bytes tell their position. */
function patterned(length: number): Uint8Array<ArrayBuffer> {
    const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(length);
    for (let index: number = 0; index < length; index += 1) {
        bytes[index] = index % 251;
    }
    return bytes;
}

it('says that files are being updated while the gateway does not know their pass yet, and sends once it does', async (): Promise<void> => {
    const known: readonly string[] = hello.features.methods;
    const renewed: UploadPeer = await UploadPeer.signingInAs(
        ['person', 'person'],
        undefined,
        (sign: number): readonly string[] =>
            sign > 0 ? known : known.filter((name: string): boolean => name !== 'data.upload.pass'),
    );
    try {
        renewed.answer = (part: SentPart, response: ServerResponse): void =>
            accept(response, { state: 'ready', file: storedFile(part.head) });
        const send: () => Promise<ConversationDataFile> = (): Promise<ConversationDataFile> =>
            renewed.client.uploadData(new Blob(['hello']), 'a.txt', {
                target: intoChat,
                requestId: 'original',
            });
        const failure: DataUploadFailure = await failedUpload(send());
        expect(failure.message).toBe('Files are being updated. Try again in a few minutes.');
        expect(renewed.parts).toEqual([]);
        await renewed.signInAgain();
        expect((await send()).state).toBe('complete');
    } finally {
        await renewed.close();
    }
});

it('sends a small file as one request without a header of its own', async (): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    const progress: bigint[] = [];
    const file: ConversationDataFile = await peer.client.uploadData(
        new Blob(['hello'], { type: 'text/plain' }),
        'größe.txt',
        {
            target: { create: 'draft' },
            requestId: 'original',
            onProgress: (uploaded: bigint, total: bigint): void => {
                progress.push(uploaded, total);
            },
        },
    );
    expect(file.context.sessionId).toBe('new-chat');
    expect(file.path).toBe('/workspace/größe.txt');
    expect(progress).toEqual([5n, 5n]);
    expect(peer.methods()).toEqual(['data.upload.pass']);
    const [part, more]: readonly SentPart[] = peer.parts;
    expect(more).toBeUndefined();
    if (part === undefined) {
        throw new Error('No request arrived');
    }
    const { pass, ...head } = part.head;
    expect(head).toEqual({
        target: { create: 'draft' },
        requestId: 'original',
        filename: 'größe.txt',
        byteLength: '5',
        offset: '0',
    });
    expect(Buffer.from(part.bytes).toString()).toBe('hello');
    expect(part.request.method).toBe('POST');
    expect(part.request.url).toBe('/v1/uploads');
    for (const name of ['content-type', 'authorization', 'cookie']) {
        expect(part.request.headers[name]).toBeUndefined();
    }
    expect(JSON.stringify(part.request.headers)).not.toContain(pass);
});

it('sends an empty file as a head without bytes', async (): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    expect((await upload(new Blob([]))).byteLength).toBe('0');
    expect(peer.parts.map((part: SentPart): number => part.bytes.length)).toEqual([0]);
});

it('sends a large file in parallel requests and takes the file from the one that completes it', async (): Promise<void> => {
    const bytes: Uint8Array<ArrayBuffer> = patterned(largeBytes);
    const received: Uint8Array = new Uint8Array(largeBytes);
    const held: [SentPart, ServerResponse][] = [];
    let stored: number = 0;
    /** Answers only when four requests are open at once, so a sequential client never ends. */
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        held.push([part, response]);
        if (held.length < 4) {
            return;
        }
        for (const [one, open] of held) {
            received.set(one.bytes, Number(one.head.offset));
            stored += one.bytes.length;
            accept(
                open,
                stored === largeBytes
                    ? { state: 'ready', file: storedFile(one.head) }
                    : { state: 'receiving', offset: '0' },
            );
        }
    };
    const progress: bigint[] = [];
    const file: ConversationDataFile = await peer.client.uploadData(
        new Blob([bytes]),
        'source.bin',
        {
            target: intoChat,
            requestId: 'original',
            onProgress: (uploaded: bigint): void => {
                progress.push(uploaded);
            },
        },
    );
    expect(file.state).toBe('complete');
    expect(Buffer.compare(received, bytes)).toBe(0);
    expect(peer.offsets()).toEqual(
        [0, 1, 2, 3].map((one: number): number => one * DATA_UPLOAD.partBytes),
    );
    expect(progress).toHaveLength(4);
    expect(progress.at(-1)).toBe(BigInt(largeBytes));
    expect(peer.methods()).toEqual(['data.upload.pass']);
});

it('skips what the gateway holds from an earlier try', async (): Promise<void> => {
    const parts: number = 8;
    const size: number = parts * DATA_UPLOAD.partBytes;
    const piece: Uint8Array<ArrayBuffer> = new Uint8Array(DATA_UPLOAD.partBytes);
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        const last: boolean = Number(part.head.offset) === size - DATA_UPLOAD.partBytes;
        accept(
            response,
            last
                ? { state: 'ready', file: storedFile(part.head) }
                : { state: 'receiving', offset: String(size - DATA_UPLOAD.partBytes) },
        );
    };
    await upload(new Blob(Array.from({ length: parts }, (): Uint8Array<ArrayBuffer> => piece)));
    expect(peer.offsets()).toEqual(
        [0, 1, 2, 3, 7].map((one: number): number => one * DATA_UPLOAD.partBytes),
    );
});

it('continues from the named offset when the gateway lost bytes it had acknowledged', async (): Promise<void> => {
    let requests: number = 0;
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        requests += 1;
        accept(
            response,
            requests === 1
                ? { state: 'receiving', offset: '4' }
                : { state: 'ready', file: storedFile(part.head) },
        );
    };
    await upload(new Blob(['0123456789']));
    expect(peer.offsets()).toEqual([0, 4]);
    expect(Buffer.from(peer.parts[1]?.bytes ?? []).toString()).toBe('456789');
});

it.each([
    ['the connection breaks', (response: ServerResponse): void => void response.socket?.destroy()],
    [
        'an overloaded proxy answers',
        (response: ServerResponse): void =>
            void response.writeHead(503, { 'retry-after': '0' }).end('busy'),
    ],
    [
        'an edge reports a broken origin',
        (response: ServerResponse): void =>
            void response.writeHead(520, { 'content-type': 'text/html' }).end('<html></html>'),
    ],
    [
        'the gateway marks its refusal retryable',
        (response: ServerResponse): void =>
            refuse(response, 502, { code: 'network', message: 'try again', retryable: true }),
    ],
])('sends the same request again when %s', async (_name, fail): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (peer.parts.length === 1) {
            fail(response);
        } else {
            accept(response, { state: 'ready', file: storedFile(part.head) });
        }
    };
    await upload(new Blob(['same']));
    expect(peer.parts).toHaveLength(2);
    expect(peer.parts[1]?.head).toEqual(peer.parts[0]?.head);
    expect(peer.methods()).toEqual(['data.upload.pass']);
});

it('sends 200 files a few at a time and says which of them wait', async (): Promise<void> => {
    const full: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    let open: number = 0;
    let most: number = 0;
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        open += 1;
        most = Math.max(most, open);
        if (open === DataUploadQueue.places) {
            full.resolve(undefined);
        }
        void full.promise.then((): void => {
            open -= 1;
            accept(response, { state: 'ready', file: storedFile(part.head) });
        });
    };
    const waiting: Set<number> = new Set();
    const waited: Set<number> = new Set();
    await Promise.all(
        Array.from({ length: 200 }, (_: unknown, index: number): Promise<ConversationDataFile> =>
            peer.client.uploadData(new Blob([String(index)]), 'source.bin', {
                target: intoChat,
                requestId: `file-${String(index)}`,
                onWaiting: (now: boolean): void => {
                    waited.add(index);
                    waiting[now ? 'add' : 'delete'](index);
                },
            }),
        ),
    );
    expect(most).toBe(DataUploadQueue.places);
    expect(peer.parts.map((part: SentPart): string => part.head.requestId)).toHaveLength(200);
    expect(waited.size).toBe(200 - DataUploadQueue.places);
    expect(waiting.size).toBe(0);
});

it('gives up the turn of a file that is removed while it waits', async (): Promise<void> => {
    const held: [SentPart, ServerResponse][] = [];
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        held.push([part, response]);
    };
    const send = (name: string, signal?: AbortSignal): Promise<ConversationDataFile> =>
        peer.client.uploadData(new Blob([name]), 'source.bin', {
            target: intoChat,
            requestId: name,
            ...(signal === undefined ? {} : { signal }),
        });
    const first: Promise<ConversationDataFile>[] = Array.from(
        { length: DataUploadQueue.places },
        (_: unknown, index: number): Promise<ConversationDataFile> => send(`file-${String(index)}`),
    );
    const removed: AbortController = new AbortController();
    const failed: Promise<DataUploadFailure> = failedUpload(send('removed', removed.signal));
    const last: Promise<ConversationDataFile> = send('last');
    await expect.poll((): number => held.length).toBe(DataUploadQueue.places);
    removed.abort(new Error('removed'));
    expect((await failed).cause).toBe(removed.signal.reason);
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    for (const [part, response] of held) {
        accept(response, { state: 'ready', file: storedFile(part.head) });
    }
    await Promise.all([...first, last]);
    expect(peer.parts.map((part: SentPart): string => part.head.requestId)).not.toContain(
        'removed',
    );
});

it('waits for a place while other uploads of the account take all of them', async (): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (peer.parts.length <= 7) {
            response.setHeader('retry-after', '0');
            refuse(response, 429, { code: 'rate-limit', message: 'shortly', retryable: true });
        } else {
            accept(response, { state: 'ready', file: storedFile(part.head) });
        }
    };
    await upload(new Blob(['same']));
    expect(peer.parts).toHaveLength(8);
});

it('says why a file was refused and neither repeats nor withdraws it', async (): Promise<void> => {
    peer.answer = (_part: SentPart, response: ServerResponse): void =>
        refuse(response, 500, {
            code: 'internal',
            message: 'The disk of this computer is full',
            retryable: false,
        });
    const failure: DataUploadFailure = await failedUpload(upload(new Blob(['same'])));
    expect(failure.message).toBe('The disk of this computer is full');
    expect(failure.original).toEqual({
        target: intoChat,
        requestId: 'original',
        filename: 'source.bin',
        byteLength: '4',
    });
    expect(peer.parts).toHaveLength(1);
    expect(peer.methods()).toEqual(['data.upload.pass']);
});

it('asks for one new pass for all requests whose pass was refused', async (): Promise<void> => {
    let stored: number = 0;
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (part.head.pass.startsWith('pass-1-')) {
            refuse(response, 401, { code: 'auth', message: 'expired', retryable: false });
            return;
        }
        stored += part.bytes.length;
        accept(
            response,
            stored === largeBytes
                ? { state: 'ready', file: storedFile(part.head) }
                : { state: 'receiving', offset: '0' },
        );
    };
    await upload(new Blob([new Uint8Array(largeBytes)]));
    expect(peer.methods()).toEqual(['data.upload.pass', 'data.upload.pass']);
});

it('ends when the new pass is refused as well', async (): Promise<void> => {
    peer.answer = (_part: SentPart, response: ServerResponse): void =>
        refuse(response, 401, { code: 'auth', message: 'sign in again', retryable: false });
    expect((await failedUpload(upload(new Blob(['same'])))).message).toBe('sign in again');
    expect(peer.parts).toHaveLength(2);
});

it('shares a prepared pass and replaces it before it expires', async (): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    peer.passMs = 30_000;
    await peer.client.prepareUploads();
    expect(peer.opened).toBe(1);
    peer.passMs = 1_800_000;
    await Promise.all([upload(new Blob(['a'])), upload(new Blob(['b']))]);
    await upload(new Blob(['c']));
    expect(peer.methods()).toEqual(['data.upload.pass', 'data.upload.pass']);
});

it('hands the choices over when the person has to choose a destination', async (): Promise<void> => {
    if (!('context' in intoChat)) {
        throw new Error('The fixture names an existing chat');
    }
    const target: DataUploadTarget = {
        context: intoChat.context,
        kind: 'unselected',
    };
    peer.answer = (_part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'choose-target', target });
    const asked: unknown = await upload(new Blob(['same'])).catch(
        (error: unknown): unknown => error,
    );
    expect(asked).toBeInstanceOf(DataUploadTargetRequired);
    expect(asked).toMatchObject({ target });
    expect(peer.methods()).toEqual(['data.upload.pass']);
});

it.each([
    ['another name', { filename: 'other.bin' }],
    ['another size', { byteLength: '9', offset: '9' }],
])('refuses a file with %s', async (_name, other): Promise<void> => {
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: { ...storedFile(part.head), ...other } });
    expect((await failedUpload(upload(new Blob(['same'])))).message).toBe(
        'The gateway answered the upload with something else',
    );
});

it('stops its requests and withdraws the file by its request when the person removes it', async (): Promise<void> => {
    const removed: AbortController = new AbortController();
    peer.answer = (): void => removed.abort(new Error('removed'));
    const failure: DataUploadFailure = await failedUpload(
        peer.client.uploadData(new Blob(['same']), 'source.bin', {
            target: intoChat,
            requestId: 'original',
            signal: removed.signal,
        }),
    );
    expect(failure.cause).toBe(removed.signal.reason);
    expect(peer.methods()).toEqual(['data.upload.pass', 'data.upload.cancel']);
    expect(peer.gateway.requests.at(-1)?.params).toEqual({ requestId: 'original' });
    expect(peer.client.connected).toBe(true);
});
