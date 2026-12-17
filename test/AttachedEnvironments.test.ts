import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    AttachedEnvironmentCleanup,
    AttachedEnvironmentExcelTextLimit,
    AttachedEnvironmentMcpLimit,
    type AttachedEnvironmentMcpCall,
    type AttachedEnvironmentMcpResult,
    type AttachEnvironmentParams,
    AttachedEnvironmentPdfPageLimit,
    AttachedEnvironmentProcesses,
    AttachedEnvironmentReplication,
    AttachedEnvironmentVerification,
    type AttachedEnvironment,
    type AttachedEnvironmentExcelText,
    type AttachedEnvironmentExcelTextResult,
    type AttachedEnvironmentExecResult,
    type AttachedEnvironmentPromotedResult,
    type AttachedEnvironmentReplicate,
    type AttachedEnvironmentRequestData,
    type AttachedEnvironmentResult,
} from 'nexa-protocol/environments/AttachedEnvironmentTypes.js';
import { attachedEnvironmentMcpSize } from 'nexa-protocol/environments/AttachedEnvironmentMcp.js';
import type { JsonObject, JsonValue } from 'nexa-protocol/json/JsonValue.js';
import type { GatewayLimits } from 'nexa-protocol/gateway/GatewayLimits.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import {
    environmentsAttachParams,
    environmentsRespondParams,
} from 'nexa-protocol/schema/Validators.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import {
    AttachedEnvironmentFailure,
    AttachedEnvironmentHost,
    type AttachedEnvironmentHandlers,
    type AttachedEnvironmentReplicaProvider,
    type AttachedEnvironmentReplicaSource,
    type AttachedEnvironmentReplicaReservations,
    type AttachedEnvironmentRequestContext,
} from '../src/environments/AttachedEnvironmentHost.js';
import { AttachedEnvironmentResults } from '../src/environments/AttachedEnvironmentResults.js';
import { NodeDirectoryEnvironment } from '../src/environments/NodeDirectoryEnvironment.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { isEventData } from '../src/protocol/Events.js';
import { hello, TestGateway, type Request } from './Support.js';

/** A gateway peer that attaches environments and records every answer it receives. */
class EnvironmentGateway {
    public readonly gateway: TestGateway;
    public readonly attachments: Request[] = [];
    public readonly answers: Request[] = [];
    public readonly detached: string[] = [];
    /** Whether `environments.respond` answers accepted; false plays a cancelled request. */
    public accept: boolean = true;
    /** A gateway RPC error while keeping the connection open. */
    public responseError: WireError | undefined;
    #socket: WebSocket | undefined;
    #next: number = 0;
    readonly #waiters: Map<string, (result: JsonValue) => void> = new Map();

    public constructor(
        scoped: boolean = false,
        replicas: boolean = false,
        pdfText: boolean = false,
        pdfPage: boolean = false,
        excelText: boolean = false,
        roots: boolean = false,
        mcp: boolean = false,
        reservations: boolean = false,
        limits?: GatewayLimits,
        studio: boolean = false,
    ) {
        this.gateway = new TestGateway({
            ...hello,
            ...(limits === undefined ? {} : { policy: { ...hello.policy, limits } }),
            features: {
                ...hello.features,
                attachedEnvironments: true,
                ...(scoped ? { attachedScopedExec: true } : {}),
                ...(replicas ? { attachedReplicas: true } : {}),
                ...(reservations ? { attachedReplicaReservations: true } : {}),
                ...(pdfText ? { attachedPdfText: true } : {}),
                ...(pdfPage ? { attachedPdfPage: true } : {}),
                ...(excelText ? { attachedExcelText: true } : {}),
                ...(mcp ? { attachedMcp: true } : {}),
                ...(roots ? { attachedRoots: true } : {}),
                ...(studio ? { attachedRobloxStudio: true } : {}),
            },
        });
        this.gateway.handler = (socket: WebSocket, request: Request): void => {
            this.#socket = socket;
            if (request.method === 'environments.attach') {
                this.attachments.push(request);
                this.#next += 1;
                const replication: JsonValue | undefined = request.params['replication'];
                const replicaOf: JsonValue | undefined = request.params['replicaOf'];
                const environment: AttachedEnvironment = {
                    id: `attached:test-${String(this.#next)}`,
                    name: String(request.params['name']),
                    platform: 'linux',
                    root: String(request.params['root']),
                    ...(replication === 'filesystem-v1' ? { replication } : {}),
                    ...(request.params['replicaReservations'] === true
                        ? { replicaReservations: true }
                        : {}),
                    ...(typeof replicaOf === 'string' ? { replicaOf } : {}),
                };
                socket.send(JSON.stringify({ id: request.id, ok: true, result: environment }));
                return;
            }
            if (request.method === 'environments.respond') {
                this.answers.push(request);
                const error: WireError | undefined = this.responseError;
                socket.send(
                    JSON.stringify(
                        error === undefined
                            ? { id: request.id, ok: true, result: { accepted: this.accept } }
                            : { id: request.id, ok: false, error },
                    ),
                );
                const requestId: string = String(request.params['requestId']);
                const result: JsonValue | undefined = request.params['result'];
                if (result !== undefined) {
                    this.#waiters.get(requestId)?.(result);
                }
                this.#waiters.delete(requestId);
                return;
            }
            if (request.method === 'environments.detach') {
                this.detached.push(String(request.params['id']));
                socket.send(
                    JSON.stringify({ id: request.id, ok: true, result: { accepted: true } }),
                );
            }
        };
    }

