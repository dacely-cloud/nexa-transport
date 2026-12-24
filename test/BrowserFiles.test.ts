// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TestGateway, type Request } from './Support.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import { methodValidators } from 'nexa-protocol/schema/MethodValidators.js';

it('exposes bounded browser RPCs without accepting caller-selected host or account authority', (): void => {
    const assignment: string = 'a'.repeat(64);
    expect(methodValidators[Method.WorkspaceFilesList].params({ path: '' })).toBe(true);
    expect(
        methodValidators[Method.WorkspaceFilesList].params({
            path: '',
            workspaceId: 'owned-chat-workspace',
        }),
    ).toBe(true);
    expect(
        methodValidators[Method.WorkspaceFilesList].params({ path: '', location: 'account' }),
    ).toBe(true);
    expect(methodValidators[Method.WorkspaceFilesList].params({ path: '', location: 'vm' })).toBe(
        true,
    );
    expect(methodValidators[Method.WorkspaceFilesList].params({ path: '', location: '/etc' })).toBe(
        false,
    );
    expect(
        methodValidators[Method.WorkspaceFilesRename].params({
            path: 'draft.txt',
            destination: 'final.txt',
            assignment,
        }),
    ).toBe(true);
    expect(
        methodValidators[Method.WorkspaceFilesRemove].params({
            path: 'folder',
            assignment,
            location: 'vm',
        }),
    ).toBe(true);
    expect(
        methodValidators[Method.WorkspaceFilesRename].params({ path: 'draft.txt', assignment }),
    ).toBe(false);
    expect(
        methodValidators[Method.WorkspaceFilesRemove].params({
            path: 'folder',
            assignment,
            root: '/etc',
        }),
    ).toBe(false);
    for (const extra of [{ root: '/etc' }, { userId: 'other' }, { machineId: 'other' }]) {
        expect(methodValidators[Method.WorkspaceFilesList].params({ path: '', ...extra })).toBe(
            false,
        );
    }
    expect(
        methodValidators[Method.WorkspaceFilesList].result({
            assignment,
            entries: [],
            nextCursor: null,
        }),
    ).toBe(true);
});

it('changes a folder through the public websocket client', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const assignment: string = 'a'.repeat(64);
    gateway.handler = (socket: WebSocket, request: Request): void => {
        const result: JsonValue =
            request.method === 'workspace.files.list'
                ? { assignment, entries: [], nextCursor: null }
                : { ok: true };
        socket.send(JSON.stringify({ id: request.id, ok: true, result }));
    };
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
    });
    try {
        const page = await client.call(Method.WorkspaceFilesList, { path: '' });
        expect(page.assignment).toBe(assignment);
        const rename = {
            assignment,
            path: 'folder',
            destination: 'renamed',
            workspaceId: 'owned-project',
        } as const;
        const remove = { assignment, path: 'renamed', location: 'vm' } as const;
        await client.call(Method.WorkspaceFilesMkdir, { assignment, path: 'folder' });
        await client.call(Method.WorkspaceFilesRename, rename);
        await client.call(Method.WorkspaceFilesRemove, remove);
        expect(
            gateway.requests.slice(-2).map((request: Request): JsonValue => request.params),
        ).toEqual([rename, remove]);
    } finally {
        client.close();
        await gateway.close();
    }
});
