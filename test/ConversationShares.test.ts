// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Method } from 'nexa-protocol/gateway/Method.js';
import { methodValidators, type MethodValidation } from 'nexa-protocol/schema/MethodValidators.js';
import { conversationShareDescriptor } from 'nexa-protocol/schema/Validators.js';
import {
    ArtifactShareVisibility,
    NexaClient,
    type ConversationOwnedShare,
    type ConversationShareDescriptor,
    type ConversationShareStatus,
    type ConversationShareTarget,
} from '../src/networking/NexaClient.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import { hello, TestGateway, type Request } from './Support.js';

const target: ConversationShareTarget = { sessionId: 'account::conversation-1' };

const descriptor: ConversationShareDescriptor = {
    title: 'Trip planning',
    createdAt: 1_765_000_000_000,
    sharedAt: 1_765_000_360_000,
    byteLength: 4_096,
    files: [
        {
            id: '51d6879f-0e84-4adb-9af6-2dcaf40bdb01',
            filename: 'route.png',
            mimeType: 'image/png',
            byteLength: 214,
        },
    ],
};

const next: string = `${String(1_765_000_000_000)}.${'a'.repeat(64)}`;
const owned: ConversationOwnedShare = {
    target,
    title: 'Trip planning',
    sharedAt: 1_765_000_360_000,
    files: 300,
    token: 'A'.repeat(43),
};

it('validates owner requests and the public conversation descriptor', (): void => {
    const get: MethodValidation = methodValidators[Method.SessionsShareGet];
    const set: MethodValidation = methodValidators[Method.SessionsShareSet];
    const update: MethodValidation = methodValidators[Method.SessionsShareUpdate];
    expect(get.params(target)).toBe(true);
    expect(get.params({ ...target, ownerId: 'somebody' })).toBe(false);
    expect(get.params({ sessionId: '' })).toBe(false);
    expect(update.params(target)).toBe(true);
    expect(set.params({ ...target, visibility: 'link' })).toBe(true);
    expect(set.params({ ...target, visibility: 'public' })).toBe(false);
    expect(set.result({ visibility: 'link', token: 'x'.repeat(43), sharedAt: 1 })).toBe(true);
    expect(set.result({ visibility: 'link', token: 'x'.repeat(43) })).toBe(false);
    expect(set.result({ visibility: 'link', token: null, sharedAt: 1 })).toBe(false);
    expect(set.result({ visibility: 'private', token: null })).toBe(true);
    expect(set.result({ visibility: 'private', token: 'x'.repeat(43) })).toBe(false);
    expect(conversationShareDescriptor(descriptor)).toBe(true);
    expect(conversationShareDescriptor({ ...descriptor, title: null })).toBe(true);
    expect(conversationShareDescriptor({ ...descriptor, sessionId: target.sessionId })).toBe(false);
    expect(conversationShareDescriptor({ ...descriptor, byteLength: 0 })).toBe(false);
    expect(conversationShareDescriptor({ ...descriptor, sharedAt: 0.5 })).toBe(false);
    expect(conversationShareDescriptor({ ...descriptor, title: 'x'.repeat(513) })).toBe(false);
});

it('validates the owner list without accepting a caller-selected principal', (): void => {
    const list: MethodValidation = methodValidators[Method.SessionsShareList];
    const maximum: readonly ConversationOwnedShare[] = Array.from(
        { length: 256 },
        (): ConversationOwnedShare => owned,
    );
    expect(list.params({})).toBe(true);
    expect(list.params({ principalId: 'another-owner' })).toBe(false);
    expect(list.params({ after: next })).toBe(true);
    expect(list.params({ after: 'elsewhere' })).toBe(false);
    expect(list.result({ shares: maximum, next })).toBe(true);
    expect(list.result({ shares: [...maximum, owned] })).toBe(false);
    expect(list.result({ shares: [{ ...owned, token: '.'.repeat(43) }] })).toBe(false);
    expect(list.result({ shares: [{ ...owned, ownerId: 'owner' }] })).toBe(false);
});

it('reads, shares, updates, rotates, lists and revokes through the authenticated SDK', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const hidden: ConversationShareStatus = {
        visibility: ArtifactShareVisibility.Private,
        token: null,
    };
    const first: string = 'A'.repeat(43);
    const rotated: string = 'Q'.repeat(43);
    let saved: ConversationShareStatus = hidden;
    let client: NexaClient | undefined;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.method === 'sessions.share.list') {
            socket.send(
                JSON.stringify({ id: request.id, ok: true, result: { shares: [owned], next } }),
            );
            return;
        }
        if (request.method === 'sessions.share.set') {
            saved =
                request.params['visibility'] === ArtifactShareVisibility.Private
                    ? hidden
                    : { visibility: ArtifactShareVisibility.Link, token: first, sharedAt: 10 };
        } else if (request.method === 'sessions.share.update') {
            saved = { visibility: ArtifactShareVisibility.Link, token: first, sharedAt: 20 };
        } else if (request.method === 'sessions.share.rotate') {
            saved = { visibility: ArtifactShareVisibility.Link, token: rotated, sharedAt: 20 };
        }
        socket.send(JSON.stringify({ id: request.id, ok: true, result: saved }));
    };
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsConversationShares).toBe(true);
        expect(await client.getConversationShare(target)).toEqual(hidden);
        expect(
            await client.setConversationShare({
                ...target,
                visibility: ArtifactShareVisibility.Link,
            }),
        ).toEqual({ visibility: ArtifactShareVisibility.Link, token: first, sharedAt: 10 });
        expect(await client.updateConversationShare(target)).toEqual({
            visibility: ArtifactShareVisibility.Link,
            token: first,
            sharedAt: 20,
        });
        expect(await client.rotateConversationShare(target)).toEqual({
            visibility: ArtifactShareVisibility.Link,
            token: rotated,
            sharedAt: 20,
        });
        await expect(client.listConversationShares()).resolves.toEqual({
            shares: [owned],
            next,
        });
        expect(
            await client.setConversationShare({
                ...target,
                visibility: ArtifactShareVisibility.Private,
            }),
        ).toEqual(hidden);
        expect(gateway.requests.slice(1).map((request: Request): string => request.method)).toEqual(
            [
                Method.SessionsShareGet,
                Method.SessionsShareSet,
                Method.SessionsShareUpdate,
                Method.SessionsShareRotate,
                Method.SessionsShareList,
                Method.SessionsShareSet,
            ],
        );
        expect(
            gateway.requests.find(
                (request: Request): boolean => request.method === 'sessions.share.list',
            )?.params,
        ).toEqual({});
    } finally {
        client?.close();
        await gateway.close();
    }
});

it('does not send conversation sharing calls to a gateway that does not advertise them', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway({
        ...hello,
        features: {
            ...hello.features,
            methods: hello.features.methods.filter(
                (method: string): boolean => !method.startsWith('sessions.share.'),
            ),
        },
    });
    let client: NexaClient | undefined;
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsConversationShares).toBe(false);
        await expect(client.getConversationShare(target)).rejects.toMatchObject({
            code: TransportErrorCode.Protocol,
        });
        expect(gateway.requests.map((request: Request): string => request.method)).toEqual([
            Method.Connect,
        ]);
    } finally {
        client?.close();
        await gateway.close();
    }
});
