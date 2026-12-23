// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { EventRevision } from 'nexa-protocol/gateway/EventRevision.js';
import { expect, it } from 'vitest';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TestGateway } from './Support.js';

it('names the event revision of its own reader in every hello', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const client: NexaClient = await NexaClient.connect({
        url: await gateway.url(),
        reconnect: false,
        client: { id: 'app', version: '1', platform: 'web' },
    });
    try {
        expect(gateway.requests[0]).toMatchObject({
            method: 'connect',
            params: { client: { id: 'app', eventRevision: EventRevision.Current } },
        });
    } finally {
        client.close();
        await gateway.close();
    }
});
