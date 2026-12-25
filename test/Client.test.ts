import { WorkerState, type WorkerStatus } from 'nexa-protocol/agent/WorkerStatusTypes.js';
import { Scope } from 'nexa-protocol/gateway/GatewayScopeTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type {
    ConversationRetryParams,
    ConversationRetryResult,
} from 'nexa-protocol/gateway/ConversationTypes.js';
import type { MaestroPolicyView } from 'nexa-protocol/maestro/MaestroTypes.js';
import type { TokenUsage } from 'nexa-protocol/providers/Types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TransportError, TransportErrorCode } from '../src/networking/TransportError.js';
import type { TurnStream } from '../src/networking/TurnStream.js';
import { hello, result, TestGateway, type Request } from './Support.js';

let gateway: TestGateway | undefined;
let client: NexaClient | undefined;
afterEach(async (): Promise<void> => {
    client?.close();
    await gateway?.close();
    gateway = undefined;
    client = undefined;
});
/** Creates a peer for each lifecycle test. */
async function connect(): Promise<NexaClient> {
    gateway = new TestGateway();
    client = await NexaClient.connect({ url: await gateway.url(), requestTimeoutMs: 100 });
    return client;
}
describe('Nexa websocket lifetimes', (): void => {
    it('says that a reload or a little patience helps when the gateway has another version, and sends nothing', async (): Promise<void> => {
        gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                methods: hello.features.methods.filter(
                    (method: string): boolean => method !== Method.WorkspaceFilesMkdir,
                ),
            },
        });
        client = await NexaClient.connect({ url: await gateway.url(), requestTimeoutMs: 100 });
        await expect(
            client.call(Method.WorkspaceFilesMkdir, { path: 'a', assignment: 'a'.repeat(64) }),
        ).rejects.toThrow('Reload the page or update the app.');
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            'connect',
        ]);
    });
    it('connects when an older gateway advertises the retired Maestro Activity methods', async (): Promise<void> => {
        const retiredMethods: readonly string[] = [
            'maestro.runs.list',
            'maestro.runs.get',
            'maestro.policy.history',
            'maestro.policy.restore',
        ];
        gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                methods: [...hello.features.methods, ...retiredMethods],
                methodScopes: {
                    ...hello.features.methodScopes,
                    'maestro.runs.list': Scope.Read,
                    'maestro.runs.get': Scope.Read,
                    'maestro.policy.history': Scope.Read,
                    'maestro.policy.restore': Scope.Write,
                },
            },
        });
        client = await NexaClient.connect({ url: await gateway.url(), requestTimeoutMs: 100 });
        expect(client.connected).toBe(true);
        for (const method of retiredMethods) {
            expect(client.hello.features.methods).toContain(method);
            expect(Object.values(Method)).not.toContain(method);
        }
        expect(client.hello.features.methods).toContain(Method.MaestroPolicyGet);
        expect(client.hello.features.methods).toContain(Method.MaestroPolicySet);
    });

    it('round-trips the opt-in Nuance Hunter policy preference', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        const peer: TestGateway | undefined = gateway;
        if (peer === undefined) {
            throw new Error('No peer');
        }
        const defaults: MaestroPolicyView = {
            policy: {
                goal: 'best-result',
                roles: { plan: true, build: true, fix: true, review: true },
                width: null,
                models: {
                    disabledProviders: [],
                    disabledModels: [],
                    baseModel: null,
                    leadModel: null,
                },
                environments: { disabled: [] },
                limits: {
                    spending: { enabled: false, taskMicros: null, monthMicros: null },
                    ceiling: { enabled: false, tier: 'mid' },
                    data: { enabled: false, fileProviders: [] },
                    agents: { enabled: false, maxCount: null, maxDepth: null },
                    refusals: 'reroute',
                },
            },
            revision: 0,
            updatedAt: null,
        };
        let saved: MaestroPolicyView = defaults;
        peer.handler = (socket: WebSocket, request: Request): void => {
            let response: MaestroPolicyView = saved;
            if (request.method === 'maestro.policy.set') {
                const policy: MaestroPolicyView['policy'] = {
                    ...defaults.policy,
                    roles: { ...defaults.policy.roles, nuanceResearch: saved.revision !== 0 },
                };
                expect(request.params).toEqual({ policy, revision: saved.revision });
                saved = {
                    policy,
                    revision: saved.revision + 1,
                    updatedAt: '2026-12-07T12:00:00Z',
                };
                response = saved;
            } else if (Object.hasOwn(request.params, 'nuanceResearch')) {
                expect(request.method).toBe(Method.MaestroPolicyGet);
                expect(request.params).toEqual({ nuanceResearch: true });
            } else {
                expect(request.method).toBe(Method.MaestroPolicyGet);
                expect(request.params).toEqual({});
                response = {
                    ...saved,
                    policy: { ...saved.policy, roles: defaults.policy.roles },
                };
            }
            socket.send(JSON.stringify({ id: request.id, ok: true, result: response }));
        };
        const opts = { nuanceResearch: true } as const;
        await expect(connected.call(Method.MaestroPolicyGet, opts)).resolves.toEqual(defaults);
        for (const research of [false, true]) {
            const policy: MaestroPolicyView['policy'] = {
                ...saved.policy,
                roles: { ...saved.policy.roles, nuanceResearch: research },
            };
            expect(
                (
                    await connected.call(Method.MaestroPolicySet, {
                        policy,
                        revision: saved.revision,
                    })
                ).policy.roles.nuanceResearch,
            ).toBe(research);
            const preferred: MaestroPolicyView = await connected.call(
                Method.MaestroPolicyGet,
                opts,
            );
            expect(preferred.policy.roles.nuanceResearch).toBe(research);
            const legacy: MaestroPolicyView = await connected.call(Method.MaestroPolicyGet, {});
            expect(legacy.policy.roles).not.toHaveProperty('nuanceResearch');
        }
    });

    it.each([false, true])(
        'preserves saved-reply routing only on a gateway that supports it (supported=%s)',
        async (supported: boolean): Promise<void> => {
            gateway = new TestGateway({
                ...hello,
                features: {
                    ...hello.features,
                    ...(supported ? { conversationRetryModel: true } : {}),
                },
            });
            client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
            const retry: ConversationRetryParams = {
                id: 'source',
                message: { kind: 'response', key: 'original' },
                mode: 'regenerate',
                requestId: '73e64fa7-3fcb-4d10-a755-2453896c6337',
                targetTimeSeconds: 1800,
            };
            const routed: ConversationRetryParams = {
                ...retry,
                model: { source: 'maestro', provider: 'nerva', model: 'maestro' },
                maestro: { goal: 'balanced', maxTimeSeconds: 2700 },
            };
            if (!supported) {
                const before: number = gateway.requests.length;
                await expect(client.call(Method.SessionsRetry, routed)).rejects.toThrow(
                    'Choosing a model or Maestro goal for a saved reply requires an updated Nexa gateway',
                );
                expect(gateway.requests).toHaveLength(before);
            }
            const response: ConversationRetryResult = {
                session: {
                    id: 'version',
                    userId: 'test',
                    agentId: 'nexa',
                    title: 'Version',
                    participants: [],
                    createdAt: 1,
                    updatedAt: 1,
                    conversationId: null,
                    messageCount: 0,
                    usage: { inputTokens: 0, outputTokens: 0 },
                },
                started: true,
                streamId: retry.requestId,
            };
            const sent: ConversationRetryParams = supported ? routed : retry;
            gateway.handler = (socket: WebSocket, request: Request): void => {
                expect(request.params).toEqual(sent);
                socket.send(JSON.stringify({ id: request.id, ok: true, result: response }));
            };
            await expect(client.call(Method.SessionsRetry, sent)).resolves.toEqual(response);
        },
    );

    it.each([false, true])(
        'rejects unsupported AI completion audits (stream=%s)',
        async (streaming: boolean): Promise<void> => {
            const connected: NexaClient = await connect();
            const before: number = gateway?.requests.length ?? 0;
            const response = streaming
                ? connected.stream({ message: 'Work', modelReview: true }).result
                : connected.call(Method.AgentAsk, { message: 'Work', modelReview: true });
            await expect(response).rejects.toThrow(
                'AI completion review requires an updated Nexa gateway',
            );
            expect(gateway?.requests.length).toBe(before);
        },
    );

    it.each([false, true])(
        'sends both AI review preferences through the socket (stream=%s)',
        async (streaming: boolean): Promise<void> => {
            gateway = new TestGateway({
                ...hello,
                features: { ...hello.features, modelReview: true },
            });
            client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
            for (const modelReview of [true, false]) {
                gateway.handler = (socket: WebSocket, request: Request): void => {
                    expect(request.params['modelReview']).toBe(modelReview);
                    if (streaming) {
                        socket.send(
                            JSON.stringify({
                                id: request.id,
                                ok: true,
                                result: {
                                    streamId: request.params['streamId'],
                                    runId: 'review-run',
                                },
                            }),
                        );
                        socket.send(
                            JSON.stringify({
                                event: 'turn.end',
                                seq: modelReview ? 2 : 3,
                                data: { streamId: request.params['streamId'], ok: true, result },
                            }),
                        );
                    } else {
                        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
                    }
                };
                const answer: AskResult = streaming
                    ? await client.stream({ message: 'Work', modelReview }).result
                    : await client.call(Method.AgentAsk, { message: 'Work', modelReview });
                expect(answer.text).toBe(result.text);
            }
        },
    );

    it('preserves cumulative usage snapshots and cached counts through the turn stream', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        const snapshots: readonly TokenUsage[] = [
            { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 },
            { inputTokens: 250, outputTokens: 20, cachedInputTokens: 160 },
            { inputTokens: 250, outputTokens: 55, cachedInputTokens: 160 },
        ];
        const completed = { ...result, usage: snapshots[2] };
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId: request.params['streamId'], runId: 'usage-run' },
                }),
            );
            for (const [index, usage] of snapshots.entries()) {
                socket.send(
                    JSON.stringify({
                        event: 'turn.event',
                        seq: index + 2,
                        data: {
                            streamId: request.params['streamId'],
                            event: { type: 'usage', usage },
                        },
                    }),
                );
            }
            socket.send(
                JSON.stringify({
                    event: 'turn.end',
                    seq: 5,
                    data: { streamId: request.params['streamId'], ok: true, result: completed },
                }),
            );
        };
        const turn: TurnStream = connected.stream({ message: 'Continue after the tool' });
        const observed: TokenUsage[] = [];
        for await (const event of turn) {
            if (event.type === 'usage') {
                observed.push(event.usage);
            }
        }
        expect(observed).toEqual(snapshots);
        expect((await turn.result).usage).toEqual(snapshots[2]);
    });

    it.each([false, true])(
        'requires JSON reply capability before issuing a formatted request (stream=%s)',
        async (streaming: boolean): Promise<void> => {
            const connected = await connect();
            const count = gateway?.requests.length;
            const reply = streaming
                ? connected.stream({ message: 'Solve', responseFormat: 'json' }).result
                : connected.call(Method.AgentAsk, { message: 'Solve', responseFormat: 'json' });
            await expect(reply).rejects.toThrow('JSON replies require an updated NEXA gateway');
            expect(gateway?.requests.length).toBe(count);
        },
    );

    it.each([false, true])(
        'sends final JSON format without disabling tools when advertised (stream=%s)',
        async (streaming: boolean): Promise<void> => {
            gateway = new TestGateway({
                ...hello,
                features: { ...hello.features, jsonReplies: true },
            });
            client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
            gateway.handler = (socket: WebSocket, request: Request): void => {
                expect(request.params['responseFormat']).toBe('json');
                expect(request.params).not.toHaveProperty('structuredReply');
                expect(request.params).not.toHaveProperty('allowedTools');
                const answer = { ...result, text: '{"code":"print(20)"}' };
                if (streaming) {
                    socket.send(
                        JSON.stringify({
                            id: request.id,
                            ok: true,
                            result: { streamId: request.params['streamId'], runId: 'json-run' },
                        }),
                    );
                    socket.send(
                        JSON.stringify({
                            event: 'turn.end',
                            seq: 2,
                            data: {
                                streamId: request.params['streamId'],
                                ok: true,
                                result: answer,
                            },
                        }),
                    );
                } else {
                    socket.send(JSON.stringify({ id: request.id, ok: true, result: answer }));
                }
            };
            const reply = streaming
                ? await client.stream({ message: 'Solve', responseFormat: 'json' }).result
                : await client.call(Method.AgentAsk, { message: 'Solve', responseFormat: 'json' });
            expect(reply.text).toBe('{"code":"print(20)"}');
        },
    );
    it.each([false, true])(
        'preserves completed submissions and specific unfinished-task reasons (stream=%s)',
        async (streaming: boolean): Promise<void> => {
            const connected: NexaClient = await connect();
            if (gateway === undefined) {
                throw new Error('No peer');
            }
            const submission: string = JSON.stringify({
                script: 'python analyze.py',
                files: [{ path: 'analyze.py', content: 'print(20)' }],
            });
            let sequence: number = 2;
            for (const incompleteReason of [
                undefined,
                'The requested deployment is blocked by missing credentials.',
            ]) {
                const completed: AskResult = {
                    ...result,
                    text: submission,
                    finishReason: 'stop',
                    ...(incompleteReason === undefined ? {} : { incompleteReason }),
                };
                gateway.handler = (socket: WebSocket, request: Request): void => {
                    if (streaming) {
                        socket.send(
                            JSON.stringify({
                                id: request.id,
                                ok: true,
                                result: {
                                    streamId: request.params['streamId'],
                                    runId: 'server-run',
                                },
                            }),
                        );
                        socket.send(
                            JSON.stringify({
                                event: 'turn.end',
                                seq: sequence++,
                                data: {
                                    streamId: request.params['streamId'],
                                    ok: true,
                                    result: completed,
                                },
                            }),
                        );
                    } else {
                        socket.send(
                            JSON.stringify({ id: request.id, ok: true, result: completed }),
                        );
                    }
                };
                const received: AskResult = streaming
                    ? await connected.stream({ message: 'Prepare the tested submission' }).result
                    : await connected.call(Method.AgentAsk, {
                          message: 'Prepare the tested submission',
                      });
                expect(received.text).toBe(submission);
                expect(received.incompleteReason).toBe(incompleteReason);
                expect(received).toEqual(completed);
            }
        },
    );
    it('keeps ordinary planning compatible while refusing selections on an older gateway', async (): Promise<void> => {
        gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                workflowDraftsVersion: 1,
                workflowGraphVersion: 1,
                workflowPlanningVersion: 1,
                methods: hello.features.methods.filter(
                    (method: string): boolean => method !== 'workflows.planning.sources',
                ),
            },
        });
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsWorkflowPlanning).toBe(true);
        expect(client.supportsWorkflowPlanningSources).toBe(false);
        const before: number = gateway.requests.length;
        await expect(
            client.call(Method.WorkflowsPlanningSources, { workflowId: 'draft', after: null }),
        ).rejects.toThrow('updated NEXA gateway');
        await expect(
            client.call(Method.WorkflowsPlanningSend, {
                workflowId: 'draft',
                requestId: 'request',
                baseRevision: '1',
                previousRequestId: null,
                message: 'Make a report',
                document: {
                    details: { name: 'Draft', description: '', tags: [], folder: null },
                    nodes: [],
                    positions: [],
                    edges: [],
                },
                sourceIds: ['workspace:mine'],
            }),
        ).rejects.toThrow('updated NEXA gateway');
        expect(gateway.requests.length).toBe(before);
    });
    it('negotiates graph validation separately from draft storage', async (): Promise<void> => {
        gateway = new TestGateway({
            ...hello,
            features: { ...hello.features, workflowDraftsVersion: 1 },
        });
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsWorkflowDrafts).toBe(true);
        expect(client.supportsWorkflowGraph).toBe(false);
        const before: number = gateway.requests.length;
        await expect(client.call(Method.WorkflowsCatalog, {})).rejects.toThrow(
            'updated NEXA gateway',
        );
        await expect(
            client.call(Method.WorkflowsValidate, { workflowId: 'draft', revision: '1' }),
        ).rejects.toThrow('updated NEXA gateway');
        expect(gateway.requests.length).toBe(before);
    });
    it('requires the runtime version and every run method before sending run commands', async (): Promise<void> => {
        gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                workflowDraftsVersion: 1,
                workflowGraphVersion: 1,
                workflowRunsVersion: 1,
                methods: hello.features.methods.filter(
                    (method: string): boolean => method !== 'workflows.runs.cancel',
                ),
            },
        });
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsWorkflowGraph).toBe(true);
        expect(client.supportsWorkflowRuns).toBe(false);
        const before: number = gateway.requests.length;
        await expect(client.call(Method.WorkflowsRunsRead, { runId: 'test-run' })).rejects.toThrow(
            'updated NEXA gateway',
        );
        expect(gateway.requests.length).toBe(before);
    });
    it('does not send workflow commands without the negotiated draft capability', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        const before: number = gateway?.requests.length ?? 0;
        expect(connected.supportsWorkflowDrafts).toBe(false);
        await expect(
            connected.call(Method.WorkflowsList, { limit: 30, cursor: null }),
        ).rejects.toThrow('updated NEXA gateway');
        expect(gateway?.requests.length).toBe(before);
    });
    it('calls the enum method with typed conversation and media parameters', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(JSON.stringify({ id: request.id, ok: true, result }));
        };
        const answer: AskResult = await connected.call(Method.AgentAsk, {
            message: 'Continue',
            reasoningEffort: 'xhigh',
            conversationId: 'test::main',
            attachments: [{ type: 'text', text: 'Context' }],
        });
        expect(answer.sessionKey).toBe('test::main');
        expect(gateway.requests.at(-1)).toMatchObject({
            method: Method.AgentAsk,
            params: {
                message: 'Continue',
                reasoningEffort: 'xhigh',
                conversationId: 'test::main',
                attachments: [{ type: 'text', text: 'Context' }],
            },
        });
        expect(gateway.requests.at(-1)?.params).not.toHaveProperty('timeoutMs');
        expect(await connected.call(Method.AgentAsk, { message: 'New chat' })).toEqual(result);
    });
    it('preserves individually identified worker status events through websocket validation', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        const worker: WorkerStatus = {
            id: 'worker-1',
            parentId: 'root',
            rootId: 'root',
            agentId: 'default',
            goal: 'review',
            depth: 1,
            state: WorkerState.Working,
            activity: 'reading files',
            startedAt: '1000',
            lastActivityAt: '1200',
        };
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId: request.params['streamId'], runId: 'run' },
                }),
            );
            for (const [index, state] of [WorkerState.Working, WorkerState.Done].entries()) {
                socket.send(
                    JSON.stringify({
                        event: 'turn.event',
                        seq: index + 2,
                        data: {
                            streamId: request.params['streamId'],
                            event: { type: 'agents-status', workers: [{ ...worker, state }] },
                        },
                    }),
                );
            }
            socket.send(
                JSON.stringify({
                    event: 'turn.end',
                    seq: 4,
                    data: { streamId: request.params['streamId'], ok: true, result },
                }),
            );
        };
        const updates: WorkerStatus[] = [];
        const turn: TurnStream = connected.stream({ message: 'review' });
        for await (const event of turn) {
            if (event.type === 'agents-status') {
                updates.push(...event.workers);
            }
        }
        expect(updates.map((entry: WorkerStatus): string => entry.state)).toEqual([
            WorkerState.Working,
            WorkerState.Done,
        ]);
        expect(
            updates.every(
                (entry: WorkerStatus): boolean =>
                    entry.id === worker.id && entry.parentId === worker.parentId,
            ),
        ).toBe(true);
        expect(await turn.result).toEqual(result);
    });
    it('captures events arriving immediately after acceptance and returns a result', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId: request.params['streamId'], runId: 'server-run' },
                }),
            );
            socket.send(
                JSON.stringify({
                    event: 'turn.event',
                    seq: 2,
                    data: {
                        streamId: request.params['streamId'],
                        event: { type: 'text', text: 'immediate' },
                    },
                }),
            );
            socket.send(
                JSON.stringify({
                    event: 'turn.end',
                    seq: 3,
                    data: { streamId: request.params['streamId'], ok: true, result },
                }),
            );
        };
        const turn: TurnStream = connected.stream({ message: 'hello' });
        const text: string[] = [];
        for await (const event of turn) {
            if (event.type === 'text') {
                text.push(event.text);
            }
        }
        expect(text).toEqual(['immediate']);
        expect(await turn.result).toEqual(result);
    });
    it('rejects malformed typed results', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(JSON.stringify({ id: request.id, ok: true, result: { text: 123 } }));
        };
        await expect(connected.call(Method.AgentAsk, { message: 'hello' })).rejects.toMatchObject({
            code: TransportErrorCode.Protocol,
        });
    });
    it('settles in-flight calls with the server close diagnostics', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket): void => {
            socket.close(1001, 'no pong');
        };
        await expect(connected.call(Method.Health, {})).rejects.toMatchObject({
            code: TransportErrorCode.Closed,
            message: 'Gateway connection closed (1001): no pong',
            closeDetails: { code: 1001, reason: 'no pong', wasClean: true },
        });
    });
    it('enforces deadlines and observes cancellation before sending', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        await expect(connected.call(Method.Health, {}, { timeoutMs: 10 })).rejects.toMatchObject({
            code: TransportErrorCode.Timeout,
        });
        await expect(
            connected.call(Method.Health, {}, { signal: AbortSignal.abort() }),
        ).rejects.toMatchObject({ code: TransportErrorCode.Aborted });
        expect(
            gateway?.requests.filter((request: Request): boolean => request.method === 'health'),
        ).toHaveLength(1);
    });
    it('lets the server finish a turn after one hour when the client deadline is disabled', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('Missing gateway');
        }
        const finish: PromiseWithResolvers<() => void> = Promise.withResolvers();
        gateway.handler = (socket: WebSocket, request: Request): void => {
            const streamId: unknown = request.params['streamId'];
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId, runId: 'long-run' },
                }),
            );
            finish.resolve((): void => {
                socket.send(
                    JSON.stringify({
                        event: 'turn.end',
                        seq: 2,
                        data: { streamId, ok: true, result },
                    }),
                );
            });
        };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const turn: TurnStream = connected.stream(
                { message: 'Long request' },
                { turnTimeoutMs: null },
            );
            await turn.accepted;
            await vi.advanceTimersByTimeAsync(3_600_001);
            (await finish.promise)();
            await expect(turn.result).resolves.toEqual(result);
            expect(
                gateway.requests.some(
                    (request: Request): boolean => request.method === 'tasks.cancel',
                ),
            ).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
    it('cancels using the server run id after a consumer breaks', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'tasks.cancel') {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
                return;
            }
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId: request.params['streamId'], runId: 'server-owned-id' },
                }),
            );
            socket.send(
                JSON.stringify({
                    event: 'turn.event',
                    seq: 2,
                    data: {
                        streamId: request.params['streamId'],
                        event: { type: 'text', text: 'first' },
                    },
                }),
            );
        };
        const turn: TurnStream = connected.stream({ message: 'hello' }, { turnTimeoutMs: null });
        for await (const event of turn) {
            expect(event.type).toBe('text');
            break;
        }
        await expect(turn.result).rejects.toMatchObject({ code: TransportErrorCode.Aborted });
        expect(gateway.requests.at(-1)?.params['id']).toBe('server-owned-id');
    });
    it('detaches a view without cancelling the accepted server run', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('Missing gateway');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { runId: 'server-run', streamId: request.params['streamId'] },
                }),
            );
        };
        const turn: TurnStream = connected.stream({ message: 'hello' });
        await turn.accepted;
        const events: Promise<IteratorResult<unknown>> = turn[Symbol.asyncIterator]().next();
        turn.detach();
        turn.detach();
        await expect(events).rejects.toMatchObject({ code: TransportErrorCode.Aborted });
        await expect(turn.result).rejects.toMatchObject({ code: TransportErrorCode.Aborted });
        expect(
            gateway.requests.filter(
                (request: Request): boolean => request.method === 'tasks.cancel',
            ),
        ).toEqual([]);
        const next: TurnStream = connected.stream({
            message: 'another turn',
            streamId: turn.streamId,
        });
        await next.accepted;
        next.detach();
    });
    it('bounds buffered events and ends the reading of a consumer that fell behind', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'tasks.cancel') {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
                return;
            }
            socket.send(
                JSON.stringify({
                    id: request.id,
                    ok: true,
                    result: { streamId: request.params['streamId'], runId: 'run' },
                }),
            );
            for (let seq: number = 2; seq < 5; seq += 1) {
                socket.send(
                    JSON.stringify({
                        event: 'turn.event',
                        seq,
                        data: {
                            streamId: request.params['streamId'],
                            event: { type: 'text', text: 'chunk' },
                        },
                    }),
                );
            }
        };
        const turn: TurnStream = connected.stream({ message: 'hello' }, { maxBufferedEvents: 1 });
        await turn.accepted;
        await connected.call(Method.TasksList, {}).catch((): void => undefined);
        await expect(turn[Symbol.asyncIterator]().next()).rejects.toMatchObject({
            code: TransportErrorCode.Limit,
        });
        turn.detach();
    });
    it('rejects an invalid credential without exposing it in the error', async (): Promise<void> => {
        await expect(
            NexaClient.connect({
                url: 'ws://127.0.0.1:1',
                apiKey: 'SECRET',
                connectTimeoutMs: 100,
            }),
        ).rejects.not.toThrow('SECRET');
    });
});

