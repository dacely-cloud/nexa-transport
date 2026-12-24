// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { DATA_UPLOAD } from 'nexa-protocol/analytics/DataUploadLimits.js';
import { ReconnectSchedule } from './ReconnectSchedule.js';

/**
 * Asks whether a gateway is back before a client takes a single-use ticket for it.
 *
 * @remarks
 * Every ticket costs the ticket's issuer a database write, and one taken for a gateway that is still
 * away is lost. The question needs no sign-in and the gateway answers it without any other work. A
 * missing answer proves nothing: an older gateway, or a proxy that takes only sockets, does not answer
 * it either. So tickets are still taken then, at doubling intervals.
 */
export class GatewayPresence {
    static readonly #answerMs: number = 3000;
    #taken: number = 0;
    #dueAt: number = 0;

    /** Starts over once a connection stands. */
    public found(): void {
        this.#taken = 0;
        this.#dueAt = 0;
    }

    /**
     * Whether a ticket should be taken now.
     *
     * @param origin - The gateway's HTTP origin
     */
    public async worthTicket(origin: string): Promise<boolean> {
        if (await GatewayPresence.#answers(origin)) {
            return true;
        }
        const now: number = performance.now();
        if (now < this.#dueAt) {
            return false;
        }
        this.#taken += 1;
        this.#dueAt = now + ReconnectSchedule.unansweredMs(this.#taken);
        return true;
    }

    static async #answers(origin: string): Promise<boolean> {
        try {
            const response: Response = await fetch(origin + DATA_UPLOAD.path, {
                method: 'HEAD',
                cache: 'no-store',
                credentials: 'omit',
                redirect: 'error',
                signal: AbortSignal.timeout(GatewayPresence.#answerMs),
            });
            return response.status < 500;
        } catch {
            /** A gateway that is away, or a page that may not read its answer. */
            return false;
        }
    }
}
