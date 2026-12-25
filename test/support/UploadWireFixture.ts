// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import type {
    DataUploadAnswer,
    DataUploadDestination,
    DataUploadHead,
} from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import type { ConversationDataFile } from 'nexa-protocol/analytics/ConversationUploadTypes.js';
import { DataUploadFrame } from 'nexa-protocol/analytics/DataUploadFrame.js';
import type { WireError } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { DataUploadFailure } from '../../src/networking/DataUploadFailure.js';
import { NexaClient } from '../../src/networking/NexaClient.js';
import { hello, TestGateway, type HttpRequest, type Request } from '../Support.js';

/** An existing conversation; no real account, host or workspace is contacted. */
export const intoChat: DataUploadDestination = {
    context: {
        sessionId: 'chat',
        selectionRevision: 'c'.repeat(64),
        ownerSha256: 'd'.repeat(64),
    },
};

/** One upload request as a gateway reads it. */
export interface SentPart {
    readonly head: DataUploadHead;
    readonly bytes: Uint8Array;
    readonly request: HttpRequest;
}

/** Answers one upload request, or leaves it open. */
export type PartHandler = (part: SentPart, response: ServerResponse) => void;

/** Reads an upload request's body, or fails the test on one that is not framed. */
function sentPart(request: HttpRequest): SentPart {
    const length: number | undefined = DataUploadFrame.headLength(request.body);
    const end: number = DataUploadFrame.prefixBytes + (length ?? 0);
    const head: DataUploadHead | undefined = DataUploadFrame.head(
        request.body.subarray(DataUploadFrame.prefixBytes, end),
    );
    if (length === undefined || head === undefined) {
        throw new Error('An upload request is not framed');
    }
    return { head, bytes: request.body.subarray(end), request };
}

/** A gateway that issues passes and hands upload requests to its test. */
export class UploadPeer {
    /** Upload requests in the order their last byte arrived. */
    public readonly parts: SentPart[] = [];
    /** How long the passes this gateway issues last. */
    public passMs: number = 1_800_000;
    /** How often a client opened a connection for files before it had one. */
    public opened: number = 0;
    /** Answers the next upload requests. */
    public answer: PartHandler = (): void => {};
    #passes: number = 0;

    private constructor(
        public readonly gateway: TestGateway,
        public readonly client: NexaClient,
    ) {
        gateway.handler = (socket: WebSocket, request: Request): void => {
            if (request.method === 'data.upload.pass') {
                this.#passes += 1;
            }
            const result: object =
                request.method === 'data.upload.pass'
                    ? {
                          pass: `pass-${String(this.#passes)}-`.padEnd(80, 'p'),
                          expiresAtMs: String(Date.now() + this.passMs),
                      }
                    : { ok: true };
            socket.send(JSON.stringify({ id: request.id, ok: true, result }));
        };
        gateway.httpHandler = (request: HttpRequest, response: ServerResponse): void => {
            if (request.method === 'HEAD') {
                this.opened += 1;
                response.writeHead(204).end();
                return;
            }
            const part: SentPart = sentPart(request);
            this.parts.push(part);
            this.answer(part, response);
        };
    }

    /** Starts a gateway whose client signs in again, as `accounts` in turn, when its connection ends. */
    public static async signingInAs(
        accounts: readonly string[],
        /** What a sign-in waits for, as while the gateway restarts. */
        away: () => Promise<undefined> = (): Promise<undefined> => Promise.resolve(undefined),
        /** The methods the gateway of the given sign-in, counted from zero, says it knows. */
        methods: (sign: number) => readonly string[] = (): readonly string[] =>
            hello.features.methods,
    ): Promise<UploadPeer> {
        const gateway: TestGateway = new TestGateway();
        let next: number = 0;
        const url: string = await gateway.url();
        return new UploadPeer(
            gateway,
            await NexaClient.connect({
                url,
                tokenProvider: async (): Promise<string> => {
                    await away();
                    const principalId: string = accounts[next] ?? 'nobody';
                    gateway.greeting = {
                        ...hello,
                        features: { ...hello.features, methods: methods(next) },
                        auth: { ...hello.auth, principalId },
                    };
                    next += 1;
                    return 'ticket-' + principalId;
                },
            }),
        );
    }

    /** Ends the client's connection and waits until it is signed in again. */
    public async signInAgain(): Promise<void> {
        const restored: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const stop: () => void = this.client.onReconnect((): void => restored.resolve(undefined));
        this.gateway.disconnect();
        await restored.promise;
        stop();
    }

    /** Starts a gateway with one connected client. */
    public static async open(): Promise<UploadPeer> {
        const gateway: TestGateway = new TestGateway();
        return new UploadPeer(
            gateway,
            await NexaClient.connect({ url: await gateway.url(), reconnect: false }),
        );
    }

    /** Methods the client called after its handshake. */
    public methods(): readonly string[] {
        return this.gateway.requests
            .map((request: Request): string => request.method)
            .filter((method: string): boolean => method !== 'connect');
    }

    /** Offsets of the received requests, lowest first. */
    public offsets(): readonly number[] {
        return this.parts
            .map((part: SentPart): number => Number(part.head.offset))
            .toSorted((left: number, right: number): number => left - right);
    }

    /** Closes both ends. */
    public async close(): Promise<void> {
        this.client.close();
        await this.gateway.close();
    }
}

/** The stored file a request's head describes. */
export function storedFile(head: DataUploadHead): ConversationDataFile {
    return {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        filename: head.filename,
        byteLength: head.byteLength,
        context:
            'context' in head.target
                ? head.target.context
                : {
                      sessionId: 'new-chat',
                      selectionRevision: 'a'.repeat(64),
                      ownerSha256: 'b'.repeat(64),
                  },
        state: 'complete',
        offset: head.byteLength,
        path: `/workspace/${head.filename}`,
        sha256: null,
    };
}

/** Accepts a request. */
export function accept(response: ServerResponse, answer: DataUploadAnswer): void {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
}

/** Refuses a request as a gateway does. */
export function refuse(response: ServerResponse, status: number, error: WireError): void {
    response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error }));
}

/** The failure of an upload that must not succeed. */
export async function failedUpload(
    upload: Promise<ConversationDataFile>,
): Promise<DataUploadFailure> {
    try {
        await upload;
    } catch (error: unknown) {
        if (error instanceof DataUploadFailure) {
            return error;
        }
        throw error;
    }
    throw new Error('Expected an upload failure');
}