it('reconnects, restores subscriptions and never repeats an interrupted mutation', async (): Promise<void> => {
    const connected: NexaClient = await connect();
    if (gateway === undefined) {
        throw new Error('Missing peer');
    }
    let failNext: boolean = true;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.method === 'agent.ask' && failNext) {
            failNext = false;
            socket.close(1001, 'temporary disconnect');
            return;
        }
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: request.method === 'sessions.subscribe' ? { ok: true } : result,
            }),
        );
    };
    await connected.call(Method.SessionsSubscribe, { sessionId: 'test::main' });
    const restored: Promise<void> = new Promise((resolve): void => {
        connected.onReconnect(resolve);
    });
    await expect(connected.call(Method.AgentAsk, { message: 'Run once' })).rejects.toThrow(
        'temporary disconnect',
    );
    await restored;
    expect(connected.connected).toBe(true);
    expect(
        gateway.requests.filter(
            (request: Request): boolean => request.method === 'sessions.subscribe',
        ),
    ).toHaveLength(2);
    expect(
        gateway.requests.filter((request: Request): boolean => request.method === 'agent.ask'),
    ).toHaveLength(1);
    expect(await connected.call(Method.AgentAsk, { message: 'New request' })).toEqual(result);
});

it.each([true, false])(
    'handles a restored subscription upstream error according to its retryable flag=%s without replaying a mutation',
    async (retryable: boolean): Promise<void> => {
        const connected: NexaClient = await connect();
        if (gateway === undefined) {
            throw new Error('Missing peer');
        }
        let subscriptions: number = 0;
        let mutations: number = 0;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'agent.ask') {
                mutations += 1;
                socket.close(1001, 'server restarting');
                return;
            }
            if (request.method === 'sessions.subscribe' && ++subscriptions === 2) {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: false,
                        error: {
                            code: 'upstream',
                            message: retryable
                                ? 'Temporarily unavailable during restart'
                                : 'Subscription restore failed',
                            retryable,
                        },
                    }),
                );
                return;
            }
            socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
        };
        await connected.call(Method.SessionsSubscribe, { sessionId: 'test::main' });
        await expect(connected.call(Method.AgentAsk, { message: 'Run once' })).rejects.toThrow(
            'server restarting',
        );
        const observed: PromiseWithResolvers<boolean> = Promise.withResolvers<boolean>();
        const release: () => void = connected.onClose((cause: Error): void => {
            if (cause instanceof TransportError && cause.code === TransportErrorCode.Remote) {
                observed.resolve(connected.reconnecting);
            }
        });
        connected.resumeReconnect();
        expect(await observed.promise).toBe(retryable);
        release();
        await expect.poll((): number => subscriptions).toBeGreaterThanOrEqual(2);
        if (retryable) {
            await expect.poll((): boolean => connected.connected, { timeout: 3500 }).toBe(true);
            expect(subscriptions).toBe(3);
        } else {
            await expect.poll((): boolean => connected.reconnecting).toBe(false);
            expect(connected.connected).toBe(false);
            expect(subscriptions).toBe(2);
        }
        expect(mutations).toBe(1);
    },
);

