// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { GatewayLimits } from 'nexa-protocol/gateway/GatewayLimits.js';
import { JsonFrameMemory } from 'nexa-protocol/media/JsonFrameMemory.js';
import { TransportError, TransportErrorCode } from './TransportError.js';

/** Only the immutable serialized answer waits. PendingRequests owns its deadline and cancellation. */
interface WaitingResponse {
    readonly payload: string;
    readonly size: number;
    readonly charge: number;
    readonly limit: number;
}

/** Pace concurrent attachment answers across all replicas served by one client. */
export class EnvironmentResponseBudget {
    readonly #active: Map<string, number> = new Map();
    readonly #waiting: Map<string, WaitingResponse> = new Map();
    #used: number = 0;
    #queued: number = 0;
    #scheduled: boolean = false;

    readonly #send: (id: string, payload: string, size: number) => void;

    public constructor(send: (id: string, payload: string, size: number) => void) {
        this.#send = send;
    }

    /** Include the native frame owner and leave room for the active turn alongside concurrent answers. */
    public submit(
        id: string,
        payload: string,
        encoded: Uint8Array,
        limits: Readonly<GatewayLimits>,
        maximumQueued: number,
    ): void {
        const size: number = encoded.byteLength;
        const ceiling: number = Math.min(
            limits.maxRequestBytes,
            limits.maxRequestBytesPerPrincipal ?? limits.maxRequestBytes,
        );
        let charge: number;
        try {
            charge = EnvironmentResponseBudget.#estimate(payload, encoded, ceiling);
        } catch (error: unknown) {
            if (!(error instanceof RangeError)) {
                throw error;
            }
            throw new TransportError(
                TransportErrorCode.Limit,
                'Environment answer exceeds gateway input memory',
            );
        }
        const limit: number = ceiling - Math.min(4 * 1024 * 1024, Math.floor(ceiling / 16));
        if (this.#waiting.size === 0 && (this.#used === 0 || charge <= limit - this.#used)) {
            this.#start(id, { payload, size, charge, limit });
            return;
        }
        if (size > maximumQueued - this.#queued) {
            throw new TransportError(TransportErrorCode.Limit, 'Environment answer queue is full');
        }
        this.#queued += size;
        this.#waiting.set(id, { payload, size, charge, limit });
    }

    /**
     * Large flat JSON answers are mostly string data. For serialized objects and arrays,
     * every container opener or comma accounts for at most a container, key and scalar.
     * Counting these delimiters inside strings can only overestimate. Fall back to the protocol
     * scanner near the ceiling or when there may be deep or structured content.
     */
    static #estimate(payload: string, encoded: Uint8Array, ceiling: number): number {
        if (encoded.byteLength >= 32768) {
            let delimiters: number = 0;
            for (const token of ['{', '[', ',']) {
                let offset: number = payload.indexOf(token);
                while (offset >= 0 && delimiters < 64) {
                    delimiters++;
                    offset = payload.indexOf(token, offset + 1);
                }
                if (delimiters >= 64) {
                    break;
                }
            }
            const upper: number = 7 * encoded.byteLength + 128 * (1 + 3 * delimiters) + 512;
            if (delimiters < 64 && upper <= ceiling) {
                return upper;
            }
        }
        return JsonFrameMemory.measure(encoded, ceiling - 512) + 512;
    }

    /** Pending requests are closed together on disconnect. Drain only after that synchronous cleanup. */
    public settle(id: string): void {
        const waiting: WaitingResponse | undefined = this.#waiting.get(id);
        if (waiting !== undefined) {
            this.#queued -= waiting.size;
            this.#waiting.delete(id);
        }
        const active: number | undefined = this.#active.get(id);
        if (active !== undefined) {
            this.#used -= active;
            this.#active.delete(id);
        }
        if (!this.#scheduled && this.#waiting.size > 0) {
            this.#scheduled = true;
            queueMicrotask((): void => this.#drain());
        }
    }

    #start(id: string, answer: WaitingResponse): void {
        this.#used += answer.charge;
        this.#active.set(id, answer.charge);
        this.#send(id, answer.payload, answer.size);
    }

    #drain(): void {
        this.#scheduled = false;
        for (const [id, answer] of this.#waiting) {
            if (this.#used > 0 && answer.charge > answer.limit - this.#used) {
                break;
            }
            this.#queued -= answer.size;
            this.#waiting.delete(id);
            this.#start(id, answer);
        }
    }
}