    /** Sends one request event and resolves with the client's answer. */
    public ask(data: AttachedEnvironmentRequestData): Promise<JsonValue> {
        const socket: WebSocket | undefined = this.#socket;
        if (socket === undefined) {
            throw new Error('No client attached yet');
        }
        const answered: Promise<JsonValue> = new Promise((resolve): void => {
            this.#waiters.set(data.requestId, resolve);
        });
        this.#next += 1;
        socket.send(JSON.stringify({ event: 'environment.request', seq: 100 + this.#next, data }));
        return answered;
    }
}

/** Handlers that answer from fixed values and record what they were asked. */
function handlers(log: string[] = []): AttachedEnvironmentHandlers {
    return {
        exec: (operation): Promise<AttachedEnvironmentExecResult> => {
            log.push(`exec ${operation.command}`);
            return Promise.resolve({
                kind: 'exec',
                exitCode: 3,
                signal: null,
                timedOut: false,
                stdout: `ran ${operation.command}`,
                stderr: '',
            });
        },
        read: (operation) =>
            operation.path.endsWith('missing')
                ? Promise.reject(new AttachedEnvironmentFailure('not-found', 'no such file'))
                : Promise.resolve({ kind: 'read', data: Buffer.from('hello').toString('base64') }),
        write: () => Promise.reject(new Error('disk full')),
        list: () => Promise.resolve({ kind: 'list', entries: [{ name: 'a', type: 'file' }] }),
        stat: () =>
            Promise.resolve({ kind: 'stat', type: 'file', size: 5, modifiedAt: 1, mode: 0o644 }),
        remove: () => Promise.resolve({ kind: 'done' }),
    };
}

let peer: EnvironmentGateway | undefined;
let client: NexaClient | undefined;
const directories: string[] = [];
afterEach(async (): Promise<void> => {
    client?.close();
    await peer?.gateway.close();
    peer = undefined;
    client = undefined;
    for (const directory of directories.splice(0)) {
        await rm(directory, { recursive: true, force: true });
    }
});

/** Connects a client to a fresh environment-serving peer. */
async function connect(
    scoped: boolean = false,
    replicas: boolean = false,
    pdfText: boolean = false,
    pdfPage: boolean = false,
    excelText: boolean = false,
    roots: boolean = false,
    mcp: boolean = false,
): Promise<NexaClient> {
    peer = new EnvironmentGateway(scoped, replicas, pdfText, pdfPage, excelText, roots, mcp);
    client = await NexaClient.connect({ url: await peer.gateway.url(), reconnect: false });
    return client;
}

describe('preinstalled Roblox editor on attached Linux hosts', (): void => {
    it.each([true, false])(
        'negotiates only explicit owner grants with gateway support %s',
        async (supported: boolean): Promise<void> => {
            peer = new EnvironmentGateway(
                false,
                true,
                false,
                false,
                false,
                false,
                false,
                false,
                undefined,
                supported,
            );
            client = await NexaClient.connect({ url: await peer.gateway.url(), reconnect: false });
            expect(AttachedEnvironmentHost.robloxStudioSupported(client)).toBe(supported);
            const plain: AttachEnvironmentParams = {
                name: 'Game',
                platform: 'linux',
                root: '/app',
            };
            const declared: AttachEnvironmentParams = { ...plain, robloxStudio: true };
            expect(environmentsAttachParams(declared)).toBe(true);
            expect(environmentsAttachParams({ ...plain, robloxStudio: false })).toBe(false);
            await using old = await AttachedEnvironmentHost.attach(client, plain, handlers());
            await using studio = await AttachedEnvironmentHost.attach(client, declared, handlers());
            await using _other = await AttachedEnvironmentHost.attach(
                client,
                { ...declared, platform: 'macos' },
                handlers(),
            );
            await using _refused = await AttachedEnvironmentHost.attach(
                client,
                { ...declared, replicaOf: old.id },
                handlers(),
            );
            await using _permitted = await AttachedEnvironmentHost.attach(
                client,
                { ...declared, replicaOf: studio.id },
                handlers(),
            );
            const grant: true | undefined = supported ? true : undefined;
            expect(
                peer.attachments.map(
                    (request: Request): JsonValue | undefined => request.params['robloxStudio'],
                ),
            ).toEqual([undefined, grant, undefined, undefined, grant]);
        },
    );
});

const workbookOperation: AttachedEnvironmentExcelText = {
    kind: 'excel-text',
    path: '/work/neutral.xls',
    maxSheets: 2,
};

const workbookText: AttachedEnvironmentExcelTextResult = {
    kind: 'excel-text',
    text: 'Neutral worksheet projection.',
    sheets: 1,
    truncated: false,
    includesNumericCaches: true,
};

const WorkbookObserver = {
    Throws: 'throws',
    Rejects: 'rejects',
    Observes: 'observes',
} as const;
type WorkbookObserver = (typeof WorkbookObserver)[keyof typeof WorkbookObserver];

describe('attached workbook wire contract', (): void => {
    it('validates the optional flag, exact request fields and bounded results', (): void => {
        const attach = { name: 'Neutral', platform: 'linux', root: '/work' };
        expect(environmentsAttachParams({ ...attach, excelText: true })).toBe(true);
        expect(environmentsAttachParams({ ...attach, excelText: false })).toBe(false);
        const event = { environmentId: 'attached:one', requestId: 'excel-1' };
        expect(isEventData('environment.request', { ...event, operation: workbookOperation })).toBe(
            true,
        );
        for (const changes of [
            { path: '' },
            { path: '😀'.repeat(2049) },
            { maxSheets: 0 },
            { maxSheets: 1.5 },
            { maxSheets: 2001 },
            { maxSheets: Number.MAX_SAFE_INTEGER },
            { argv: ['unrelated'] },
        ]) {
            expect(
                isEventData('environment.request', {
                    ...event,
                    operation: { ...workbookOperation, ...changes },
                }),
            ).toBe(false);
        }
        const reply = { requestId: 'excel-1' };
        expect(environmentsRespondParams({ ...reply, result: workbookText })).toBe(true);
        expect(
            environmentsRespondParams({
                ...reply,
                result: { kind: 'error', code: 'denied', message: 'Outside the workbook grant' },
            }),
        ).toBe(true);
        for (const changes of [
            { sheets: 0 },
            { sheets: 1.5 },
            { sheets: 2001 },
            { text: '😀'.repeat(5001) },
            { includesNumericCaches: undefined },
            { truncated: 'true' },
            { extra: true },
        ]) {
            expect(
                environmentsRespondParams({ ...reply, result: { ...workbookText, ...changes } }),
            ).toBe(false);
        }
    });

    it.each([
        [true, true, true, true],
        [false, true, true, false],
        [true, false, true, false],
        [true, true, false, false],
    ])(
        'negotiates scoped workbook extraction (%s, %s, %s, %s)',
        async (
            scoped: boolean,
            advertised: boolean,
            ownerScoped: boolean,
            permitted: boolean,
        ): Promise<void> => {
            const connected: NexaClient = await connect(scoped, false, false, false, advertised);
            expect(AttachedEnvironmentHost.excelTextSupported(connected)).toBe(
                scoped && advertised,
            );
            const called: string[] = [];
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Read-only workbook',
                    platform: 'linux',
                    root: '/work',
                    excelText: true,
                    ...(ownerScoped
                        ? { verification: AttachedEnvironmentVerification.ProcessTreeV1 }
                        : {}),
                },
                {
                    ...handlers(),
                    excelText: (
                        operation: AttachedEnvironmentExcelText,
                    ): Promise<AttachedEnvironmentExcelTextResult> => {
                        called.push(operation.path);
                        if (operation.path !== workbookOperation.path) {
                            throw new AttachedEnvironmentFailure(
                                'denied',
                                'Outside the workbook grant',
                            );
                        }
                        return Promise.resolve(workbookText);
                    },
                },
            );
            try {
                expect(peer?.attachments[0]?.params['excelText']).toBe(
                    permitted ? true : undefined,
                );
                const result: JsonValue | undefined = await peer?.ask({
                    environmentId: host.id,
                    requestId: 'excel-1',
                    operation: workbookOperation,
                });
                expect(result).toMatchObject(
                    permitted ? workbookText : { kind: 'error', code: 'unsupported' },
                );
                expect(called).toEqual(permitted ? [workbookOperation.path] : []);
                if (permitted) {
                    expect(
                        await peer?.ask({
                            environmentId: host.id,
                            requestId: 'excel-outside',
                            operation: { ...workbookOperation, path: '/outside/neutral.xls' },
                        }),
                    ).toMatchObject({ kind: 'error', code: 'denied' });
                }
            } finally {
                await host.detach();
            }
        },
    );

    it('refuses an impossible sheet count and fits workbook output within the original frame budget', async (): Promise<void> => {
        const connected: NexaClient = await connect(true, false, false, false, true);
        await using host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            {
                name: 'Read-only workbook',
                platform: 'linux',
                root: '/work',
                excelText: true,
                verification: AttachedEnvironmentVerification.ProcessTreeV1,
            },
            {
                ...handlers(),
                excelText: (): Promise<AttachedEnvironmentExcelTextResult> =>
                    Promise.resolve({ ...workbookText, sheets: 3 }),
            },
        );
        expect(
            await peer?.ask({
                environmentId: host.id,
                requestId: 'excel-count',
                operation: workbookOperation,
            }),
        ).toMatchObject({ kind: 'error', code: 'failed' });
        expect(
            AttachedEnvironmentResults.fit(
                {
                    ...workbookText,
                    text: 'a'.repeat(AttachedEnvironmentExcelTextLimit.TextChars + 1),
                },
                512_000,
            ),
        ).toMatchObject({ kind: 'error', code: 'failed' });
        expect(
            AttachedEnvironmentResults.fit({ ...workbookText, text: '🚉'.repeat(200) }, 1300),
        ).toMatchObject({ kind: 'error', code: 'failed' });
    });

    it.each(Object.values(WorkbookObserver))(
        'settles a rejected workbook response once when its reporter %s',
        async (reporter: WorkbookObserver): Promise<void> => {
            const connected: NexaClient = await connect(true, false, false, false, true);
            const gateway: EnvironmentGateway | undefined = peer;
            if (gateway === undefined) {
                throw new Error('Missing connected workbook gateway fixture');
            }
            const reports: Error[] = [];
            const failure: WireError = {
                code: 'not-found',
                message: 'Workbook request expired',
                retryable: false,
            };
            gateway.responseError = failure;
            await using host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Workbook',
                    platform: 'linux',
                    root: '/work',
                    excelText: true,
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                },
                {
                    ...handlers(),
                    excelText: (): Promise<AttachedEnvironmentExcelTextResult> =>
                        Promise.resolve(workbookText),
                },
                {
                    onError: (error: Error): undefined | Promise<never> => {
                        reports.push(error);
                        if (reporter === WorkbookObserver.Throws) {
                            throw new Error('Observer failed');
                        }
                        if (reporter === WorkbookObserver.Rejects) {
                            return Promise.reject(new Error('Observer rejected'));
                        }
                        return undefined;
                    },
                },
            );
            expect(
                await gateway.ask({
                    environmentId: host.id,
                    requestId: 'excel-expired',
                    operation: workbookOperation,
                }),
            ).toEqual(workbookText);
            await expect.poll((): number => host.active).toBe(0);
            expect(reports).toMatchObject([
                { code: 'remote', message: failure.message, remote: failure },
            ]);
            expect(connected.connected).toBe(true);

            gateway.responseError = undefined;
            expect(
                await gateway.ask({
                    environmentId: host.id,
                    requestId: 'excel-recovered',
                    operation: workbookOperation,
                }),
            ).toEqual(workbookText);
            await expect.poll((): number => host.active).toBe(0);
            expect(
                gateway.answers.map(
                    (answer: Request): JsonValue | undefined => answer.params['requestId'],
                ),
            ).toEqual(['excel-expired', 'excel-recovered']);
            expect(reports).toHaveLength(1);
        },
    );
});

describe('environment.request events', (): void => {
    it('validates the event payload against the wire schema', (): void => {
        const valid: AttachedEnvironmentRequestData = {
            environmentId: 'attached:one',
            requestId: 'request-1',
            operation: { kind: 'stat', path: '/work' },
        };
        expect(isEventData('environment.request', valid)).toBe(true);
        expect(
            isEventData('environment.request', { ...valid, operation: { kind: 'format' } }),
        ).toBe(false);
        expect(isEventData('environment.request', { ...valid, requestId: '' })).toBe(false);
    });

    it('accepts only the defined scoped execution and cleanup values', (): void => {
        const exec: AttachedEnvironmentRequestData = {
            environmentId: 'attached:one',
            requestId: 'request-1',
            operation: {
                kind: 'exec',
                command: 'make test',
                cwd: '/work',
                timeoutMs: 80_000,
                verification: AttachedEnvironmentVerification.ProcessTreeV1,
            },
        };
        expect(isEventData('environment.request', exec)).toBe(true);
        expect(
            isEventData('environment.request', {
                ...exec,
                operation: { ...exec.operation, verification: 'unknown' },
            }),
        ).toBe(false);
        const result: AttachedEnvironmentExecResult = {
            kind: 'exec',
            exitCode: null,
            signal: 'SIGTERM',
            timedOut: true,
            stdout: '',
            stderr: '',
            cleanup: AttachedEnvironmentCleanup.Confirmed,
        };
        expect(environmentsRespondParams({ requestId: exec.requestId, result })).toBe(true);
        expect(
            environmentsRespondParams({
                requestId: exec.requestId,
                result: { ...result, cleanup: AttachedEnvironmentCleanup.Unconfirmed },
            }),
        ).toBe(true);
        expect(
            environmentsRespondParams({
                requestId: exec.requestId,
                result: { ...result, cleanup: 'maybe' },
            }),
        ).toBe(false);
    });
});