it.each([1, 4])(
    'restores remaining subscriptions with bounded concurrency %i after one disappears',
    async (width: number): Promise<void> => {
        gateway = new TestGateway();
        client = await NexaClient.connect({
            url: await gateway.url(),
            maxPendingRequests: width,
            requestTimeoutMs: 1000,
        });
        const connected: NexaClient = client;
        let interrupted: number = 0;
        let inFlight: number = 0;
        let peak: number = 0;
        let restoreRequests: number = 0;
        let missingChecks: number = 0;
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'agent.ask') {
                interrupted++;
                socket.close(1001, 'test interruption');
                return;
            }
            if (interrupted === 0) {
                socket.send(JSON.stringify({ id: request.id, ok: true, result: { ok: true } }));
                return;
            }
            const missing: boolean = request.params['sessionId'] === 'test::removed';
            restoreRequests++;
            if (missing) {
                missingChecks++;
            }
            peak = Math.max(peak, ++inFlight);
            setTimeout((): void => {
                inFlight--;
                socket.send(
                    JSON.stringify(
                        missing
                            ? {
                                  id: request.id,
                                  ok: false,
                                  error: {
                                      code: 'not-found',
                                      message: 'Session unavailable',
                                      retryable: false,
                                  },
                              }
                            : { id: request.id, ok: true, result: { ok: true } },
                    ),
                );
            }, 20);
        };
        for (const id of [
            'removed',
            'first',
            'second',
            'third',
            'fourth',
            'fifth',
            'sixth',
            'seventh',
        ]) {
            await connected.call(Method.SessionsSubscribe, { sessionId: 'test::' + id });
        }
        for (let attempt: number = 0; attempt < 2; attempt++) {
            const restored: PromiseWithResolvers<undefined> = Promise.withResolvers();
            const release: () => void = connected.onReconnect((): void =>
                restored.resolve(undefined),
            );
            await expect(connected.call(Method.AgentAsk, { message: 'Run once' })).rejects.toThrow(
                'test interruption',
            );
            const started: number = performance.now();
            connected.resumeReconnect();
            await restored.promise;
            release();
            expect(connected.connected).toBe(true);
            expect(connected.reconnecting).toBe(false);
            if (attempt === 0) {
                console.info(
                    'Restored eight subscriptions, width=%i, elapsed=%i ms',
                    width,
                    Math.round(performance.now() - started),
                );
            }
        }
        expect(interrupted).toBe(2);
        expect(restoreRequests).toBe(15);
        expect(missingChecks).toBe(1);
        expect(peak).toBe(width);
    },
);

