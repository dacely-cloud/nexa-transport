# Streaming voice transcripts

Nexa Transport carries microphone PCM and ASR transcripts through the authenticated Nexa gateway. Configure Nexa's `voice.transcriptionProvider` as `nerva` and enable the checkpoint on Nerva with `--asr-model PATH`. Browsers do not connect directly to Nerva or receive its credentials.

```ts
import type { ReceivedTranscript } from 'nexa-transport';
import type { ResultOf } from 'nexa-protocol/gateway/ProtocolTypes.js';

declare function renderTranscript(callId: string, text: string, final: boolean): void;
declare const frame: Uint8Array<ArrayBuffer>;

const unsubscribe: () => void = client.onTranscript((event: ReceivedTranscript): void => {
    // Replace the current hypothesis when final is false.
    // Append the settled utterance and clear the hypothesis when final is true.
    renderTranscript(event.callId, event.text, event.final);
});
const call: ResultOf<typeof Method.VoiceStart> = await client.startVoice();
// Capture/downmix/resample microphone audio to call.sampleRate mono PCM16.
await client.sendAudio(call.callId, frame);
await client.stopVoice(call.callId);
unsubscribe();
```

`startVoice()` returns `callId`, `sampleRate`, and `frameBytes`. Keep microphone queues bounded and await `sendAudio` admission. `onTranscript` maps `voice.event` kinds `interim` and `heard` to replaceable and finalized caller text. It excludes assistant speech and status events. Subscribe before opening the call so early revisions are observed. To receive those other events, use `client.on(EventName.VoiceEvent, listener)`.

The SDK validates the new `interim` event at the gateway boundary. A disconnect does not replay microphone frames; reopen a call instead. `stopVoice` ends the call and cancels its remaining work, so wait for a final transcript before stopping if its last utterance must be retained.

## Dictation

`startTranscription()` opens a call that only transcribes. It returns the same `callId`, `sampleRate` and `frameBytes`, uses the same `sendAudio` and `onTranscript`, and never starts an agent turn or a spoken reply. The recognizer detects the language, so there is no language option. Send whole multiples of `frameBytes`. `stopVoice` resolves after the last final transcript has been delivered, so nothing needs to wait before stopping. Check `client.hello.features.methods` for `Method.VoiceTranscribe` when the gateway may be older.

## Voice companion

`startVoiceCompanion({ mode, view, conversationId? })` opens a spoken conversation with a small agent that prompts Nexa or Maestro for the user, watches that work and acts in your interface. Check `client.hello.features.voiceCompanion` first. Subscribe to `EventName.VoiceEvent` and `onAudio` before starting, send the microphone continuously with `sendAudio`, and enable echo cancellation in the capture.

- `view` lists exactly the pages and actions your interface can perform. Call `updateVoiceCompanion` when the page, open chat, mode or microphone state changes; the call continues.
- `state` reports `listening`, `hearing`, `thinking` or `speaking`.
- `interrupted` means drop queued audio at once. When it has an `id`, answer with `interruptVoiceCompanion({ callId, interruptionId, playedMs })`, where `playedMs` is the companion audio played since the last `speaking` state.
- `action` asks for one interface action. Perform it and answer with `resolveVoiceAction({ callId, actionId, ok, detail })`.
- `prompted` names the chat, run and exact text the companion sent as the user. Attach to the run to show it.

`interruptVoiceCompanion({ callId, playedMs })` without an id stops the current speech. `stopVoice(callId)` ends the call; delegated work continues.

## Saved chat voice notes

Use `NexaMedia.voiceNote` with a mono 16 kHz float32 WAV, a 44-byte header, and normalized samples in the range [-1, 1]. Accepted durations run from 20 ms to 10 minutes. Send it as the only attachment with an empty message. The SDK sends the original bytes over negotiated binary media. The server keeps the recording in the owning session and uses the final transcript as the user message. The default voice request deadline allows 15 minutes for upload and transcription.

```ts
import type { TurnStream } from 'nexa-transport/stream';
import type { VoiceNote } from 'nexa-transport/media';

declare const wav: Uint8Array;
const turn: TurnStream = client.stream({
    message: '',
    attachments: [NexaMedia.voiceNote(wav)],
});
const note: VoiceNote | null = NexaMedia.readVoiceNote(await turn.accepted);
if (note !== null) {
    console.log(note.durationMs, note.waveform, note.transcript);
}
await turn.result;
```

`readVoiceNote` also accepts `session.message` data and saved input records' `data`. It returns `null` on ordinary messages and throws on invalid voice metadata. The 64 waveform peaks support rendering before playback. On play, call `client.downloadSessionFile(sessionId, note.attachmentId)` and use the returned WAV bytes. Nerva uses clean transcription by default. Set `--asr-transcript-mode verbatim` on the engine to preserve hesitations and repeated words. Render the transcript as returned.

### Local verification

After `npm run build`, `node script/voice-note.mjs` benchmarks client framing for 5 s and 30 s clips without a server. It checks the packed bytes on every iteration.

To test a disposable Nexa gateway backed by Nerva and session storage, set `NEXA_VOICE_TEST_URL` to its `ws://127.0.0.1` address, `NEXA_VOICE_TEST_KEY` to its test credential, and `NERVA_ASR_EXPECT` to the exact expected transcript. Run `node script/check-voice-gateway.mjs recording.wav` with a recording in the format above. This creates a new conversation and saves the clip. It reconnects to check the history entry and compares the downloaded file byte for byte with the original.