describe('AttachedEnvironmentHost', (): void => {
    it('refuses gateways that do not serve attached environments', async (): Promise<void> => {
        const gateway: TestGateway = new TestGateway();
        const plain: NexaClient = await NexaClient.connect({
            url: await gateway.url(),
            reconnect: false,
        });
        try {
            await expect(
                AttachedEnvironmentHost.attach(
                    plain,
                    { name: 'x', platform: 'linux', root: '/x' },
                    handlers(),
                ),
            ).rejects.toThrow('Attached environments require an updated Nexa gateway');
        } finally {
            plain.close();
            await gateway.close();
        }
    });

    it('reports an oversized answer to the waiting operation without disconnecting or retrying the read', async (): Promise<void> => {
        peer = new EnvironmentGateway(false, false, false, false, false, false, false, false, {
            maxConnections: 20,
            maxRequests: 20,
            maxRequestsPerConnection: 10,
            maxRequestsPerPrincipal: 10,
            maxRequestBytes: 65536,
            maxRequestBytesPerPrincipal: 32768,
            maxStreams: 10,
            maxStreamsPerConnection: 5,
            maxStreamsPerPrincipal: 5,
            maxSubscriptionsPerConnection: 10,
            maxOutboundBytes: 65536,
            handshakeTimeoutMs: 10000,
        });
        client = await NexaClient.connect({ url: await peer.gateway.url(), reconnect: false });
        let reads: number = 0;
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            client,
            { name: 'Workspace', platform: 'linux', root: '/work' },
            {
                ...handlers(),
                read: () => {
                    reads++;
                    return Promise.resolve({ kind: 'read', data: 'A'.repeat(8192) });
                },
            },
        );
        const result: JsonValue = await peer.ask({
            environmentId: host.id,
            requestId: 'read-large',
            operation: { kind: 'read', path: '/work/example' },
        });
        expect(result).toMatchObject({ kind: 'error', code: 'failed' });
        expect(reads).toBe(1);
        expect(peer.answers).toHaveLength(1);
        expect(client.connected).toBe(true);
        await host.detach();
    });

    it('answers each operation through environments.respond', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'CI', platform: 'linux', root: '/work' },
            handlers(),
        );
        expect(host.id).toBe('attached:test-1');
        const exec: JsonValue = await (peer as EnvironmentGateway).ask({
            environmentId: host.id,
            requestId: 'r-exec',
            operation: { kind: 'exec', command: 'make test', cwd: '/work' },
        });
        expect(exec).toEqual({
            kind: 'exec',
            exitCode: 3,
            signal: null,
            timedOut: false,
            stdout: 'ran make test',
            stderr: '',
        });
        const read: JsonValue = await (peer as EnvironmentGateway).ask({
            environmentId: host.id,
            requestId: 'r-read',
            operation: { kind: 'read', path: '/work/file' },
        });
        expect(read).toEqual({ kind: 'read', data: 'aGVsbG8=' });
        await host.detach();
        expect(peer?.detached).toEqual(['attached:test-1']);
    });

    it.each([false, true])(
        'declares roots and excluded paths only to a gateway that serves them (%s)',
        async (served: boolean): Promise<void> => {
            const connected: NexaClient = await connect(false, false, false, false, false, served);
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Task container',
                    platform: 'linux',
                    root: '/workspace',
                    roots: [{ path: '/', access: 'read-write' }],
                    excluded: ['/logs/verifier'],
                },
                handlers(),
            );
            const params: Request['params'] | undefined = peer?.attachments[0]?.params;
            if (served) {
                expect(params?.['roots']).toEqual([{ path: '/', access: 'read-write' }]);
                expect(params?.['excluded']).toEqual(['/logs/verifier']);
            } else {
                expect(params).not.toHaveProperty('roots');
                expect(params).not.toHaveProperty('excluded');
            }
            await host.detach();
        },
    );

    it.each([false, true])(
        'sends scoped capability and cleanup only within a negotiated attachment (%s)',
        async (scoped: boolean): Promise<void> => {
            const connected: NexaClient = await connect(scoped);
            const verification: AttachedEnvironmentVerification =
                AttachedEnvironmentVerification.ProcessTreeV1;
            const seen: string[] = [];
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                { name: 'CI', platform: 'linux', root: '/work', verification },
                {
                    ...handlers(),
                    exec: (operation, context): Promise<AttachedEnvironmentExecResult> => {
                        seen.push(context.requestId);
                        return Promise.resolve({
                            kind: 'exec',
                            exitCode: 0,
                            signal: null,
                            timedOut: false,
                            stdout: operation.command,
                            stderr: '',
                            cleanup: AttachedEnvironmentCleanup.Confirmed,
                        });
                    },
                },
            );
            expect(peer?.attachments[0]?.params['verification']).toBe(
                scoped ? verification : undefined,
            );
            const base: AttachedEnvironmentRequestData = {
                environmentId: host.id,
                requestId: 'regular',
                operation: { kind: 'exec', command: 'make test', cwd: '/work' },
            };
            const gateway: EnvironmentGateway | undefined = peer;
            if (gateway === undefined) {
                throw new Error('Missing the attached gateway fixture');
            }
            expect(await gateway.ask(base)).not.toHaveProperty('cleanup');
            const result: JsonValue = await gateway.ask({
                ...base,
                requestId: 'scoped',
                operation: {
                    kind: 'exec',
                    command: 'make test',
                    cwd: '/work',
                    timeoutMs: 80_000,
                    verification,
                },
            });
            expect(result).toMatchObject(
                scoped ? { kind: 'exec', cleanup: 'confirmed' } : { kind: 'error', code: 'denied' },
            );
            expect(seen).toEqual(scoped ? ['regular', 'scoped'] : ['regular']);
            if (scoped) {
                expect(
                    await gateway.ask({
                        ...base,
                        requestId: 'no-deadline',
                        operation: {
                            kind: 'exec',
                            command: 'make test',
                            cwd: '/work',
                            verification,
                        },
                    }),
                ).toMatchObject({ kind: 'error', code: 'denied' });
                expect(seen).toEqual(['regular', 'scoped']);
            }
            await host.detach();
        },
    );

    it.each([true, false])(
        'offers PDF text only after negotiation (%s)',
        async (available: boolean): Promise<void> => {
            const connected: NexaClient = await connect(true, false, available);
            const called: string[] = [];
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Read-only documents',
                    platform: 'linux',
                    root: '/app',
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                    pdfText: true,
                },
                {
                    ...handlers(),
                    pdfText: (
                        operation,
                    ): Promise<Extract<AttachedEnvironmentResult, { kind: 'pdf-text' }>> => {
                        called.push(operation.path);
                        return Promise.resolve({
                            kind: 'pdf-text',
                            text: 'Neutral content.',
                            pages: 1,
                            truncated: false,
                        });
                    },
                },
            );
            try {
                expect(peer?.attachments[0]?.params['pdfText']).toBe(available ? true : undefined);
                const result: JsonValue | undefined = await peer?.ask({
                    environmentId: host.id,
                    requestId: 'pdf-text',
                    operation: { kind: 'pdf-text', path: '/app/neutral.pdf', maxPages: 2 },
                });
                expect(result).toMatchObject(
                    available
                        ? { kind: 'pdf-text', text: 'Neutral content.', pages: 1, truncated: false }
                        : { kind: 'error', code: 'unsupported' },
                );
                expect(called).toEqual(available ? ['/app/neutral.pdf'] : []);
            } finally {
                await host.detach();
            }
        },
    );

    it.each([true, false])(
        'only offers PDF page images after owner and gateway negotiation (%s)',
        async (available: boolean): Promise<void> => {
            const connected: NexaClient = await connect(true, false, false, available);
            const calls: number[] = [];
            const image: string = 'A'.repeat(64);
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Visual documents',
                    platform: 'linux',
                    root: '/app',
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                    pdfPage: true,
                },
                {
                    ...handlers(),
                    pdfPage: (
                        operation,
                    ): Promise<Extract<AttachedEnvironmentResult, { kind: 'pdf-page' }>> => {
                        calls.push(operation.page);
                        return Promise.resolve({ kind: 'pdf-page', page: operation.page, image });
                    },
                },
            );
            try {
                expect(peer?.attachments[0]?.params['pdfPage']).toBe(available ? true : undefined);
                const result: JsonValue | undefined = await peer?.ask({
                    environmentId: host.id,
                    requestId: 'pdf-page',
                    operation: { kind: 'pdf-page', path: '/app/neutral.pdf', page: 2 },
                });
                expect(result).toMatchObject(
                    available
                        ? { kind: 'pdf-page', page: 2, image }
                        : { kind: 'error', code: 'unsupported' },
                );
                expect(calls).toEqual(available ? [2] : []);
            } finally {
                await host.detach();
            }
        },
    );

    it('refuses to truncate PNGs when the frame or protocol bound is exceeded', (): void => {
        const lane: AttachedEnvironmentResult = {
            kind: 'pdf-page',
            page: 1,
            image: 'A'.repeat(AttachedEnvironmentPdfPageLimit.Base64Chars),
        };
        expect(AttachedEnvironmentResults.fit(lane, 524_288)).toMatchObject({ kind: 'error' });
        expect(AttachedEnvironmentResults.fit(lane, 1_048_576)).toBe(lane);
        expect(environmentsRespondParams({ requestId: 'pdf-page', result: lane })).toBe(true);
        const oversized = { ...lane, image: lane.image + 'AAAA' };
        expect(AttachedEnvironmentResults.fit(oversized, 1_048_576)).toMatchObject({
            kind: 'error',
        });
        expect(environmentsRespondParams({ requestId: 'pdf-page', result: oversized })).toBe(false);
    });

    it('turns thrown failures into error answers', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'CI', platform: 'linux', root: '/work' },
            handlers(),
        );
        await expect(
            (peer as EnvironmentGateway).ask({
                environmentId: host.id,
                requestId: 'r-missing',
                operation: { kind: 'read', path: '/work/missing' },
            }),
        ).resolves.toEqual({ kind: 'error', code: 'not-found', message: 'no such file' });
        await expect(
            (peer as EnvironmentGateway).ask({
                environmentId: host.id,
                requestId: 'r-write',
                operation: { kind: 'write', path: '/work/f', data: '' },
            }),
        ).resolves.toEqual({ kind: 'error', code: 'failed', message: 'disk full' });
        await host.detach();
    });

    it('routes requests of several environments on one connection to their own handlers', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        const first: string[] = [];
        const second: string[] = [];
        const one: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'one', platform: 'linux', root: '/one' },
            handlers(first),
        );
        const two: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'two', platform: 'linux', root: '/two' },
            handlers(second),
        );
        await Promise.all(
            [one, two, one, two].map(
                (host: AttachedEnvironmentHost, index: number): Promise<JsonValue> =>
                    (peer as EnvironmentGateway).ask({
                        environmentId: host.id,
                        requestId: `r-${String(index)}`,
                        operation: { kind: 'exec', command: `job-${String(index)}`, cwd: '/' },
                    }),
            ),
        );
        expect(first.sort()).toEqual(['exec job-0', 'exec job-2']);
        expect(second.sort()).toEqual(['exec job-1', 'exec job-3']);
        await one.detach();
        await two.detach();
    });

    it('aborts handlers still running when it detaches', async (): Promise<void> => {
        const connected: NexaClient = await connect();
        let observed: AbortSignal | undefined;
        const slow: AttachedEnvironmentHandlers = {
            ...handlers(),
            exec: (
                _operation,
                context: AttachedEnvironmentRequestContext,
            ): Promise<AttachedEnvironmentExecResult> => {
                observed = context.signal;
                return new Promise((_resolve, reject): void => {
                    context.signal.addEventListener('abort', (): void => {
                        reject(new Error('stopped'));
                    });
                });
            },
        };
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'slow', platform: 'linux', root: '/' },
            slow,
        );
        void (peer as EnvironmentGateway).ask({
            environmentId: host.id,
            requestId: 'r-slow',
            operation: { kind: 'exec', command: 'sleep', cwd: '/' },
        });
        await expect.poll((): number => host.active).toBe(1);
        await host.detach();
        expect(observed?.aborted).toBe(true);
        expect(host.active).toBe(0);
        expect(peer?.answers).toHaveLength(0);
    });
});