it('manual close cancels a scheduled reconnect', async (): Promise<void> => {
    const connected: NexaClient = await connect();
    if (gateway === undefined) {
        throw new Error('Missing peer');
    }
    gateway.handler = (socket: WebSocket): void => {
        socket.close(1001, 'temporary disconnect');
    };
    await expect(connected.call(Method.AgentAsk, { message: 'Run once' })).rejects.toThrow();
    const transitions: boolean[] = [];
    connected.onClose((): void => {
        transitions.push(connected.reconnecting);
    });
    connected.close();
    expect(transitions).toEqual([true, false]);
    await new Promise<void>((resolve): void => {
        setTimeout(resolve, 600);
    });
    expect(
        gateway.requests.filter((request: Request): boolean => request.method === 'connect'),
    ).toHaveLength(1);
    expect(connected.reconnecting).toBe(false);
});

it.each([
    [true, true],
    [true, false],
    [false, false],
])(
    'steers the original run and preserves the recipient (addressed gateway=%s, lead guidance=%s)',
    async (supported: boolean, leadGuidance: boolean): Promise<void> => {
        gateway = new TestGateway({
            ...hello,
            features: {
                ...hello.features,
                ...(supported ? { addressedSteering: true } : {}),
                ...(leadGuidance ? { leadGuidance: true } : {}),
            },
        });
        client = await NexaClient.connect({ url: await gateway.url(), requestTimeoutMs: 250 });
        const connected: NexaClient = client;
        if (gateway === undefined) {
            throw new Error('No peer');
        }
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'agent.stream') {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: { streamId: request.params['streamId'], runId: 'owned-run' },
                    }),
                );
            } else {
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result:
                            request.method === 'agent.steer' ? { accepted: true } : { ok: true },
                    }),
                );
            }
        };
        const turn = connected.stream({ message: 'Start' });
        expect(await turn.steer('Use blue')).toBe(true);
        expect(gateway.requests.at(-1)).toMatchObject({
            method: 'agent.steer',
            params: { runId: 'owned-run', message: 'Use blue' },
        });
        expect(
            gateway.requests.filter((request) => request.method === 'agent.stream'),
        ).toHaveLength(1);
        const target = { agentId: 'worker-A', questionId: 'question-1' };
        const before: number = gateway.requests.length;
        expect(await turn.steer('answer', { target })).toBe(supported);
        if (supported) {
            expect(gateway.requests.at(-1)).toMatchObject({
                method: 'agent.steer',
                params: { runId: 'owned-run', message: 'answer', target },
            });
        } else {
            expect(gateway.requests.length).toBe(before);
        }
        const requestCount: number = gateway.requests.length;
        expect(await turn.steer('Lead guidance', { target: {} })).toBe(leadGuidance);
        if (leadGuidance) {
            expect(gateway.requests.at(-1)).toMatchObject({
                method: 'agent.steer',
                params: { runId: 'owned-run', message: 'Lead guidance', target: {} },
            });
        } else {
            expect(gateway.requests).toHaveLength(requestCount);
        }
        await expect(turn.steer(' ')).rejects.toThrow();
        await turn.cancel();
        expect(await turn.steer('Late')).toBe(false);
    },
);

