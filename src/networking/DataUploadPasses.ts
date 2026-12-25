// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { DataUploadPass } from 'nexa-protocol/analytics/ConversationUploadRequests.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { HelloOk } from 'nexa-protocol/gateway/ProtocolTypes.js';
import type { ClientConnection } from './ClientConnection.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** A pass with the account whose connection it was issued on. */
export interface DataUploadGrant {
    readonly pass: string;
    readonly principalId: string;
    /** Until when requests may start with it. */
    readonly usableUntilMs: number;
}

/** What one connection's handshake answered for, and the pass asked for on it. */
interface ConnectionGrant {
    readonly hello: HelloOk;
    readonly grant: Promise<DataUploadGrant>;
    /** The grant once it arrived. */
    arrived: DataUploadGrant | null;
}

/**
 * The upload pass of the current connection, shared by the uploads that start on it.
 *
 * @remarks
 * It is asked for once per connection and again shortly before it expires, and it stays in memory
 * only. A pass acts for the account that was signed in when it was issued, so none outlives its
 * connection here: after a reconnect, which may have signed in another account, uploads that start
 * get a pass of the new connection.
 */
export class DataUploadPasses {
    /** The time before its expiry from which a pass is not used for a new request. */
    static readonly #marginMs: number = 60_000;
    readonly #connection: ClientConnection;
    #current: ConnectionGrant | null = null;

    /** Asks over `connection`. */
    public constructor(connection: ClientConnection) {
        this.#connection = connection;
    }

    /**
     * A pass of the account that is connected now.
     *
     * @param refused - The pass a gateway just refused, which is not returned again.
     */
    public async get(refused?: string): Promise<DataUploadGrant> {
        const current: ConnectionGrant | null = this.#current;
        if (
            current !== null &&
            this.#connection.connected &&
            current.hello === this.#connection.hello &&
            (current.arrived === null ||
                (current.arrived.pass !== refused && current.arrived.usableUntilMs > Date.now()))
        ) {
            return await current.grant;
        }
        const { hello }: ClientConnection = this.#connection;
        const asked: ConnectionGrant = { hello, grant: this.#ask(hello), arrived: null };
        this.#current = asked;
        try {
            asked.arrived = await asked.grant;
            return asked.arrived;
        } catch (error: unknown) {
            if (this.#current === asked) {
                this.#current = null;
            }
            throw error;
        }
    }

    /** Whether the client is restoring its lost connection now. */
    public get restoring(): boolean {
        return this.#connection.reconnecting;
    }

    /**
     * Waits while the client restores a lost connection.
     *
     * @returns Whether there was anything to wait for. A connection that is closed for good is not
     * waited for; the next request says so.
     */
    public async restored(signal: AbortSignal): Promise<boolean> {
        signal.throwIfAborted();
        if (!this.restoring) {
            return false;
        }
        const over: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const stop = (): void => over.reject(signal.reason);
        const back: () => void = this.#connection.onReconnect((): void => over.resolve(undefined));
        const gone: () => void = this.#connection.onClose((): void => {
            if (!this.restoring) {
                over.resolve(undefined);
            }
        });
        signal.addEventListener('abort', stop, { once: true });
        try {
            await over.promise;
            return true;
        } finally {
            signal.removeEventListener('abort', stop);
            back();
            gone();
        }
    }

    /**
     * Asks for a pass.
     *
     * @throws {TransportError} In words for the person when the gateway does not know passes yet,
     * as in the minutes in which the website is newer than its gateway.
     */
    async #ask(hello: HelloOk): Promise<DataUploadGrant> {
        if (!hello.features.methods.includes(Method.DataUploadPass)) {
            throw new TransportError(
                TransportErrorCode.Protocol,
                'Files are being updated. Try again in a few minutes.',
            );
        }
        const { pass, expiresAtMs }: DataUploadPass = await this.#connection.call(
            Method.DataUploadPass,
            {},
        );
        return {
            pass,
            principalId: hello.auth.principalId,
            usableUntilMs: Number(expiresAtMs) - DataUploadPasses.#marginMs,
        };
    }
}