/** Whether `value` is an operation result the wire schema accepts. */
function isResult(value: unknown): value is AttachedEnvironmentResult {
    return environmentsRespondParams({ requestId: 'check', result: value });
}

/** The replica id in a `replica` answer; throws for any other answer. */
function replicaIdOf(answer: JsonValue | undefined): string {
    if (!isResult(answer) || answer.kind !== 'replica') {
        throw new Error(`Expected a replica answer, got ${JSON.stringify(answer)}`);
    }
    return answer.environment.id;
}

/** A replica provider over in-memory copies that records what it was asked. */
class FakeReplicas implements AttachedEnvironmentReplicaProvider<string> {
    public readonly replication: AttachedEnvironmentReplication =
        AttachedEnvironmentReplication.FilesystemV1;
    public readonly made: string[] = [];
    public readonly promoted: string[] = [];
    public readonly discarded: string[] = [];
    public readonly logs: Map<string, string[]> = new Map();
    public refusal: AttachedEnvironmentFailure | undefined;
    public promoteFailure: AttachedEnvironmentFailure | undefined;
    public workbook: AttachedEnvironmentHandlers['excelText'];

    public replicate(
        operation: AttachedEnvironmentReplicate,
    ): Promise<AttachedEnvironmentReplicaSource<string>> {
        if (this.refusal !== undefined) {
            return Promise.reject(this.refusal);
        }
        const handle: string = `copy-${String(this.made.length + 1)}`;
        this.made.push(operation.label === undefined ? handle : `${handle} ${operation.label}`);
        const log: string[] = [];
        this.logs.set(handle, log);
        return Promise.resolve({
            definition: {
                name: `Replica ${handle}`,
                platform: 'linux',
                root: '/work',
                replication: AttachedEnvironmentReplication.FilesystemV1,
                ...(this.workbook === undefined
                    ? {}
                    : {
                          verification: AttachedEnvironmentVerification.ProcessTreeV1,
                          excelText: true,
                      }),
            },
            handlers: {
                ...handlers(log),
                ...(this.workbook === undefined ? {} : { excelText: this.workbook }),
            },
            processes: AttachedEnvironmentProcesses.NotCarried,
            replica: handle,
        });
    }

    public promote(replica: string): Promise<AttachedEnvironmentPromotedResult> {
        if (this.promoteFailure !== undefined) {
            return Promise.reject(this.promoteFailure);
        }
        this.promoted.push(replica);
        return Promise.resolve({
            kind: 'promoted',
            processes: AttachedEnvironmentProcesses.NotCarried,
            written: 2,
            deleted: 1,
            bytes: 10,
        });
    }

    public discard(replica: string): Promise<void> {
        this.discarded.push(replica);
        return Promise.resolve();
    }
}

const snapshotId: string = 'reservation-' + 'a'.repeat(32);
class SnapshotReplicas extends FakeReplicas {
    public readonly released: string[] = [];
    public ticket: string = snapshotId;
    public readonly reservations: AttachedEnvironmentReplicaReservations<string> = {
        materialize: (): Promise<AttachedEnvironmentReplicaSource<string>> =>
            super.replicate({ kind: 'replicate', label: 'opened' }),
        release: (reservation: string): Promise<void> => {
            this.released.push(reservation);
            return Promise.resolve();
        },
    };

    public override async replicate(
        operation: AttachedEnvironmentReplicate,
    ): Promise<AttachedEnvironmentReplicaSource<string>> {
        const copy: AttachedEnvironmentReplicaSource<string> = await super.replicate(operation);
        return operation.reserve === true ? { ...copy, reservation: this.ticket } : copy;
    }
}