it('follows a resumable turn’s conversation, so a run continued through another connection still reaches it', async () => {
    const connected = await connect();
    if (gateway === undefined) {
        throw new Error('No peer');
    }
    let sendFrame: (frame: string) => void = (): void => undefined;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        sendFrame = (frame: string): void => {
            socket.send(frame);
        };
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result:
                    request.method === 'agent.stream'
                        ? {
                              streamId: request.params['streamId'],
                              runId: 'first-run',
                              sessionKey: 'test::kept',
                          }
                        : { ok: true },
            }),
        );
    };
    const turn = connected.stream({ message: 'Start' }, { resumable: true });
    await turn.accepted;
    await vi.waitFor((): void => {
        expect(gateway?.requests.map((request: Request) => request.method)).toContain(
            'sessions.subscribe',
        );
    });
    expect(
        gateway.requests.find((request: Request) => request.method === 'sessions.subscribe')
            ?.params,
    ).toEqual({ sessionId: 'test::kept' });
    sendFrame(
        JSON.stringify({
            event: 'turn.end',
            seq: 50,
            data: {
                streamId: turn.streamId,
                sessionId: 'test::kept',
                ok: true,
                result: {
                    turnId: 't',
                    text: 'continued elsewhere',
                    reasoning: '',
                    finishReason: 'stop',
                    usage: { inputTokens: 1, outputTokens: 1 },
                    iterations: 1,
                    conversationId: null,
                    sessionKey: 'test::kept',
                },
            },
        }),
    );
    expect((await turn.result).text).toBe('continued elsewhere');
    await vi.waitFor((): void => {
        expect(gateway?.requests.map((request: Request) => request.method)).toContain(
            'sessions.unsubscribe',
        );
    });
});
