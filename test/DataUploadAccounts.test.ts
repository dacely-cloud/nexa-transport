// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ServerResponse } from 'node:http';
import { afterEach, expect, it, vi, type MockInstance } from 'vitest';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import type { DataUploadFailure } from '../src/networking/DataUploadFailure.js';
import {
    accept,
    failedUpload,
    refuse,
    storedFile,
    UploadPeer,
    type SentPart,
} from './support/UploadWireFixture.js';

let peer: UploadPeer;

afterEach(async (): Promise<void> => {
    await peer.close();
});

/** Uploads a file as the first one of a new conversation. */
function upload(source: Blob, requestId: string): Promise<ConversationDataFile> {
    return peer.client.uploadData(source, 'source.bin', {
        target: { create: 'chat-of-' + requestId },
        requestId,
    });
}

/** The connection, counted from one, whose pass a request brought. */
function passNumber(part: SentPart): string {
    return part.head.pass.slice(0, 'pass-1-'.length);
}

it('sends a file under the account that is signed in when it starts', async (): Promise<void> => {
    peer = await UploadPeer.signingInAs(['alice', 'bob']);
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    await upload(new Blob(['a']), 'first');
    await peer.signInAgain();
    expect(peer.client.hello.auth.principalId).toBe('bob');
    await upload(new Blob(['b']), 'second');
    expect(peer.parts.map(passNumber)).toEqual(['pass-1-', 'pass-2-']);
});

it('continues a file of the same account after a reconnect', async (): Promise<void> => {
    peer = await UploadPeer.signingInAs(['alice', 'alice']);
    const first: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (passNumber(part) === 'pass-1-') {
            first.resolve(undefined);
            void restored.promise.then((): void =>
                refuse(response, 401, { code: 'auth', message: 'expired', retryable: false }),
            );
        } else {
            accept(response, { state: 'ready', file: storedFile(part.head) });
        }
    };
    const restored: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    const sending: Promise<ConversationDataFile> = upload(new Blob(['a']), 'same');
    await first.promise;
    await peer.signInAgain();
    restored.resolve(undefined);
    expect((await sending).state).toBe('complete');
    expect(peer.parts.map(passNumber)).toEqual(['pass-1-', 'pass-2-']);
});

it('waits for a gateway that is away for longer than its tries last, then sends every file', async (): Promise<void> => {
    let back: PromiseWithResolvers<undefined> | null = null;
    peer = await UploadPeer.signingInAs(
        ['alice', 'alice'],
        (): Promise<undefined> => back?.promise ?? Promise.resolve(undefined),
    );
    const cut: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    const open: ServerResponse[] = [];
    peer.answer = (_part: SentPart, response: ServerResponse): void => {
        open.push(response);
        if (back !== null || open.length === 16) {
            back ??= Promise.withResolvers<undefined>();
            peer.gateway.disconnect();
            open.splice(0).forEach((one: ServerResponse): unknown => one.destroy());
            cut.resolve(undefined);
        }
    };
    const waiting: Set<number> = new Set();
    const sending: Promise<ConversationDataFile[]> = Promise.all(
        Array.from({ length: 40 }, (_: unknown, index: number): Promise<ConversationDataFile> =>
            peer.client.uploadData(new Blob([String(index)]), 'source.bin', {
                target: { create: 'chat' },
                requestId: 'file-' + String(index),
                onWaiting: (waits: boolean): void => {
                    if (waits) {
                        waiting.add(index);
                    } else {
                        waiting.delete(index);
                    }
                },
            }),
        ),
    );
    await cut.promise;
    await expect.poll((): number => waiting.size, { timeout: 5000 }).toBe(40);
    const sent: number = peer.parts.length;
    await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 6000);
    });
    expect(peer.parts).toHaveLength(sent);
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (passNumber(part) === 'pass-1-') {
            refuse(response, 401, { code: 'auth', message: 'unknown', retryable: false });
        } else {
            accept(response, { state: 'ready', file: storedFile(part.head) });
        }
    };
    (back as PromiseWithResolvers<undefined> | null)?.resolve(undefined);
    expect(await sending).toHaveLength(40);
}, 30_000);

it('waits when a file starts while the connection closes and has not reported its end', async (): Promise<void> => {
    peer = await UploadPeer.signingInAs(['alice', 'alice']);
    peer.answer = (part: SentPart, response: ServerResponse): void =>
        accept(response, { state: 'ready', file: storedFile(part.head) });
    const closing: MockInstance = vi
        .spyOn(WebSocket.prototype, 'readyState', 'get')
        .mockReturnValue(WebSocket.CLOSING);
    const sending: Promise<ConversationDataFile> = peer.client.uploadData(
        new Blob(['bytes']),
        'source.bin',
        { target: { create: 'chat' }, requestId: 'late' },
    );
    expect(peer.client.reconnecting).toBe(true);
    await Promise.resolve();
    closing.mockRestore();
    await peer.signInAgain();
    expect((await sending).filename).toBe('source.bin');
    expect(peer.parts.map(passNumber)).toEqual(['pass-1-']);
});

it('never lets a file that is under way end in the chat of the account that signed in meanwhile', async (): Promise<void> => {
    peer = await UploadPeer.signingInAs(['alice', 'bob']);
    const bytes: number = 6 * DATA_UPLOAD.partBytes;
    const under: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    const changed: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
    let signedOut: boolean = false;
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (peer.parts.length === DATA_UPLOAD.parallelParts) {
            under.resolve(undefined);
        }
        void changed.promise.then((): void => {
            if (signedOut) {
                refuse(response, 401, { code: 'auth', message: 'expired', retryable: false });
            } else {
                accept(response, { state: 'receiving', offset: '0' });
                signedOut = peer.parts.length > DATA_UPLOAD.parallelParts;
            }
        });
        expect(part.head.requestId).toBe('large');
    };
    const failing: Promise<DataUploadFailure> = failedUpload(
        upload(new Blob([new Uint8Array(bytes)]), 'large'),
    );
    await under.promise;
    await peer.signInAgain();
    await peer.client.prepareUploads();
    changed.resolve(undefined);
    expect((await failing).message).toContain('Another account has signed in');
    expect(peer.parts.length).toBeGreaterThan(DATA_UPLOAD.parallelParts);
    expect(new Set(peer.parts.map(passNumber))).toEqual(new Set(['pass-1-']));
});

it('brings 200 files dropped at once through on one pass, however few the gateway takes at a time', async (): Promise<void> => {
    peer = await UploadPeer.open();
    let open: number = 0;
    let refused: number = 0;
    peer.answer = (part: SentPart, response: ServerResponse): void => {
        if (open >= 8) {
            refused += 1;
            response.setHeader('retry-after', '0');
            refuse(response, 429, { code: 'rate-limit', message: 'shortly', retryable: true });
            return;
        }
        open += 1;
        setTimeout((): void => {
            open -= 1;
            accept(response, { state: 'ready', file: storedFile(part.head) });
        }, 5);
    };
    const files: readonly ConversationDataFile[] = await Promise.all(
        Array.from({ length: 200 }, (_: unknown, index: number): Promise<ConversationDataFile> =>
            upload(new Blob([String(index)]), 'file-' + String(index)),
        ),
    );
    expect(files).toHaveLength(200);
    expect(refused).toBeGreaterThan(0);
    expect(peer.methods()).toEqual(['data.upload.pass']);
});