describe('single-use sibling snapshots', (): void => {
    const definition: AttachEnvironmentParams = {
        name: 'Source',
        platform: 'linux',
        root: '/',
        replicaReservations: true,
    };
    const reserve: AttachedEnvironmentReplicate = { kind: 'replicate', reserve: true };

    async function start(advertise: boolean = true): Promise<EnvironmentGateway> {
        peer = new EnvironmentGateway(false, true, false, false, false, false, false, advertise);
        client = await NexaClient.connect({ url: await peer.gateway.url(), reconnect: false });
        return peer;
    }

    async function attach(
        replicas: FakeReplicas,
        optedIn: boolean = true,
    ): Promise<AttachedEnvironmentHost> {
        if (client === undefined) {
            throw new Error('Missing gateway connection');
        }
        const { replicaReservations: _flag, ...ordinary }: AttachEnvironmentParams = definition;
        return AttachedEnvironmentHost.attach(client, optedIn ? definition : ordinary, handlers(), {
            replicas,
        });
    }

    it.each([
        [false, true, true],
        [true, false, true],
        [true, true, false],
    ])(
        'requires gateway, provider and source (%s, %s, %s)',
        async (gateway: boolean, capable: boolean, offered: boolean): Promise<void> => {
            const connection: EnvironmentGateway = await start(gateway);
            const replicas: FakeReplicas = capable ? new SnapshotReplicas() : new FakeReplicas();
            const host: AttachedEnvironmentHost = await attach(replicas, offered);
            expect(connection.attachments[0]?.params).not.toHaveProperty('replicaReservations');
            expect(
                await connection.ask({
                    environmentId: host.id,
                    requestId: 'deny',
                    operation: reserve,
                }),
            ).toMatchObject({ kind: 'error', code: 'unsupported' });
            expect(replicas.made).toHaveLength(0);
            await host.detach();
        },
    );

    it('binds one snapshot to the source, keeps the child independent and consumes exactly once', async (): Promise<void> => {
        const gateway: EnvironmentGateway = await start();
        const replicas: SnapshotReplicas = new SnapshotReplicas();
        const host: AttachedEnvironmentHost = await attach(replicas);
        const other: AttachedEnvironmentHost = await attach(new SnapshotReplicas());
        const environmentId: string = host.id;
        const first: JsonValue = await gateway.ask({
            environmentId,
            requestId: 'copy',
            operation: reserve,
        });
        expect(first).toMatchObject({ kind: 'replica', reservation: snapshotId });
        expect(
            await gateway.ask({ environmentId, requestId: 'again', operation: reserve }),
        ).not.toHaveProperty('reservation');
        await gateway.ask({
            environmentId,
            requestId: 'drop',
            operation: { kind: 'discard', replicaId: replicaIdOf(first) },
        });
        const open = { kind: 'materialize', reservation: snapshotId } as const;
        expect(
            await gateway.ask({ environmentId: other.id, requestId: 'wrong', operation: open }),
        ).toMatchObject({ kind: 'error', code: 'not-found' });
        const results: JsonValue[] = await Promise.all(
            ['a', 'b'].map((requestId: string): Promise<JsonValue> =>
                gateway.ask({ environmentId, requestId, operation: open }),
            ),
        );
        expect(results).toContainEqual(expect.objectContaining({ kind: 'replica' }));
        expect(results).toContainEqual(
            expect.objectContaining({ kind: 'error', code: 'not-found' }),
        );
        expect(replicas.made).toEqual(['copy-1', 'copy-2', 'copy-3 opened']);
        await host.detach();
        await other.detach();
        expect(replicas.released).toEqual([]);
    });

    it('discards both provider resources when a successful response cannot fit', async (): Promise<void> => {
        const gateway: EnvironmentGateway = await start();
        if (client === undefined) {
            throw new Error('Missing gateway connection');
        }
        const replicas: SnapshotReplicas = new SnapshotReplicas();
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            client,
            definition,
            handlers(),
            { replicas, maximumFrameBytes: 1100 },
        );
        expect(
            await gateway.ask({ environmentId: host.id, requestId: 'tiny', operation: reserve }),
        ).toMatchObject({ kind: 'error' });
        await expect.poll((): readonly string[] => replicas.discarded).toEqual(['copy-1']);
        expect(replicas.released).toEqual([snapshotId]);
        await host.detach();
    });

    it.each(['release', 'detach', 'disconnect', 'refuse', 'invalid'])(
        'frees unused snapshot once on %s',
        async (action: string): Promise<void> => {
            const gateway: EnvironmentGateway = await start();
            const replicas: SnapshotReplicas = new SnapshotReplicas();
            const host: AttachedEnvironmentHost = await attach(replicas);
            gateway.accept = action !== 'refuse';
            if (action === 'invalid') {
                replicas.ticket = 'bad';
            }
            const result: JsonValue = await gateway.ask({
                environmentId: host.id,
                requestId: 'copy',
                operation: reserve,
            });
            if (action === 'release') {
                for (const requestId of ['first', 'duplicate']) {
                    expect(
                        await gateway.ask({
                            environmentId: host.id,
                            requestId,
                            operation: { kind: 'releaseReservation', reservation: snapshotId },
                        }),
                    ).toMatchObject({ kind: 'done' });
                }
            } else if (action === 'disconnect') {
                client?.close();
            } else if (action === 'detach') {
                await host.detach();
            } else if (action === 'invalid') {
                expect(result).toMatchObject({ kind: 'error' });
            }
            await expect
                .poll((): readonly string[] => replicas.released)
                .toEqual([replicas.ticket]);
            await host.detach();
            expect(replicas.released).toHaveLength(1);
            expect(replicas.discarded).toEqual(['copy-1']);
        },
    );
});

describe('AttachedEnvironmentHost replicas', (): void => {
    it.each([true, false])(
        'a scoped workbook replica cannot widen parent opt-in (%s)',
        async (parentOptedIn: boolean): Promise<void> => {
            const connected: NexaClient = await connect(true, true, false, false, true);
            const replicas: FakeReplicas = new FakeReplicas();
            const calls: string[] = [];
            replicas.workbook = (
                operation: AttachedEnvironmentExcelText,
            ): Promise<AttachedEnvironmentExcelTextResult> => {
                calls.push(operation.path);
                return Promise.resolve(workbookText);
            };
            await using host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                {
                    name: 'Workbook source',
                    platform: 'linux',
                    root: '/work',
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                    ...(parentOptedIn ? { excelText: true } : {}),
                },
                { ...handlers(), excelText: replicas.workbook },
                { replicas },
            );
            const gateway: EnvironmentGateway | undefined = peer;
            if (gateway === undefined) {
                throw new Error('Missing workbook gateway fixture');
            }
            const childId: string = replicaIdOf(
                await gateway.ask({
                    environmentId: host.id,
                    requestId: 'excel-copy',
                    operation: { kind: 'replicate' },
                }),
            );
            expect(gateway.attachments[1]?.params['replicaOf']).toBe(host.id);
            expect(gateway.attachments[1]?.params['excelText']).toBe(
                parentOptedIn ? true : undefined,
            );
            expect(
                await gateway.ask({
                    environmentId: childId,
                    requestId: 'excel-child',
                    operation: workbookOperation,
                }),
            ).toMatchObject(parentOptedIn ? workbookText : { kind: 'error', code: 'unsupported' });
            expect(calls).toEqual(parentOptedIn ? [workbookOperation.path] : []);
        },
    );

    /** Attaches a source served by `replicas` on a gateway that does or does not serve replicas. */
    async function source(
        replicas: FakeReplicas,
        gatewayReplicas: boolean = true,
    ): Promise<{ readonly host: AttachedEnvironmentHost; readonly gateway: EnvironmentGateway }> {
        const connected: NexaClient = await connect(false, gatewayReplicas);
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { name: 'Task', platform: 'linux', root: '/work', replicaOf: 'attached:elsewhere' },
            handlers(),
            { replicas },
        );
        if (peer === undefined) {
            throw new Error('Missing the attached gateway fixture');
        }
        return { host, gateway: peer };
    }

    it('declares replication only with a provider on a gateway that serves replicas', async (): Promise<void> => {
        const legacy: { readonly gateway: EnvironmentGateway } = await source(
            new FakeReplicas(),
            false,
        );
        expect(legacy.gateway.attachments[0]?.params).toEqual({
            name: 'Task',
            platform: 'linux',
            root: '/work',
        });
        client?.close();
        await peer?.gateway.close();
        const connected: NexaClient = await connect(false, true);
        await AttachedEnvironmentHost.attach(
            connected,
            {
                name: 'Plain',
                platform: 'linux',
                root: '/work',
                replication: AttachedEnvironmentReplication.FilesystemV1,
            },
            handlers(),
        );
        expect(peer?.attachments[0]?.params).not.toHaveProperty('replication');
        const answered: JsonValue = await (peer as EnvironmentGateway).ask({
            environmentId: 'attached:test-1',
            requestId: 'r-replicate',
            operation: { kind: 'replicate' },
        });
        expect(answered).toMatchObject({ kind: 'error', code: 'unsupported' });
    });

    it('attaches each replica with replicaOf and serves it with its own handlers', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        expect(gateway.attachments[0]?.params).toMatchObject({
            replication: 'filesystem-v1',
            replicaOf: 'attached:elsewhere',
        });
        const [first, second]: readonly JsonValue[] = await Promise.all([
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-one',
                operation: { kind: 'replicate', label: 'builder-1 claude' },
            }),
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-two',
                operation: { kind: 'replicate' },
            }),
        ]);
        expect(replicas.made.sort()).toEqual(['copy-1 builder-1 claude', 'copy-2']);
        expect(first).toMatchObject({
            kind: 'replica',
            processes: 'not-carried',
            environment: { replicaOf: host.id, root: '/work' },
        });
        expect(
            gateway.attachments
                .slice(1)
                .map((request: Request): JsonValue | undefined => request.params['replicaOf']),
        ).toEqual([host.id, host.id]);
        expect(gateway.attachments[1]?.params).not.toHaveProperty('replication');
        expect(host.replicaCount).toBe(2);
        const replicaId: string = replicaIdOf(second);
        await gateway.ask({
            environmentId: replicaId,
            requestId: 'r-in-replica',
            operation: { kind: 'exec', command: 'make', cwd: '/work' },
        });
        const replicaLogs: readonly string[] = [...replicas.logs.values()].flat();
        expect(replicaLogs).toEqual(['exec make']);
        await host.detach();
    });

    it('promotes a held replica and refuses one it does not hold', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        const made: JsonValue = await gateway.ask({
            environmentId: host.id,
            requestId: 'r-make',
            operation: { kind: 'replicate' },
        });
        const replicaId: string = replicaIdOf(made);
        await expect(
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-promote',
                operation: { kind: 'promote', replicaId },
            }),
        ).resolves.toEqual({
            kind: 'promoted',
            processes: 'not-carried',
            written: 2,
            deleted: 1,
            bytes: 10,
        });
        expect(replicas.promoted).toEqual(['copy-1']);
        await expect(
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-promote-unknown',
                operation: { kind: 'promote', replicaId: 'attached:unknown' },
            }),
        ).resolves.toMatchObject({ kind: 'error', code: 'not-found' });
        replicas.promoteFailure = new AttachedEnvironmentFailure('failed', 'rollback failed', {
            partial: true,
        });
        await expect(
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-promote-partial',
                operation: { kind: 'promote', replicaId },
            }),
        ).resolves.toEqual({
            kind: 'error',
            code: 'failed',
            message: 'rollback failed',
            partial: true,
        });
        replicas.promoteFailure = new AttachedEnvironmentFailure('failed', 'no space');
        await expect(
            gateway.ask({
                environmentId: host.id,
                requestId: 'r-promote-clean',
                operation: { kind: 'promote', replicaId },
            }),
        ).resolves.toEqual({ kind: 'error', code: 'failed', message: 'no space' });
        await host.detach();
    });

    it('discards once, detaching the replica, and answers done for gone replicas', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        const made: JsonValue = await gateway.ask({
            environmentId: host.id,
            requestId: 'r-make',
            operation: { kind: 'replicate' },
        });
        const replicaId: string = replicaIdOf(made);
        for (const requestId of ['r-discard', 'r-discard-again']) {
            await expect(
                gateway.ask({
                    environmentId: host.id,
                    requestId,
                    operation: { kind: 'discard', replicaId },
                }),
            ).resolves.toEqual({ kind: 'done' });
        }
        expect(replicas.discarded).toEqual(['copy-1']);
        expect(gateway.detached).toEqual([replicaId]);
        expect(host.replicaCount).toBe(0);
        await host.detach();
        expect(replicas.discarded).toEqual(['copy-1']);
    });

    it('answers refusals with their typed codes', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        for (const code of ['unsupported', 'unavailable'] as const) {
            replicas.refusal = new AttachedEnvironmentFailure(code, `cannot: ${code}`);
            await expect(
                gateway.ask({
                    environmentId: host.id,
                    requestId: `r-${code}`,
                    operation: { kind: 'replicate' },
                }),
            ).resolves.toEqual({ kind: 'error', code, message: `cannot: ${code}` });
        }
        expect(host.replicaCount).toBe(0);
        await host.detach();
    });

    it('discards a replica whose answer the gateway did not accept', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        gateway.accept = false;
        const late: JsonValue = await gateway.ask({
            environmentId: host.id,
            requestId: 'r-cancelled',
            operation: { kind: 'replicate' },
        });
        await expect.poll((): readonly string[] => replicas.discarded).toEqual(['copy-1']);
        expect(gateway.detached).toEqual([replicaIdOf(late)]);
        expect(host.replicaCount).toBe(0);
        await host.detach();
    });

    it('discards every replica when the source detaches', async (): Promise<void> => {
        const replicas: FakeReplicas = new FakeReplicas();
        const { host, gateway } = await source(replicas);
        const made: string[] = [];
        for (const requestId of ['r-1', 'r-2', 'r-3']) {
            made.push(
                replicaIdOf(
                    await gateway.ask({
                        environmentId: host.id,
                        requestId,
                        operation: { kind: 'replicate' },
                    }),
                ),
            );
        }
        await host.detach();
        expect(replicas.discarded.sort()).toEqual(['copy-1', 'copy-2', 'copy-3']);
        expect(gateway.detached.sort()).toEqual([host.id, ...made].sort());
        expect(host.replicaCount).toBe(0);
    });
});

