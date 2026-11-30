// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type { SessionHistoryRecord } from 'nexa-protocol/gateway/HistoryTypes.js';
import { historyRecord } from 'nexa-protocol/schema/Validators.js';

/** Why a saved line was withheld from the records a read returns. */
export const UnreadableHistoryReason = {
    /** The line is not JSON. */
    Malformed: 'malformed',
    /** The record does not satisfy the protocol this client was built with. */
    Invalid: 'invalid',
    /** An earlier line in the same read already carried this record id. */
    Duplicate: 'duplicate',
} as const;

/** Why a saved line was withheld from the records a read returns. */
export type UnreadableHistoryReason =
    (typeof UnreadableHistoryReason)[keyof typeof UnreadableHistoryReason];

/**
 * A saved line that was withheld because it could not be trusted.
 *
 * @remarks
 * Nothing from the line's content is returned except an identifier that is a short string, so a
 * caller can report where it was without rendering or acting on untrusted data.
 */
export interface UnreadableHistoryRecord {
    /** One-based line number within this read. */
    readonly line: number;
    readonly reason: UnreadableHistoryReason;
    /** The line's own record id, when it is a string of at most 256 characters. */
    readonly id?: string;
    /** The id of the last record this read returned before the line, if any. */
    readonly after?: string;
}

/**
 * Frames journal lines by scanning new input only, with coalesced retained text segments.
 *
 * @remarks
 * Every line is validated against the protocol before it is returned. A line that is not JSON,
 * fails validation, has an unsafe timestamp or repeats an earlier id is withheld and described in
 * {@link unreadable} instead of failing the whole read: one saved record written by a server bug,
 * or by a newer server than this client, must not make the rest of a conversation unreadable. The
 * withheld line is never parsed into a returned record. Framing failures still fail the read,
 * because they mean the byte stream itself is incomplete.
 */
export class HistoryRecordDecoder {
    static readonly #segmentSize: number = 16 * 1024;
    /** Descriptions kept per read; {@link unreadableCount} still counts every withheld line. */
    static readonly #describedLimit: number = 64;
    static readonly #idLimit: number = 256;
    readonly #segments: string[] = [];
    readonly #seen: Set<string> = new Set();
    readonly #unreadable: UnreadableHistoryRecord[] = [];
    #unreadableCount: number = 0;
    #line: number = 0;
    #last: string | undefined;
    #tail: string = '';
    /** Input after the last yielded record when a consumer stopped iterating early. */
    #unread: string = '';

    /** The first withheld lines of this read, in order. */
    public get unreadable(): readonly UnreadableHistoryRecord[] {
        return this.#unreadable;
    }

    /** How many lines this read withheld, including those beyond the described ones. */
    public get unreadableCount(): number {
        return this.#unreadableCount;
    }

    /**
     * Yields complete validated records without rescanning the unfinished record prefix.
     *
     * @remarks
     * A consumer that stops iterating early keeps the rest of its input for the next `write`, so
     * no record is skipped.
     */
    public *write(text: string): Generator<SessionHistoryRecord, void> {
        const input: string = this.#unread + text;
        this.#unread = '';
        let offset: number = 0;
        try {
            for (;;) {
                const newline: number = input.indexOf('\n', offset);
                if (newline === -1) {
                    this.#append(input.slice(offset));
                    offset = input.length;
                    return;
                }
                this.#append(input.slice(offset, newline));
                this.#segments.push(this.#tail);
                const line: string = this.#segments.join('');
                this.#segments.length = 0;
                this.#tail = '';
                offset = newline + 1;
                this.#line += 1;
                let record: unknown;
                try {
                    record = JSON.parse(line);
                } catch {
                    /** The line is described as malformed below and never returned. */
                    record = undefined;
                }
                if (record === undefined) {
                    this.#withhold(UnreadableHistoryReason.Malformed, undefined);
                    continue;
                }
                if (!historyRecord(record) || !Number.isSafeInteger(record.at)) {
                    this.#withhold(UnreadableHistoryReason.Invalid, record);
                    continue;
                }
                if (this.#seen.has(record.id)) {
                    this.#withhold(UnreadableHistoryReason.Duplicate, record);
                    continue;
                }
                this.#seen.add(record.id);
                this.#last = record.id;
                yield record;
            }
        } finally {
            if (offset < input.length) {
                this.#unread = input.slice(offset);
            }
        }
    }

    /** A snapshot boundary must terminate a complete journal line that was fully read. */
    public finish(): void {
        if (this.#tail.length !== 0 || this.#segments.length !== 0 || this.#unread.length !== 0) {
            throw new Error('Incomplete saved history record');
        }
    }

    /** Records a withheld line without keeping any of its content beyond a short identifier. */
    #withhold(reason: UnreadableHistoryReason, record: unknown): void {
        this.#unreadableCount += 1;
        if (this.#unreadable.length >= HistoryRecordDecoder.#describedLimit) {
            return;
        }
        const id: unknown =
            typeof record === 'object' && record !== null && 'id' in record ? record.id : undefined;
        this.#unreadable.push({
            line: this.#line,
            reason,
            ...(typeof id === 'string' && id.length <= HistoryRecordDecoder.#idLimit ? { id } : {}),
            ...(this.#last === undefined ? {} : { after: this.#last }),
        });
    }

    /** Tiny pages cannot retain one string/array entry per page; each segment holds 16 Ki characters. */
    #append(text: string): void {
        let offset: number = 0;
        while (offset < text.length) {
            const count: number = Math.min(
                HistoryRecordDecoder.#segmentSize - this.#tail.length,
                text.length - offset,
            );
            this.#tail += text.slice(offset, offset + count);
            offset += count;
            if (this.#tail.length === HistoryRecordDecoder.#segmentSize) {
                this.#segments.push(this.#tail);
                this.#tail = '';
            }
        }
    }
}
