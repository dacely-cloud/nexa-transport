import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { type ReceivedTranscript } from '../src/networking/ClientEvents.js';
import type { VoiceCompanionView } from 'nexa-protocol/voice/VoiceCompanionTypes.js';
import { EventName, type VoiceEvent } from '../src/protocol/Events.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import { TestGateway, type Request } from './Support.js';

describe('streaming voice transcription', (): void => {
    it('starts a call, routes revisions and final text, sends PCM, and stops it', async (): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'voice.start') {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: { callId: 'call', sampleRate: 24000, frameBytes: 3840 },
                    }),
                );
                for (const [index, kind] of ['interim', 'interim', 'heard'].entries()) {
                    socket.send(
                        JSON.stringify({
                            event: 'voice.event',
                            seq: index + 2,
                            data: {
                                callId: 'call',
                                kind,
                                text: ['hel', 'hello', 'hello there'][index],
                            },
                        }),
                    );
                }
            } else {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
            }
        };
        const client: NexaClient = await NexaClient.connect({ url: await gateway.url() });
        try {
            const received: ReceivedTranscript[] = [];
            const final: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
            const detach: () => void = client.onTranscript((event: ReceivedTranscript): void => {
                received.push(event);
                if (event.final) {
                    final.resolve(undefined);
                }
            });
            const call = await client.startVoice();
            await final.promise;
            expect(received).toEqual([
                { callId: 'call', text: 'hel', final: false },
                { callId: 'call', text: 'hello', final: false },
                { callId: 'call', text: 'hello there', final: true },
            ]);
            await client.sendAudio(call.callId, new Uint8Array(call.frameBytes));
            await client.stopVoice(call.callId);
            detach();
            expect(gateway.requests.at(-1)?.method).toBe(Method.VoiceStop);
        } finally {
            client.close();
            await gateway.close();
        }
    });

    it('opens a transcription-only call without choosing a language and keeps the final words sent before stop', async (): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'voice.stop') {
                socket.send(
                    JSON.stringify({
                        event: 'voice.event',
                        seq: 2,
                        data: {
                            callId: 'dictation',
                            kind: 'heard',
                            text: 'Bonjour, il fait beau.',
                        },
                    }),
                );
            }
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result:
                        request.method === 'voice.transcribe'
                            ? { callId: 'dictation', sampleRate: 16000, frameBytes: 640 }
                            : { ok: true },
                }),
            );
        };
        const client: NexaClient = await NexaClient.connect({ url: await gateway.url() });
        try {
            const received: ReceivedTranscript[] = [];
            client.onTranscript((event: ReceivedTranscript): void => {
                received.push(event);
            });
            const call = await client.startTranscription();
            await client.stopVoice(call.callId);
            expect(
                gateway.requests.find(
                    (request: Request): boolean => request.method === Method.VoiceTranscribe,
                )?.params,
            ).toEqual({});
            expect(received).toEqual([
                { callId: 'dictation', text: 'Bonjour, il fait beau.', final: true },
            ]);
        } finally {
            client.close();
            await gateway.close();
        }
    });

    it('runs a companion call and delivers its interface events', async (): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        gateway.handler = (socket: WebSocket, request: Request): void => {
            const started: boolean = request.method === 'voice.companion.start';
            if (started) {
                const action = { kind: 'navigate', page: 'usage' };
                for (const [index, data] of [
                    { kind: 'state', state: 'speaking' },
                    { kind: 'action', id: 'one', action },
                    { kind: 'interrupted', id: 'cut' },
                ].entries()) {
                    socket.send(
                        JSON.stringify({
                            event: 'voice.event',
                            seq: index + 2,
                            data: { callId: 'companion', ...data },
                        }),
                    );
                }
            }
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: started
                        ? { callId: 'companion', sampleRate: 24000, frameBytes: 960 }
                        : { ok: true },
                }),
            );
        };
        const client: NexaClient = await NexaClient.connect({ url: await gateway.url() });
        try {
            const kinds: string[] = [];
            client.on(EventName.VoiceEvent, (event: VoiceEvent): void => {
                kinds.push(event.kind);
            });
            const view: VoiceCompanionView = {
                surface: 'web',
                form: 'phone',
                page: 'chat',
                pages: [{ id: 'usage', title: 'Usage' }],
                actions: ['navigate'],
            };
            const { callId } = await client.startVoiceCompanion({ mode: 'call', view });
            await client.updateVoiceCompanion({ callId, view, mode: 'watch' });
            await client.interruptVoiceCompanion({ callId, interruptionId: 'cut', playedMs: 640 });
            await client.resolveVoiceAction({ callId, actionId: 'one', ok: true });
            expect(kinds).toEqual(['state', 'action', 'interrupted']);
            expect(
                gateway.requests
                    .map((request: Request): string => request.method)
                    .filter((method: string): boolean => method.startsWith('voice.')),
            ).toEqual([
                Method.VoiceCompanionStart,
                Method.VoiceCompanionView,
                Method.VoiceCompanionInterrupt,
                Method.VoiceCompanionResult,
            ]);
        } finally {
            client.close();
            await gateway.close();
        }
    });
});