describe('AttachedEnvironmentResults.fit', (): void => {
    it('keeps the end of command output that would not fit one frame', (): void => {
        const result: AttachedEnvironmentResult = AttachedEnvironmentResults.fit(
            {
                kind: 'exec',
                exitCode: 1,
                signal: null,
                timedOut: false,
                stdout: `${'x'.repeat(50_000)}END`,
                stderr: 'tail of errors',
            },
            20_000,
        );
        expect(result.kind).toBe('exec');
        if (result.kind !== 'exec') {
            return;
        }
        expect(result.stdout.endsWith('END')).toBe(true);
        expect(result.stdout).toMatch(/^\[\d+ earlier characters omitted\]\n/u);
        expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(20_000);
        expect(result.stderr).toBe('tail of errors');
    });

    it('answers a file too large for one frame with failed', (): void => {
        expect(
            AttachedEnvironmentResults.fit({ kind: 'read', data: 'A'.repeat(40_000) }, 20_000),
        ).toMatchObject({ kind: 'error', code: 'failed' });
    });
});

describe('NodeDirectoryEnvironment', (): void => {
    /** A served temporary directory, removed after the test. */
    async function served(): Promise<NodeDirectoryEnvironment> {
        const root: string = await mkdtemp(join(tmpdir(), 'nexa-transport-environment-'));
        directories.push(root);
        return new NodeDirectoryEnvironment({ root, killGraceMs: 100 });
    }
    const context: AttachedEnvironmentRequestContext = {
        signal: new AbortController().signal,
        environment: { id: 'attached:local', name: 'local', platform: 'linux', root: '/' },
        requestId: 'local',
    };

    it('declines scoped commands with no verified process-tree backend', async (): Promise<void> => {
        const local: NodeDirectoryEnvironment = await served();
        await expect(
            local.exec(
                {
                    kind: 'exec',
                    command: 'must-not-run',
                    cwd: local.root,
                    timeoutMs: 1_000,
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                },
                context,
            ),
        ).rejects.toMatchObject({ code: 'denied' });
    });

    it('reports exit codes and output of shell commands and argv programs', async (): Promise<void> => {
        const local: NodeDirectoryEnvironment = await served();
        await expect(
            local.exec(
                { kind: 'exec', command: 'echo out; echo err >&2; exit 7', cwd: local.root },
                context,
            ),
        ).resolves.toEqual({
            kind: 'exec',
            exitCode: 7,
            signal: null,
            timedOut: false,
            stdout: 'out\n',
            stderr: 'err\n',
        });
        await expect(
            local.exec(
                {
                    kind: 'exec',
                    command: process.execPath,
                    argv: ['-e', 'process.stdout.write(process.cwd())'],
                    cwd: local.root,
                },
                context,
            ),
        ).resolves.toMatchObject({ exitCode: 0, stdout: local.root });
    });

    it('stops a command at its timeout and reports it', async (): Promise<void> => {
        const local: NodeDirectoryEnvironment = await served();
        const started: number = performance.now();
        await expect(
            local.exec(
                { kind: 'exec', command: 'sleep 30', cwd: local.root, timeoutMs: 100 },
                context,
            ),
        ).resolves.toMatchObject({ kind: 'exec', exitCode: null, timedOut: true });
        expect(performance.now() - started).toBeLessThan(10_000);
    });

    it('reads, writes, lists, describes and removes files inside its root', async (): Promise<void> => {
        const local: NodeDirectoryEnvironment = await served();
        const path: string = join(local.root, 'nested', 'file.txt');
        await local.write({
            kind: 'write',
            path,
            data: Buffer.from('content').toString('base64'),
            parents: true,
        });
        expect(await readFile(path, 'utf8')).toBe('content');
        await expect(local.read({ kind: 'read', path })).resolves.toEqual({
            kind: 'read',
            data: Buffer.from('content').toString('base64'),
        });
        await expect(
            local.list({ kind: 'list', path: join(local.root, 'nested') }),
        ).resolves.toEqual({ kind: 'list', entries: [{ name: 'file.txt', type: 'file' }] });
        await expect(local.stat({ kind: 'stat', path })).resolves.toMatchObject({
            kind: 'stat',
            type: 'file',
            size: 7,
        });
        await local.remove({ kind: 'remove', path: join(local.root, 'nested'), recursive: true });
        await expect(local.stat({ kind: 'stat', path })).rejects.toMatchObject({
            code: 'not-found',
        });
    });

    it('refuses paths outside its root and reports missing programs', async (): Promise<void> => {
        const local: NodeDirectoryEnvironment = await served();
        await writeFile(join(local.root, 'inside'), 'x');
        await expect(local.read({ kind: 'read', path: '/etc/hostname' })).rejects.toMatchObject({
            code: 'denied',
        });
        await expect(
            local.exec({ kind: 'exec', command: 'ls', cwd: '/' }, context),
        ).rejects.toMatchObject({ code: 'denied' });
        await expect(
            local.exec(
                { kind: 'exec', command: 'nexa-no-such-program', argv: [], cwd: local.root },
                context,
            ),
        ).rejects.toMatchObject({ code: 'not-found' });
    });
});

