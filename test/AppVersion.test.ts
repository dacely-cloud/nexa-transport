// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import { NexaClient } from '../src/networking/NexaClient.js';
import { TestGateway } from './Support.js';

it('names the installed app in the hello, and only when the client has one', async (): Promise<void> => {
    const gateway: TestGateway = new TestGateway();
    const url: string = await gateway.url();
    const identity = { id: 'app', version: '1', platform: 'web' } as const;
    const website: NexaClient = await NexaClient.connect({
        url,
        reconnect: false,
        client: identity,
    });
    const installed: NexaClient = await NexaClient.connect({
        url,
        reconnect: false,
        client: { ...identity, app: '0.1.63' },
    });
    try {
        expect(gateway.requests[0]?.params['client']).not.toHaveProperty('app');
        expect(gateway.requests[1]?.params['client']).toHaveProperty('app', '0.1.63');
    } finally {
        website.close();
        installed.close();
        await gateway.close();
    }
});
