// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import { expect, it } from 'vitest';
import type { InboundAttachment } from 'nexa-protocol/gateway/AttachmentTypes.js';
import type { SessionHistoryRecord } from 'nexa-protocol/gateway/HistoryTypes.js';
import { NexaMedia } from '../src/media/NexaMedia.js';
import { HistoryRecordDecoder } from '../src/networking/HistoryRecordDecoder.js';

/** One journal line holding a minimal event record. */
function line(id: string): string {
    const record: SessionHistoryRecord = {
        id,
        at: 1,
        kind: 'event',
        data: { streamId: 'stream', event: { type: 'text', text: id } },
    };
    return JSON.stringify(record) + '\n';
}

it('keeps records after an early break for the next write', (): void => {
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    const first: string[] = [];
    for (const record of decoder.write(line('a') + line('b'))) {
        first.push(record.id);
        break;
    }
    expect(first).toEqual(['a']);
    expect([...decoder.write(line('c'))].map((record): string => record.id)).toEqual(['b', 'c']);
    decoder.finish();
});

it('refuses to finish with records that were never read', (): void => {
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    for (const record of decoder.write(line('a') + line('b'))) {
        expect(record.id).toBe('a');
        break;
    }
    expect((): void => decoder.finish()).toThrow('Incomplete saved history record');
});

it.each(['notes.constructor', 'a.__proto__', 'x.toString'])(
    'types %s as generic binary rather than an inherited object member',
    async (name: string): Promise<void> => {
        const attachment: InboundAttachment = await NexaMedia.document(
            new Blob([new Uint8Array([1, 2, 3])]),
            name,
        );
        const source: unknown = attachment.type === 'document' ? attachment.source : null;
        expect(source).toMatchObject({ kind: 'base64', mediaType: 'application/octet-stream' });
    },
);

/**
 * The quick-decision status saved in session 21174d27 on 2026-11-30: its activity note carries the
 * whole decision (306 characters), which the 300-character bound of nexa-protocol 0ea7803 rejected.
 */
function quickDecision(id: string, detail: string): string {
    return (
        JSON.stringify({
            id,
            at: 1796082116929,
            kind: 'event',
            data: {
                streamId: '2157cdf7-1107-4fb9-aace-73140dd7d754',
                event: {
                    type: 'status',
                    status: 'quick-decision',
                    detail,
                    activity: {
                        type: 'turn-activity',
                        phase: 'understanding',
                        detail,
                        elapsedSeconds: 0,
                    },
                },
            },
        }) + '\n'
    );
}

const savedDecision: string =
    'Plan the steps and how to verify the result. Relevant skill: roblox game. Suggested tools include connector_select_host, connector_mcp_servers, connector_mcp_call. Select maestro-win11-01, discover Roblox Studio MCP tools, then build the house. Check connector_mcp_servers for available Roblox tools first.';

it('returns the saved quick-decision record whose complete note overran the old bound', (): void => {
    expect(savedDecision.length).toBe(306);
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    const records: SessionHistoryRecord[] = [
        ...decoder.write(line('before') + quickDecision('decision', savedDecision) + line('after')),
    ];
    decoder.finish();
    expect(records.map((record: SessionHistoryRecord): string => record.id)).toEqual([
        'before',
        'decision',
        'after',
    ]);
    expect(decoder.unreadableCount).toBe(0);
});

it('withholds a record the protocol rejects and keeps the rest of the conversation', (): void => {
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    const records: SessionHistoryRecord[] = [
        ...decoder.write(
            line('before') + quickDecision('too-long', 'x'.repeat(1001)) + line('after'),
        ),
    ];
    decoder.finish();
    expect(records.map((record: SessionHistoryRecord): string => record.id)).toEqual([
        'before',
        'after',
    ]);
    expect(decoder.unreadable).toEqual([
        { line: 2, reason: 'invalid', id: 'too-long', after: 'before' },
    ]);
});

it('withholds malformed lines, unsafe timestamps and repeated ids without returning their content', (): void => {
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    const unsafe: string = line('unsafe').replace('"at":1', `"at":${Number.MAX_SAFE_INTEGER + 2}`);
    const records: SessionHistoryRecord[] = [
        ...decoder.write(`{not json\n${line('a')}${unsafe}${line('a')}${line('b')}`),
    ];
    decoder.finish();
    expect(records.map((record: SessionHistoryRecord): string => record.id)).toEqual(['a', 'b']);
    expect(decoder.unreadable).toEqual([
        { line: 1, reason: 'malformed' },
        { line: 3, reason: 'invalid', id: 'unsafe', after: 'a' },
        { line: 4, reason: 'duplicate', id: 'a', after: 'a' },
    ]);
});

it('counts every withheld line but describes only the first 64, without long ids', (): void => {
    const decoder: HistoryRecordDecoder = new HistoryRecordDecoder();
    const long: string = 'i'.repeat(257);
    const invalid: string = `${JSON.stringify({ id: long, at: 1, kind: 'event', data: {} })}\n`;
    const records: SessionHistoryRecord[] = [...decoder.write(invalid.repeat(70) + line('kept'))];
    decoder.finish();
    expect(records.map((record: SessionHistoryRecord): string => record.id)).toEqual(['kept']);
    expect(decoder.unreadableCount).toBe(70);
    expect(decoder.unreadable).toHaveLength(64);
    expect(decoder.unreadable[0]).toEqual({ line: 1, reason: 'invalid' });
});
