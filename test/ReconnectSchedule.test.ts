// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import { ReconnectSchedule } from '../src/networking/ReconnectSchedule.js';

it('keeps trying every few seconds for about a minute, then up to every half minute', (): void => {
    const longest: readonly number[] = Array.from({ length: 32 }, (_: unknown, index: number) =>
        ReconnectSchedule.delayMs(index + 1, 1),
    );
    expect(longest.slice(0, 5)).toEqual([500, 1000, 2000, 3000, 3000]);
    const quick: readonly number[] = longest.filter((delay: number): boolean => delay <= 3000);
    const average: number = quick.reduce((sum: number, delay: number) => sum + delay * 0.75, 0);
    expect(average).toBeGreaterThan(50_000);
    expect(average).toBeLessThan(65_000);
    expect(longest.slice(quick.length)).toEqual([6000, 12_000, 24_000, 30_000, 30_000]);
});

it('spreads the clients of one gateway over half of each step', (): void => {
    expect(ReconnectSchedule.delayMs(10, 0)).toBe(1500);
    expect(ReconnectSchedule.delayMs(10, 0.5)).toBe(2250);
});
