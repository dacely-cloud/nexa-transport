// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

/**
 * The places a client's upload requests take turns on.
 *
 * @remarks
 * A person may drop hundreds of files at once. Every request gets through, but only
 * {@link places} are on the way together, first come first served. A waiting request has read
 * nothing of its file and uses no connection, so it costs neither memory nor the line. The number
 * is half of what a gateway takes from one account, so two devices of an account fit beside each
 * other.
 */
export class DataUploadQueue {
    /** Requests one client has on the way at the same time. */
    public static readonly places: number = 16;
    readonly #waiting: Set<() => void> = new Set();
    #taken: number = 0;

    /**
     * Runs `request` once a place is free and frees the place when it ends.
     *
     * @param waits - Called when no place is free now.
     * @throws The signal's reason when it aborts before the place came.
     */
    public async run<T>(
        signal: AbortSignal,
        waits: () => void,
        request: () => Promise<T>,
    ): Promise<T> {
        await this.#enter(signal, waits);
        try {
            return await request();
        } finally {
            this.#leave();
        }
    }

    async #enter(signal: AbortSignal, waits: () => void): Promise<void> {
        signal.throwIfAborted();
        if (this.#taken < DataUploadQueue.places) {
            this.#taken += 1;
            return;
        }
        waits();
        const turn: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        const admit = (): void => turn.resolve(undefined);
        const stop = (): void => {
            if (this.#waiting.delete(admit)) {
                turn.reject(signal.reason);
            }
        };
        this.#waiting.add(admit);
        signal.addEventListener('abort', stop, { once: true });
        try {
            await turn.promise;
        } finally {
            signal.removeEventListener('abort', stop);
        }
    }

    /** Hands the place to the request that waits longest. */
    #leave(): void {
        for (const admit of this.#waiting) {
            this.#waiting.delete(admit);
            admit();
            return;
        }
        this.#taken -= 1;
    }
}
