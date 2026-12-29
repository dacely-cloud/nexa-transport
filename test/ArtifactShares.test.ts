// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Method } from 'nexa-protocol/gateway/Method.js';
import { methodValidators, type MethodValidation } from 'nexa-protocol/schema/MethodValidators.js';
import type { ArtifactShareDescriptor } from 'nexa-protocol/artifacts/ArtifactShareTypes.js';
import { artifactShareDescriptor } from 'nexa-protocol/schema/Validators.js';
import {
    ArtifactShareVisibility,
    ArtifactSnapshotIdentity,
    NexaClient,
    type ArtifactOwnedShare,
    type ArtifactShareStatus,
    type ArtifactShareTarget,
    type ArtifactSnapshotPublication,
    type ArtifactSnapshotSource,
} from '../src/networking/NexaClient.js';
import { TransportErrorCode } from '../src/networking/TransportError.js';
import { hello, TestGateway, type Request } from './Support.js';

const target: ArtifactShareTarget = {
    sessionId: 'account::conversation-1',
    attachmentId: '51d6879f-0e84-4adb-9af6-2dcaf40bdb01',
};

const descriptor: ArtifactShareDescriptor = {
    filename: 'Portfolio.zip',
    mimeType: 'application/zip',
    byteLength: 214,
    website: true,
};

const next: string = `${String(1_765_000_000_000)}.${'a'.repeat(64)}`;
const owned: ArtifactOwnedShare = { target, descriptor, token: 'A'.repeat(43) };

it('validates owner requests and the separate artifact-only HTTP descriptor', (): void => {
    const get: MethodValidation = methodValidators[Method.ArtifactsShareGet];
    const set: MethodValidation = methodValidators[Method.ArtifactsShareSet];
    expect(get.params(target)).toBe(true);
    expect(get.params({ ...target, ownerId: 'somebody' })).toBe(false);
    expect(get.params({ ...target, attachmentId: 'not-a-uuid' })).toBe(false);
    expect(set.params({ ...target, visibility: 'link' })).toBe(true);
    expect(set.params({ ...target, visibility: 'public' })).toBe(false);
    expect(set.result({ visibility: 'private', token: 'x'.repeat(43) })).toBe(false);
    expect(set.result({ visibility: 'link', token: null })).toBe(false);
    expect(set.result({ visibility: 'link', token: 'too-short' })).toBe(false);
    expect(artifactShareDescriptor(descriptor)).toBe(true);
    expect(artifactShareDescriptor({ ...descriptor, sessionId: target.sessionId })).toBe(false);
    expect(artifactShareDescriptor({ ...descriptor, filename: 'private/Portfolio.zip' })).toBe(
        false,
    );
    expect(artifactShareDescriptor({ ...descriptor, filename: 'private\\Portfolio.zip' })).toBe(
        false,
    );
    expect(artifactShareDescriptor({ ...descriptor, mimeType: 'image/png\n' })).toBe(false);
    expect(artifactShareDescriptor({ ...descriptor, byteLength: 0.1 })).toBe(false);
    expect(artifactShareDescriptor({ ...descriptor, website: false })).toBe(false);
});

it('validates the owner share list without accepting a caller-selected principal', (): void => {
    const list: MethodValidation = methodValidators[Method.ArtifactsShareList];
    const maximum: readonly ArtifactOwnedShare[] = Array.from(
        { length: 256 },
        (): ArtifactOwnedShare => owned,
    );
    expect(list.params({})).toBe(true);
    expect(list.params({ principalId: 'another-owner' })).toBe(false);
    expect(list.params(null)).toBe(false);
    expect(list.params({ after: next })).toBe(true);
    expect(list.params({ after: 'elsewhere' })).toBe(false);
    expect(list.result({ shares: [] })).toBe(true);
    expect(list.result({ shares: maximum, next })).toBe(true);
    expect(list.result({ shares: [...maximum, owned] })).toBe(false);
    expect(list.result({ shares: [owned], principalId: 'owner' })).toBe(false);
    expect(list.result({ shares: [{ ...owned, ownerId: 'owner' }] })).toBe(false);
    expect(list.result({ shares: [{ ...owned, token: '.'.repeat(43) }] })).toBe(false);
    expect(
        list.result({ shares: [{ ...owned, target: { ...target, attachmentId: 'invalid' } }] }),
    ).toBe(false);
    expect(
        list.result({
            shares: [{ ...owned, descriptor: { ...descriptor, filename: 'folder/Portfolio.zip' } }],
        }),
    ).toBe(false);
});

