// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { afterEach, expect, it } from 'vitest';
import type { WebSocket as ServerSocket } from 'ws';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { JsonValue } from 'nexa-protocol/json/JsonValue.js';
import { NexaClient } from '../src/networking/NexaClient.js';
import { hello, TestGateway, type Request } from './Support.js';

let gateway: TestGateway | undefined;
let client: NexaClient | undefined;

afterEach(async (): Promise<void> => {
    client?.close();
    await gateway?.close();
    client = undefined;
    gateway = undefined;
});

it('sends deeply nested plain JSON as text on a binary-media gateway', async (): Promise<void> => {
    gateway = new TestGateway({ ...hello, features: { ...hello.features, binaryMedia: true } });
    const received: Request[] = [];
    gateway.handler = (socket: ServerSocket, request: Request): void => {
        received.push(request);
        socket.send(
            JSON.stringify({
                id: request.id,
                ok: true,
                result: { ok: true, path: 'nexa.json', key: 'workflow.deep' },
            }),
        );
    };
    client = await NexaClient.connect({ url: await gateway.url() });
    let value: JsonValue = 'leaf';
    for (let depth: number = 0; depth < 30; depth++) {
        value = { child: value };
    }
    await client.call(Method.ConfigSet, { key: 'workflow.deep', value });
    expect(received.map((request: Request): unknown => request.params['value'])).toEqual([value]);
});
