// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadPass } from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { ClientConnection } from './ClientConnection.js';

/**
 * The upload pass of one connection, shared by all its uploads.
 *
 * @remarks
 * It is asked for once and again shortly before it expires, and it stays in memory only.
 */
export class DataUploadPasses {
    /** The time before its expiry from which a pass is not used for a new request. */
    static readonly #marginMs: number = 60_000;
    readonly #connection: ClientConnection;
    #pass: DataUploadPass | null = null;
    #asking: Promise<DataUploadPass> | null = null;

    /** Asks over `connection`. */
    public constructor(connection: ClientConnection) {
        this.#connection = connection;
    }

    /**
     * A pass for the next request.
     *
     * @param refused - The pass a gateway just refused, which is not returned again.
     */
    public async get(refused?: string): Promise<string> {
        const held: DataUploadPass | null = this.#pass;
        if (
            held !== null &&
            held.pass !== refused &&
            Number(held.expiresAtMs) - DataUploadPasses.#marginMs > Date.now()
        ) {
            return held.pass;
        }
        this.#asking ??= this.#ask();
        return (await this.#asking).pass;
    }

    async #ask(): Promise<DataUploadPass> {
        try {
            this.#pass = await this.#connection.call(Method.DataUploadPass, {});
            return this.#pass;
        } finally {
            this.#asking = null;
        }
    }
}
