// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

// Opt-in integration check. This creates a chat and stores one WAV on a disposable local gateway.
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { NexaClient } from '../dist/nexa-transport.js';
import { NexaMedia } from '../dist/media.js';

const {
    NEXA_VOICE_TEST_URL: url,
    NEXA_VOICE_TEST_KEY: apiKey,
    NERVA_ASR_EXPECT: expected,
} = process.env;
const file = process.argv[2];
assert.ok(url && apiKey && expected && file, 'Set test URL, test key, expected text and WAV path.');
const endpoint = new URL(url);
assert.ok(endpoint.protocol === 'ws:' && endpoint.hostname === '127.0.0.1');
assert.ok((await stat(file)).size <= 1_920_044);
const wav = await readFile(file);
const options = {
    url,
    apiKey,
    reconnect: false,
    client: { id: 'nerva-ui', version: '1.2.0', platform: 'web', acceptsAttachments: true },
};
let client = await NexaClient.connect(options);
try {
    assert.ok(client.hello.features.binaryMedia && client.supportsSessionHistory);
    const turn = client.stream(
        {
            conversationId: crypto.randomUUID(),
            message: '',
            attachments: [NexaMedia.voiceNote(wav)],
        },
        { turnTimeoutMs: 60_000 },
    );
    const accepted = await turn.accepted;
    const note = NexaMedia.readVoiceNote(accepted);
    assert.ok(note && accepted.sessionKey);
    assert.equal(note.byteLength, wav.length);
    assert.equal(note.transcript, expected);
    await turn.result;

    client.close();
    client = await NexaClient.connect(options);
    const records = await client.readHistory(accepted.sessionKey);
    const input = records.find(
        (record) => record.kind === 'input' && record.id === accepted.inputId,
    );
    assert.ok(input);
    assert.deepEqual(NexaMedia.readVoiceNote(input.data), note);
    const playback = await client.downloadSessionFile(
        accepted.sessionKey,
        note.attachmentId,
        AbortSignal.timeout(30_000),
    );
    assert.equal(playback.mimeType, 'audio/wav');
    assert.ok(wav.equals(playback.data));
    console.log(`Verified transcript, history and lossless playback for ${note.durationMs} ms.`);
} finally {
    client.close();
}