it('lists active shares with an empty request and the gateway owner context', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    let client: NexaClient | undefined;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(
            JSON.stringify({ id: request.id, ok: true, result: { shares: [owned], next } }),
        );
    };
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsArtifactShareList).toBe(true);
        await expect(client.listArtifactShares({ after: next })).resolves.toEqual({
            shares: [owned],
            next,
        });
        expect(gateway.requests.at(-1)).toMatchObject({
            method: Method.ArtifactsShareList,
            params: { after: next },
        });
    } finally {
        client?.close();
        await gateway.close();
    }
});

it('reads, shares, rotates and revokes through the authenticated SDK', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const hidden: ArtifactShareStatus = {
        visibility: ArtifactShareVisibility.Private,
        token: null,
    };
    const first: string = 'A'.repeat(43);
    const rotated: string = 'Q'.repeat(43);
    let saved: ArtifactShareStatus = hidden;
    let client: NexaClient | undefined;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        if (request.method === 'artifacts.share.set') {
            saved =
                request.params['visibility'] === ArtifactShareVisibility.Private
                    ? hidden
                    : { visibility: ArtifactShareVisibility.Link, token: first };
        } else if (request.method === 'artifacts.share.rotate') {
            saved = { visibility: ArtifactShareVisibility.Link, token: rotated };
        }
        socket.send(JSON.stringify({ id: request.id, ok: true, result: saved }));
    };
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsArtifactShares).toBe(true);
        expect(await client.getArtifactShare(target)).toEqual(hidden);
        await expect(
            client.setArtifactShare({ ...target, visibility: ArtifactShareVisibility.Link }),
        ).resolves.toEqual({
            visibility: ArtifactShareVisibility.Link,
            token: first,
        });
        expect(await client.rotateArtifactShare(target)).toEqual({
            visibility: ArtifactShareVisibility.Link,
            token: rotated,
        });
        expect(
            await client.setArtifactShare({
                ...target,
                visibility: ArtifactShareVisibility.Private,
            }),
        ).toEqual(hidden);
        expect(gateway.requests.slice(1).map((request: Request): string => request.method)).toEqual(
            [
                Method.ArtifactsShareGet,
                Method.ArtifactsShareSet,
                Method.ArtifactsShareRotate,
                Method.ArtifactsShareSet,
            ],
        );
    } finally {
        client?.close();
        await gateway.close();
    }
});

it('does not send sharing calls to a gateway that does not advertise them', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway({
        ...hello,
        features: {
            ...hello.features,
            methods: hello.features.methods.filter(
                (method: string): boolean => !method.startsWith('artifacts.share.'),
            ),
        },
    });
    let client: NexaClient | undefined;
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsArtifactShares).toBe(false);
        expect(client.supportsArtifactShareList).toBe(false);
        await expect(client.getArtifactShare(target)).rejects.toMatchObject({
            code: TransportErrorCode.Protocol,
        });
        await expect(client.listArtifactShares()).rejects.toMatchObject({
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

it('sends only a bounded raw snapshot and returns its stable owner revision', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway({
        ...hello,
        features: { ...hello.features, binaryMedia: true },
    });
    const source: ArtifactSnapshotSource = {
        sessionId: target.sessionId,
        filename: 'example.html',
        mimeType: 'text/html',
    };
    const bytes: Uint8Array = new TextEncoder().encode('<main>Selected source</main>');
    const revision: ArtifactShareTarget = await ArtifactSnapshotIdentity.target(source, bytes);
    const reply: ArtifactSnapshotPublication = {
        target: revision,
        share: { visibility: 'link', token: 'A'.repeat(43) },
    };
    let client: NexaClient | undefined;
    gateway.handler = (socket: WebSocket, request: Request): void => {
        socket.send(JSON.stringify({ id: request.id, ok: true, result: reply }));
    };
    try {
        client = await NexaClient.connect({ url: await gateway.url(), reconnect: false });
        expect(client.supportsArtifactSnapshots).toBe(true);
        expect(await client.publishArtifactSnapshot(source, bytes)).toEqual(reply);
        expect(gateway.requests.at(-1)).toMatchObject({
            method: Method.ArtifactsSharePublishSnapshot,
            params: { ...source, data: bytes },
        });
        await expect(client.publishArtifactSnapshot(source, new Uint8Array())).rejects.toThrow();
        expect(gateway.requests).toHaveLength(2);
    } finally {
        client?.close();
        await gateway.close();
    }
});
