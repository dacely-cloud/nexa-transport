import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { WebSocketServer, WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AskResult } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import type { HelloOk } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import { BinaryChunks } from 'nexa-protocol/media/BinaryChunks.js';
import { BinaryEnvelope } from 'nexa-protocol/media/BinaryEnvelope.js';
import { methodValidators } from 'nexa-protocol/schema/MethodValidators.js';
/** Minimal protocol-v2 hello fixture independent of the client implementation. */
export const hello: HelloOk = {
    type: 'hello-ok',
    protocol: 2,
    minProtocol: 2,
    server: { version: 'test', connId: 'test' },
    features: {
        attachments: true,
        methods: Object.keys(methodValidators),
        events: ['turn.event', 'turn.end'],
        methodScopes: {},
    },
    auth: { principalId: 'test', method: 'token', scopes: ['admin'] },
    policy: {
        maxPayloadBytes: 16_777_216,
        maxBufferedBytes: 16_777_216,
        preHandshakeMaxBytes: 65_536,
        heartbeatMs: 0,
    },
    snapshot: { agents: [], uptimeMs: 0 },
};
/** Terminal turn result. */
export const result: AskResult = {
    turnId: 'turn',
    text: 'finished',
    reasoning: '',
    finishReason: 'stop',
    usage: { inputTokens: 1, outputTokens: 2 },
    iterations: 1,
    conversationId: null,
    sessionKey: 'test::main',
};
/** Validated request captured by the protocol peer. */
export interface Request {
    readonly id: string;
    readonly method: string;
    readonly params: Readonly<Record<string, JsonValue>>;
}
/** One plain HTTP request received on the gateway's port, with its whole body. */
export interface HttpRequest {
    readonly method: string;
    readonly url: string;
    readonly headers: IncomingMessage['headers'];
    readonly body: Buffer;
}
/** A real websocket peer, and plain HTTP on the same port, with deliberately programmable responses. */
export class TestGateway {
    readonly #http: Server;
    readonly #server: WebSocketServer;
    /** Captured request order. */
    public readonly requests: Request[] = [];
    /** Upgrade targets, captured to detect credentials leaking into URLs. */
    public readonly upgradeUrls: string[] = [];
    /** Handler used after the connect handshake. */
    public handler: (socket: WebSocket, request: Request) => void = (): void => {};
    /** Refuses the connect handshake with this answer. */
    public refusal: WireError | undefined;
    /** Captured plain HTTP requests in arrival order. */
    public readonly httpRequests: HttpRequest[] = [];
    /** Answers a plain HTTP request once its whole body arrived. */
    public httpHandler: (request: HttpRequest, response: ServerResponse) => void = (
        _request: HttpRequest,
        response: ServerResponse,
    ): void => {
        response.writeHead(404).end();
    };
    /** Decides about each new WebSocket connection; a refused one is answered with 503. */
    public admits: () => boolean = (): boolean => true;
    /** Opens an ephemeral loopback port; each handshake is answered with the greeting set then. */
    public constructor(public greeting: HelloOk = hello) {
        this.#http = createServer((incoming: IncomingMessage, response: ServerResponse): void => {
            const chunks: Buffer[] = [];
            incoming.on('data', (chunk: Buffer): void => {
                chunks.push(chunk);
            });
            incoming.on('end', (): void => {
                const request: HttpRequest = {
                    method: incoming.method ?? '',
                    url: incoming.url ?? '',
                    headers: incoming.headers,
                    body: Buffer.concat(chunks),
                };
                this.httpRequests.push(request);
                this.httpHandler(request, response);
            });
        });
        this.#http.listen(0, '127.0.0.1');
        this.#server = new WebSocketServer({
            server: this.#http,
            verifyClient: (
                _info: unknown,
                decide: (admitted: boolean, status?: number) => void,
            ): void => decide(this.admits(), 503),
        });
        this.#server.on('connection', (socket: WebSocket, request: IncomingMessage): void => {
            this.upgradeUrls.push(request.url ?? '');
            socket.send(
                JSON.stringify({
                    event: 'connect.challenge',
                    seq: 1,
                    data: { nonce: 'challenge', ts: 1, protocol: 2, minProtocol: 2 },
                }),
            );
            const chunks: BinaryChunks = new BinaryChunks();
            socket.on('close', (): void => chunks.clear());
            socket.on('message', (raw: Buffer, binary: boolean): void => {
                const complete: ArrayBuffer | null = binary
                    ? chunks.accept(Uint8Array.from(raw).buffer)
                    : null;
                if (binary && complete === null) {
                    return;
                }
                const request: unknown =
                    complete === null
                        ? JSON.parse(raw.toString())
                        : BinaryEnvelope.decode(complete, BinaryChunks.MAX_TRANSFER_BYTES);
                if (!isRequest(request)) {
                    throw new Error('Invalid test request');
                }
                this.requests.push(request);
                if (request.method === 'connect') {
                    if (request.params['nonce'] !== 'challenge') {
                        socket.close();
                        return;
                    }
                    socket.send(
                        JSON.stringify(
                            this.refusal === undefined
                                ? { id: request.id, ok: true, result: this.greeting }
                                : { id: request.id, ok: false, error: this.refusal },
                        ),
                    );
                } else {
                    this.handler(socket, request);
                }
            });
        });
    }
    /** Waits for a usable endpoint. */
    public async url(): Promise<string> {
        if (this.#http.address() === null) {
            await new Promise<void>((resolve): void => {
                this.#http.once('listening', resolve);
            });
        }
        const address: AddressInfo | string | null = this.#http.address();
        if (address === null || typeof address === 'string') {
            throw new Error('Missing test address');
        }
        return `ws://127.0.0.1:${address.port}`;
    }
    /** Sends one event to every connected client, as its next message. */
    public broadcast(event: string, data: unknown): void {
        for (const client of this.#server.clients) {
            client.send(JSON.stringify({ event, seq: 2, data }));
        }
    }
    /** Drops every connection as a network fault does; the listener stays. */
    public disconnect(): void {
        for (const client of this.#server.clients) {
            client.terminate();
        }
    }
    /** Releases every socket and the listener. */
    public async close(): Promise<void> {
        this.disconnect();
        await new Promise<void>((resolve, reject): void => {
            this.#server.close((error?: Error): void => {
                if (error !== undefined) {
                    reject(error);
                } else {
                    resolve();
                }
            });
        });
        this.#http.closeAllConnections();
        await new Promise<void>((resolve, reject): void => {
            this.#http.close((error?: Error): void => {
                if (error !== undefined) {
                    reject(error);
                } else {
                    resolve();
                }
            });
        });
    }
}
/** Narrows test peer input at its JSON boundary. */
function isRequest(value: unknown): value is Request {
    return (
        typeof value === 'object' &&
        value !== null &&
        'id' in value &&
        typeof value.id === 'string' &&
        'method' in value &&
        typeof value.method === 'string' &&
        'params' in value &&
        typeof value.params === 'object' &&
        value.params !== null
    );
}