describe('AttachedEnvironmentHost under a key', (): void => {
    it.each([
        [true, true],
        [false, true],
        [true, false],
    ])(
        'does not replay workbook text across keyed reconnect (%s, %s)',
        async (capableAfterReconnect: boolean, sameAttachment: boolean): Promise<void> => {
            const gateway: EnvironmentGateway = new EnvironmentGateway();
            peer = gateway;
            const excelFeature: Pick<typeof hello.features, 'attachedExcelText'> = {
                attachedExcelText: true,
            };
            const features = {
                ...hello.features,
                ...excelFeature,
                attachedEnvironments: true,
                attachedEnvironmentKeys: true,
                attachedScopedExec: true,
            } as const;
            const mutableFeatures = { ...features };
            const keyed: TestGateway = new TestGateway({ ...hello, features: mutableFeatures });
            await gateway.gateway.close();
            Object.defineProperty(gateway, 'gateway', { value: keyed });

            let socket: WebSocket | undefined;
            let connectCount: number = 0;
            let seq: number = 1000;
            let acknowledge: (() => void) | undefined;
            const query = (requestId: string): string =>
                JSON.stringify({
                    event: 'environment.request',
                    seq: (seq += 1),
                    data: {
                        environmentId: 'attached:kept',
                        requestId,
                        operation: workbookOperation,
                    },
                });
            keyed.handler = (writer: WebSocket, request: Request): void => {
                if (request.method === 'environments.attach') {
                    socket = writer;
                    connectCount += 1;
                    const respond = (): void =>
                        writer.send(
                            JSON.stringify({
                                id: request.id,
                                ok: true,
                                result: {
                                    id:
                                        connectCount === 1 || sameAttachment
                                            ? 'attached:kept'
                                            : 'attached:replacement',
                                    name: 'Workbook',
                                    platform: 'linux',
                                    root: '/work',
                                },
                            }),
                        );
                    if (connectCount === 1) {
                        expect(request.params['excelText']).toBe(true);
                        respond();
                        return;
                    }
                    expect(request.params['excelText']).toBe(
                        capableAfterReconnect ? true : undefined,
                    );
                    writer.send(query('excel-completed'));
                    writer.send(query('excel-in-flight'));
                    acknowledge = respond;
                    return;
                }
                if (request.method === 'environments.respond') {
                    gateway.answers.push(request);
                }
                writer.send(
                    JSON.stringify({ id: request.id, ok: true, result: { accepted: true } }),
                );
            };
            client = await NexaClient.connect({ url: await keyed.url() });
            const generations: AbortSignal[] = [];
            let release: (() => void) | undefined;
            const original: Promise<void> = new Promise<void>((resolve): void => {
                release = resolve;
            });
            await using host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                client,
                {
                    name: 'Workbook',
                    platform: 'linux',
                    root: '/work',
                    excelText: true,
                    verification: AttachedEnvironmentVerification.ProcessTreeV1,
                },
                {
                    ...handlers(),
                    excelText: async (
                        _operation: AttachedEnvironmentExcelText,
                        context: AttachedEnvironmentRequestContext,
                    ): Promise<AttachedEnvironmentExcelTextResult> => {
                        generations.push(context.signal);
                        const generation: number = connectCount;
                        if (generation === 1 && context.requestId === 'excel-in-flight') {
                            await original;
                        }
                        return { ...workbookText, text: `Generation ${String(generation)}` };
                    },
                },
                { key: 'trial-excel' },
            );

            try {
                socket?.send(query('excel-completed'));
                await expect.poll((): number => gateway.answers.length).toBe(1);
                socket?.send(query('excel-in-flight'));
                await expect.poll((): number => generations.length).toBe(2);
                if (!capableAfterReconnect) {
                    delete mutableFeatures.attachedExcelText;
                }
                socket?.close(1001, 'gateway restarting');
                await expect
                    .poll((): boolean => acknowledge !== undefined, { timeout: 3000 })
                    .toBe(true);
                expect(
                    generations.slice(0, 2).every((signal: AbortSignal): boolean => signal.aborted),
                ).toBe(true);
                expect(generations.length).toBe(2);
                expect(host.id).toBe('attached:kept');
                acknowledge?.();
                acknowledge = undefined;
                await expect.poll((): number => gateway.answers.length).toBe(3);
                expect(host.id).toBe(sameAttachment ? 'attached:kept' : 'attached:replacement');
                const admitted: boolean = capableAfterReconnect && sameAttachment;
                const answers: readonly Request[] = gateway.answers.slice(1);
                expect(
                    answers.map(
                        (answer: Request): JsonValue | undefined => answer.params['result'],
                    ),
                ).toMatchObject(
                    admitted
                        ? [
                              { ...workbookText, text: 'Generation 2' },
                              { ...workbookText, text: 'Generation 2' },
                          ]
                        : [
                              { kind: 'error', code: 'unsupported' },
                              { kind: 'error', code: 'unsupported' },
                          ],
                );
                expect(generations.length).toBe(admitted ? 4 : 2);
            } finally {
                acknowledge?.();
                release?.();
                await host.detach();
            }
            expect(gateway.answers.length).toBe(3);
        },
    );

    it('keeps its id across a reconnect, keeps serving, and answers a request sent again once, without running it twice', async (): Promise<void> => {
        const gateway: EnvironmentGateway = new EnvironmentGateway();
        peer = gateway;
        const greeting = {
            ...hello,
            features: {
                ...hello.features,
                attachedEnvironments: true,
                attachedEnvironmentKeys: true,
            },
        } as const;
        const keyed: TestGateway = new TestGateway(greeting);
        await gateway.gateway.close();
        Object.defineProperty(gateway, 'gateway', { value: keyed });
        let attaches: number = 0;
        let drop: WebSocket | undefined;
        keyed.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'environments.attach') {
                attaches += 1;
                expect(request.params['key']).toBe('trial-7');
                drop = socket;
                socket.send(
                    JSON.stringify({
                        id: request.id,
                        ok: true,
                        result: {
                            id: 'attached:kept',
                            name: 'Task',
                            platform: 'linux',
                            root: '/app',
                        },
                    }),
                );
                return;
            }
            if (request.method === 'environments.respond') {
                gateway.answers.push(request);
            }
            socket.send(JSON.stringify({ id: request.id, ok: true, result: { accepted: true } }));
        };
        client = await NexaClient.connect({ url: await keyed.url() });
        const ran: string[] = [];
        let release: () => void = (): void => undefined;
        const held: Promise<void> = new Promise((resolve): void => {
            release = resolve;
        });
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            client,
            { name: 'Task', platform: 'linux', root: '/app' },
            {
                ...handlers(ran),
                exec: async (operation): Promise<AttachedEnvironmentExecResult> => {
                    ran.push(`exec ${operation.command}`);
                    await held;
                    return {
                        kind: 'exec',
                        exitCode: 0,
                        signal: null,
                        timedOut: false,
                        stdout: 'built',
                        stderr: '',
                    };
                },
            },
            { key: 'trial-7' },
        );
        let seq: number = 1000;
        const request = (requestId: string, command: string): string =>
            JSON.stringify({
                event: 'environment.request',
                seq: (seq += 1),
                data: {
                    environmentId: 'attached:kept',
                    requestId,
                    operation: { kind: 'exec', command, cwd: '/app' },
                },
            });
        drop?.send(request('build-1', 'make'));
        await expect.poll((): readonly string[] => ran).toEqual(['exec make']);
        const restored: Promise<void> = new Promise((resolve): void => {
            client?.onReconnect(resolve);
        });
        drop?.close(1001, 'gateway restarting');
        await restored;
        await expect.poll((): number => attaches).toBe(2);
        expect(host.id).toBe('attached:kept');
        drop?.send(request('build-1', 'make'));
        release();
        await expect.poll((): number => gateway.answers.length).toBeGreaterThan(0);
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 200);
        });
        const answered: number = gateway.answers.length;
        drop?.send(request('build-1', 'make'));
        await expect.poll((): number => gateway.answers.length).toBe(answered + 1);
        expect(ran).toEqual(['exec make']);
        expect(
            new Set(gateway.answers.map((answer: Request): string => JSON.stringify(answer.params)))
                .size,
        ).toBe(1);
        await host.detach();
    });
});

const mcpAttachment: AttachEnvironmentParams = {
    name: 'Tools',
    platform: 'linux',
    root: '/workspace',
    mcpServers: ['catalog'],
};
const mcpCall: AttachedEnvironmentMcpCall = {
    kind: 'mcp-call',
    server: 'catalog',
    name: 'item.lookup',
    arguments: { ids: [1, 2], nested: { key: 'α' } },
};
const mcpAnswer: AttachedEnvironmentMcpResult = {
    kind: 'mcp-result',
    result: {
        content: [
            { type: 'text', text: 'Unable to find entry' },
            { type: 'image', mimeType: 'image/png', data: 'AQ==' },
        ],
        isError: true,
        structuredContent: { missing: [1] },
        _meta: { reference: 'α' },
    },
};

