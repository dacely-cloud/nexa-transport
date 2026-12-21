// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { BinaryMedia } from 'nexa-protocol/media/BinaryMedia.js';
import { BinaryChunks } from 'nexa-protocol/media/BinaryChunks.js';
import { NexaMedia, type VoiceNote } from '../src/media/Media.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { HistoryRecordDecoder } from '../src/networking/HistoryRecordDecoder.js';
import { hello, result, TestGateway, type Request } from './Support.js';

/** Intentionally unaligned view to catch encoders that copy the entire backing buffer. */
function recording(samples: number): Buffer {
    const bytes: Buffer = Buffer.alloc(46 + samples * 4).subarray(1, -1);
    bytes.write('RIFF');
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(3, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(16_000, 24);
    bytes.writeUInt32LE(64_000, 28);
    bytes.writeUInt16LE(4, 32);
    bytes.writeUInt16LE(32, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(bytes.length - 44, 40);
    bytes.writeFloatLE(-0.123456, 44);
    bytes.writeFloatLE(0.998, bytes.length - 4);
    return bytes;
}

const receipt: VoiceNote = {
    attachmentId: '3a888c94-b291-4cf4-8209-0666bd060e5e',
    byteLength: 1_984_044,
    durationMs: 31_000,
    waveform: Array.from({ length: 64 }, (_: unknown, i: number): number => i / 64),
    transcript: 'Eh, uhm, I I mean yes.',
};

describe('chat voice notes', (): void => {
    it('preserves float samples over binary upload, acceptance, history and on-demand playback', async (): Promise<void> => {
        const wav: Buffer = recording(31 * 16_000);
        const gateway: TestGateway = new TestGateway({
            ...hello,
            features: { ...hello.features, binaryMedia: true },
            policy: { ...hello.policy, maxPayloadBytes: 65_536 },
        });
        const sessionId: string = 'saved';
        const data = {
            role: 'user',
            sessionId,
            at: 1,
            text: receipt.transcript,
            principalId: 'test',
            voiceNote: receipt,
        };
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'agent.stream') {
                const streamId = request.params['streamId'];
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: {
                            streamId,
                            runId: 'run',
                            sessionKey: sessionId,
                            voiceNote: receipt,
                        },
                    }),
                );
                socket.send(JSON.stringify({ event: 'session.message', seq: 2, data }));
                socket.send(
                    JSON.stringify({
                        event: 'turn.end',
                        seq: 3,
                        data: { streamId, ok: true, result },
                    }),
                );
                return;
            }
            if (request.method === 'sessions.download') {
                const frame = BinaryMedia.encode(
                    {
                        id: receipt.attachmentId,
                        filename: 'voice-note.wav',
                        mimeType: 'audio/wav',
                        byteLength: wav.byteLength,
                    },
                    wav,
                    undefined,
                    sessionId,
                );
                for (const chunk of BinaryChunks.split(frame)) {
                    socket.send(chunk);
                }
            }
            socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
        };
        const client: NexaClient = await NexaClient.connect({ url: await gateway.url() });
        try {
            const notes: (VoiceNote | null)[] = [];
            client.on('session.message', (event): void => {
                notes.push(NexaMedia.readVoiceNote(event));
            });
            const stream = client.stream({ message: '', attachments: [NexaMedia.voiceNote(wav)] });
            const accepted = await stream.accepted;
            expect(NexaMedia.readVoiceNote(accepted)).toEqual(receipt);
            await stream.result;
            expect(gateway.requests[1]?.params).toMatchObject({
                message: '',
                attachments: [
                    {
                        type: 'document',
                        title: 'voice-note.wav',
                        source: {
                            kind: 'base64',
                            mediaType: 'audio/wav',
                            data: wav.toString('base64'),
                        },
                    },
                ],
            });
            expect(notes).toEqual([receipt]);
            const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
            const [record] = decoder.write(
                JSON.stringify({ id: 'record', at: 1, kind: 'input', data }) + '\n',
            );
            expect(record?.kind === 'input' && NexaMedia.readVoiceNote(record.data)).toEqual(
                receipt,
            );
            const file = await client.downloadSessionFile(sessionId, receipt.attachmentId);
            expect(
                gateway.requests.find((req: Request): boolean => req.method === 'sessions.download')
                    ?.params,
            ).toEqual({ id: sessionId, attachmentId: receipt.attachmentId });
            expect(file.mimeType).toBe('audio/wav');
            expect(wav.equals(file.data)).toBe(true);
        } finally {
            client.close();
            await gateway.close();
        }
    });
    it('rejects unsupported recordings and accepts exact duration bounds', (): void => {
        for (const samples of [320, 480_000, 480_001, 9_600_000]) {
            expect(NexaMedia.voiceNote(recording(samples)).type).toBe('document');
        }
        for (const samples of [319, 9_600_001]) {
            expect(() => NexaMedia.voiceNote(recording(samples))).toThrow(RangeError);
        }
        const wav = recording(320);
        wav.writeUInt16LE(2, 22);
        expect(() => NexaMedia.voiceNote(wav)).toThrow(TypeError);
    });
    it('supports old servers and rejects invalid receipts', (): void => {
        const accepted = { runId: 'run', streamId: 'stream' };
        expect(NexaMedia.readVoiceNote(accepted)).toBeNull();
        const maximum: VoiceNote = { ...receipt, byteLength: 38_400_044, durationMs: 600_000 };
        expect(NexaMedia.readVoiceNote({ ...accepted, voiceNote: maximum })).toEqual(maximum);
        for (const change of [
            { attachmentId: '../file' },
            { durationMs: 99 },
            { byteLength: 64_045 },
            { byteLength: maximum.byteLength + 4, durationMs: maximum.durationMs },
            { transcript: '' },
            { waveform: [2] },
            { waveform: receipt.waveform.map(() => -1) },
        ]) {
            const invalid = { ...accepted, voiceNote: { ...receipt, ...change } };
            expect(() => NexaMedia.readVoiceNote(invalid)).toThrow(TypeError);
        }
    });
    it('keeps legacy browser encoding triplet-aligned at slice boundaries', (): void => {
        for (const size of [8189, 8190, 8191, 16381]) {
            const bytes = Buffer.alloc(size, 191);
            Object.defineProperty(bytes, 'toBase64', { value: undefined });
            expect(NexaMedia.base64(bytes)).toBe(bytes.toString('base64'));
        }
    });
});
