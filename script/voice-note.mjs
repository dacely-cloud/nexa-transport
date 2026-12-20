// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

// Run after npm run build. This measures client-side framing only. No socket or file writes.
import assert from 'node:assert/strict';
import { BinaryEnvelope } from 'nexa-protocol/media/BinaryEnvelope.js';
import { NexaMedia } from '../dist/media.js';

function recording(seconds) {
    const wav = Buffer.alloc(44 + 64_000 * seconds);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(3, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24);
    wav.writeUInt32LE(64_000, 28);
    wav.writeUInt16LE(4, 32);
    wav.writeUInt16LE(32, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    for (let i = 44; i < wav.length; i += 4) wav.writeFloatLE(Math.sin((i - 44) / 32), i);
    return wav;
}

for (const seconds of [5, 30]) {
    const original = recording(seconds);
    for (const mode of ['portable', 'default']) {
        const wav = original.subarray();
        if (mode === 'portable') Object.defineProperty(wav, 'toBase64', { value: undefined });
        const samples = [];
        for (let i = 0; i < 35; i++) {
            const start = performance.now();
            const attachment = NexaMedia.voiceNote(wav);
            const frame = BinaryEnvelope.encodeValue({
                v: 2,
                id: '1',
                method: 'agent.stream',
                params: { streamId: 'test', message: '', attachments: [attachment] },
            });
            const elapsed = performance.now() - start;
            assert.ok(original.equals(frame.subarray(-original.length)));
            if (i >= 5) samples.push(elapsed);
        }
        samples.sort((a, b) => a - b);
        console.log(
            `${seconds}s ${mode} framing in ms, n=${samples.length} p50=${samples[14].toFixed(3)} p95=${samples[28].toFixed(3)}`,
        );
    }
}
