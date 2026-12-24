// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

/**
 * How long a client waits before each try to restore a lost connection.
 *
 * @remarks
 * A gateway that restarts is usually back within half a minute, and a long step would keep people
 * waiting after it is. So the steps stay short for about the first minute and grow after it. They are counted by
 * tries and not by the clock, because a device that slept has not tried anything meanwhile. A
 * random share of every step keeps the clients of one gateway from returning in the same moment.
 */
export class ReconnectSchedule {
    static readonly #firstMs: number = 500;
    static readonly #quickMs: number = 3000;
    static readonly #slowMs: number = 30_000;
    /** With an average wait of 2.25 s each, these tries take about a minute. */
    static readonly #quickTries: number = 27;

    /**
     * The wait before one try.
     *
     * @param attempt - The number of the try since the connection was lost, from 1
     * @param random - A random number from 0 up to 1
     * @returns Milliseconds, from half of the step up to the whole step
     */
    public static delayMs(attempt: number, random: number): number {
        const later: number = attempt - ReconnectSchedule.#quickTries;
        const step: number =
            later > 0
                ? Math.min(ReconnectSchedule.#slowMs, ReconnectSchedule.#quickMs * 2 ** later)
                : Math.min(
                      ReconnectSchedule.#quickMs,
                      ReconnectSchedule.#firstMs * 2 ** (attempt - 1),
                  );
        return step * (0.5 + random * 0.5);
    }

    /**
     * The wait before the next ticket for a gateway that did not answer.
     *
     * @param taken - The tickets already taken without an answer, from 1
     * @returns Milliseconds, doubling up to half a minute
     */
    public static unansweredMs(taken: number): number {
        return Math.min(ReconnectSchedule.#slowMs, ReconnectSchedule.#firstMs * 2 ** taken);
    }
}