describe('attached MCP servers', (): void => {
    it('validates private declarations, cursors, names and object envelopes', (): void => {
        expect(environmentsAttachParams(mcpAttachment)).toBe(true);
        for (const mcpServers of [
            [],
            [''],
            ['bad\nname'],
            ['x'.repeat(257)],
            Array<string>(65).fill('x'),
        ]) {
            expect(environmentsAttachParams({ ...mcpAttachment, mcpServers })).toBe(false);
        }
        const envelope: Pick<AttachedEnvironmentRequestData, 'requestId' | 'environmentId'> = {
            requestId: 'req',
            environmentId: 'env',
        };
        expect(isEventData('environment.request', { ...envelope, operation: mcpCall })).toBe(true);
        for (const operation of [
            { ...mcpCall, server: '' },
            { ...mcpCall, name: 'bad\x7f' },
            { ...mcpCall, arguments: [] },
            { ...mcpCall, cursor: 'extra' },
            { kind: 'mcp-list', server: 'ok', cursor: 'x'.repeat(4097) },
        ]) {
            expect(isEventData('environment.request', { ...envelope, operation })).toBe(false);
        }
        expect(environmentsRespondParams({ requestId: 'req', result: mcpAnswer })).toBe(true);
        expect(
            environmentsRespondParams({
                requestId: 'req',
                result: { kind: 'mcp-result', result: null },
            }),
        ).toBe(false);
    });

    it('counts escaped UTF-8 exactly and fails closed on unsupported JSON without clipping results', (): void => {
        const escaped: JsonObject = { 'a\nb': ['\u0000', '🦉', '\ud800', 1.23, true, false, null] };
        expect(attachedEnvironmentMcpSize(escaped)).toBe(
            Buffer.byteLength(JSON.stringify(escaped)),
        );
        for (const invalid of [
            Infinity,
            NaN,
            Number.MAX_SAFE_INTEGER + 1,
            undefined,
            1n,
            new Date(),
        ]) {
            expect(attachedEnvironmentMcpSize({ invalid })).toBeNull();
        }
        let nested: JsonObject = {};
        for (let i: number = 0; i < AttachedEnvironmentMcpLimit.JsonDepth; i++) {
            nested = { nested };
        }
        expect(attachedEnvironmentMcpSize(nested)).not.toBeNull();
        expect(attachedEnvironmentMcpSize({ nested })).toBeNull();
        expect(
            attachedEnvironmentMcpSize({
                items: Array<boolean>(AttachedEnvironmentMcpLimit.JsonNodes).fill(false),
            }),
        ).toBeNull();
        const max: number = AttachedEnvironmentMcpLimit.JsonBytes;
        const large: AttachedEnvironmentMcpResult = {
            kind: 'mcp-result',
            result: { x: 'é'.repeat((max - 8) / 2) },
        };
        expect(attachedEnvironmentMcpSize(large.result)).toBe(max);
        expect(AttachedEnvironmentResults.fit(large, max + 1055)).toBe(large);
        expect(AttachedEnvironmentResults.fit(large, max + 1054)).toMatchObject({ kind: 'error' });
        expect(
            AttachedEnvironmentResults.fit(
                { kind: 'mcp-result', result: { x: 'é'.repeat(max / 2) } },
                max * 2,
            ),
        ).toMatchObject({ kind: 'error' });
    });

    it.each([false, true])(
        'negotiates tools with an active gateway (%s), a handler, and a private immutable offer',
        async (enabled: boolean): Promise<void> => {
            const connected: NexaClient = await connect(
                false,
                false,
                false,
                false,
                false,
                false,
                enabled,
            );
            expect(AttachedEnvironmentHost.mcpSupported(connected)).toBe(enabled);
            const declared: string[] = ['catalog'];
            let calls: number = 0;
            const served: AttachedEnvironmentHandlers = {
                ...handlers(),
                mcp: (operation, context): Promise<AttachedEnvironmentMcpResult> => {
                    calls++;
                    expect(context.environment.root).toBe('/workspace');
                    if (operation.kind === 'mcp-list') {
                        return Promise.resolve({
                            kind: 'mcp-result',
                            result: {
                                tools: [{ name: 'item.lookup', inputSchema: { type: 'object' } }],
                                nextCursor: operation.cursor ?? null,
                            },
                        });
                    }
                    expect(operation).toEqual(mcpCall);
                    return Promise.resolve(mcpAnswer);
                },
            };
            await expect(
                AttachedEnvironmentHost.attach(
                    connected,
                    { ...mcpAttachment, mcpServers: ['dup', 'dup'] },
                    served,
                ),
            ).rejects.toThrow('distinct');
            const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                { ...mcpAttachment, mcpServers: declared },
                served,
            );
            const absent: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
                connected,
                mcpAttachment,
                handlers(),
            );
            declared.push('other');
            try {
                expect(peer?.attachments[0]?.params['mcpServers']).toEqual(
                    enabled ? ['catalog'] : undefined,
                );
                expect(peer?.attachments[1]?.params['mcpServers']).toBeUndefined();
                const denied: Partial<AttachedEnvironmentResult> = {
                    kind: 'error',
                    code: 'unsupported',
                };
                expect(
                    await peer?.ask({
                        environmentId: absent.id,
                        requestId: 'missing',
                        operation: mcpCall,
                    }),
                ).toMatchObject(denied);
                expect(
                    await peer?.ask({
                        environmentId: host.id,
                        requestId: 'denied',
                        operation: { ...mcpCall, server: 'other' },
                    }),
                ).toMatchObject(denied);
                const call: JsonValue | undefined = await peer?.ask({
                    environmentId: host.id,
                    requestId: 'call',
                    operation: mcpCall,
                });
                const list: JsonValue | undefined = await peer?.ask({
                    environmentId: host.id,
                    requestId: 'list',
                    operation: { kind: 'mcp-list', server: 'catalog', cursor: 'opaque/1' },
                });
                if (enabled) {
                    expect(call).toEqual(mcpAnswer);
                    expect(list).toEqual({
                        kind: 'mcp-result',
                        result: {
                            tools: [{ name: 'item.lookup', inputSchema: { type: 'object' } }],
                            nextCursor: 'opaque/1',
                        },
                    });
                } else {
                    expect(call).toMatchObject(denied);
                    expect(list).toMatchObject(denied);
                }
                expect(calls).toBe(enabled ? 2 : 0);
            } finally {
                await host.detach();
                await absent.detach();
            }
        },
    );

    it('fails oversized arguments before invoking the handler, and preserves operation errors', async (): Promise<void> => {
        const connected: NexaClient = await connect(false, false, false, false, false, false, true);
        let calls: number = 0;
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            mcpAttachment,
            {
                ...handlers(),
                mcp: (): Promise<AttachedEnvironmentMcpResult> => {
                    calls++;
                    throw new AttachedEnvironmentFailure('denied', 'Tool refused');
                },
            },
        );
        try {
            const oversized: AttachedEnvironmentMcpCall = {
                ...mcpCall,
                arguments: { x: 'a'.repeat(AttachedEnvironmentMcpLimit.JsonBytes) },
            };
            expect(
                await peer?.ask({
                    environmentId: host.id,
                    requestId: 'oversized',
                    operation: oversized,
                }),
            ).toMatchObject({ kind: 'error', code: 'failed' });
            expect(calls).toBe(0);
            expect(
                await peer?.ask({
                    environmentId: host.id,
                    requestId: 'refused',
                    operation: mcpCall,
                }),
            ).toEqual({ kind: 'error', code: 'denied', message: 'Tool refused' });
            expect(calls).toBe(1);
        } finally {
            await host.detach();
        }
    });

    it('aborts in-flight MCP operations on disconnect', async (): Promise<void> => {
        const connected: NexaClient = await connect(false, false, false, false, false, false, true);
        const started: PromiseWithResolvers<AbortSignal> = Promise.withResolvers();
        const finish: PromiseWithResolvers<void> = Promise.withResolvers();
        const host: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            mcpAttachment,
            {
                ...handlers(),
                mcp: async (_operation, context): Promise<AttachedEnvironmentMcpResult> => {
                    started.resolve(context.signal);
                    await finish.promise;
                    return mcpAnswer;
                },
            },
            { key: 'stable' },
        );
        try {
            void peer?.ask({ environmentId: host.id, requestId: 'pending', operation: mcpCall });
            const signal: AbortSignal = await started.promise;
            connected.close();
            await expect.poll((): boolean => signal.aborted).toBe(true);
        } finally {
            finish.resolve();
            await host.detach();
        }
        expect(peer?.answers).toEqual([]);
    });

    it('restricts replica servers to their source and cancels work when the source detaches', async (): Promise<void> => {
        const connected: NexaClient = await connect(false, true, false, false, false, false, true);
        const started: PromiseWithResolvers<AbortSignal> = Promise.withResolvers();
        const served: AttachedEnvironmentHandlers = {
            ...handlers(),
            mcp: async (_operation, context): Promise<AttachedEnvironmentMcpResult> => {
                started.resolve(context.signal);
                await new Promise<void>((resolve): void =>
                    context.signal.addEventListener('abort', (): void => resolve(), { once: true }),
                );
                return mcpAnswer;
            },
        };
        const source: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            mcpAttachment,
            served,
            { replicas: new FakeReplicas() },
        );
        const replica: AttachedEnvironmentHost = await AttachedEnvironmentHost.attach(
            connected,
            { ...mcpAttachment, replicaOf: source.id, mcpServers: ['catalog', 'new'] },
            served,
        );
        try {
            expect(peer?.attachments[1]?.params['mcpServers']).toEqual(['catalog']);
            void peer?.ask({ environmentId: replica.id, requestId: 'run', operation: mcpCall });
            const signal: AbortSignal = await started.promise;
            await source.detach();
            expect(signal.aborted).toBe(true);
            expect(peer?.answers).toEqual([]);
            expect(
                await peer?.ask({
                    environmentId: replica.id,
                    requestId: 'ended',
                    operation: mcpCall,
                }),
            ).toMatchObject({ kind: 'error', code: 'unsupported' });
        } finally {
            await source.detach();
            await replica.detach();
        }
    });
});
