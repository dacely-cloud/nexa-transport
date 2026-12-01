// SPDX-FileCopyrightText: 2026 Dacely <business@dacely.com>
// SPDX-License-Identifier: LicenseRef-Proprietary

import type {
    SessionHistoryPage,
    SessionHistoryRange,
    SessionTurnReceiptParams,
} from 'nexa-protocol/gateway/HistoryTypes.js';
import { Method } from 'nexa-protocol/gateway/Method.js';
import type { TurnEndData } from 'nexa-protocol/gateway/ProtocolEventTypes.js';
import { historyRecord, sessionHistory } from 'nexa-protocol/schema/Validators.js';
import type { ClientConnection } from './ClientConnection.js';
import type { GatewayEvent, SavedHistorySnapshot } from './ClientEvents.js';
import { isConversationUnavailable } from './ConversationAccess.js';
import { SessionHistoryReader } from './SessionHistoryReader.js';

/** Reads a recent saved terminal receipt without replaying conversation events. */
export class SessionTerminalReader {
    /** Usual replies need just one suffix read. Long or fragmented records expand it in place. */
    static readonly #firstBytes: number = 32 * 1024;
    static readonly #maximumBytes: bigint = 1024n * 1024n;
    static readonly #maximumPages: number = 8;

    /** Reconciles an accepted input, allowing a delayed durable write without polling the live turn. */
    public static async receipt(
        client: ClientConnection,
        identity: SessionTurnReceiptParams,
        signal: AbortSignal,
    ): Promise<TurnEndData | undefined> {
        let checkpoint: PromiseWithResolvers<undefined> = Promise.withResolvers<undefined>();
        let lastBoundary: bigint = -1n;
        const unlisten: () => void = client.onEvent((event: GatewayEvent): void => {
            if (
                event.event === 'session.history' &&
                sessionHistory(event.data) &&
                event.data.sessionId === identity.id &&
                /^\d+$/.test(event.data.endCursor)
            ) {
                const end: bigint = BigInt(event.data.endCursor);
                if (end > lastBoundary) {
                    lastBoundary = end;
                    checkpoint.resolve(undefined);
                }
            }
        });
        try {
            let terminal: TurnEndData | undefined = await this.#receipt(client, identity, signal);
            if (terminal !== undefined) {
                return terminal;
            }
            await this.#wait(250, signal, checkpoint.promise);
            terminal = await this.#receipt(client, identity, signal);
            if (terminal !== undefined) {
                return terminal;
            }
            checkpoint = Promise.withResolvers<undefined>();
            // Keep the last eager probe delayed even if unrelated history advanced.
            await this.#wait(1500, signal);
            checkpoint = Promise.withResolvers<undefined>();
            terminal = await this.#receipt(client, identity, signal);
            while (terminal === undefined) {
                await this.#wait(undefined, signal, checkpoint.promise);
                // A running turn may checkpoint frequently. Coalesce a burst before probing.
                await this.#wait(500, signal);
                checkpoint = Promise.withResolvers<undefined>();
                terminal = await this.#receipt(client, identity, signal);
            }
            return terminal;
        } finally {
            unlisten();
        }
    }

    /** Reads only the saved terminal record whose authenticated input was accepted. */
    static async #receipt(
        client: ClientConnection,
        identity: SessionTurnReceiptParams,
        signal: AbortSignal,
    ): Promise<TurnEndData | undefined> {
        const request: AbortSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        try {
            return await this.#readReceipt(client, identity, request);
        } catch (error: unknown) {
            signal.throwIfAborted();
            if (isConversationUnavailable(error)) {
                throw error;
            }
            return undefined;
        }
    }

    static async #readReceipt(
        client: ClientConnection,
        identity: SessionTurnReceiptParams,
        signal: AbortSignal,
    ): Promise<TurnEndData | undefined> {
        signal.throwIfAborted();
        const range: SessionHistoryRange | null = await client.call(
            Method.SessionsTurnReceipt,
            identity,
            { signal },
        );
        if (range === null || !/^\d+$/.test(range.cursor) || !/^\d+$/.test(range.endCursor)) {
            return undefined;
        }
        const bytes: bigint = BigInt(range.endCursor) - BigInt(range.cursor);
        if (bytes <= 0n || bytes > BigInt(client.hello.policy.maxPayloadBytes)) {
            return undefined;
        }
        const snapshot: SavedHistorySnapshot = await SessionHistoryReader.snapshot(
            client,
            identity.id,
            range.cursor,
            range.endCursor,
            1,
            signal,
        );
        const [record] = snapshot.records;
        const historyId: string = `end:${identity.inputId}`;
        return snapshot.unreadableCount === 0 &&
            snapshot.records.length === 1 &&
            record?.kind === 'end' &&
            record.id === historyId &&
            record.data.streamId === identity.streamId &&
            (record.data.historyId === undefined || record.data.historyId === historyId) &&
            (record.data.historyAt === undefined || record.data.historyAt === record.at) &&
            (record.data.sessionId === undefined || record.data.sessionId === identity.id)
            ? { ...record.data, historyId, historyAt: record.at, sessionId: identity.id }
            : undefined;
    }

    /** Wakes on a checkpoint without retaining a timer after the stream ends. */
    static #wait(
        delay: number | undefined,
        signal: AbortSignal,
        checkpoint?: Promise<undefined>,
    ): Promise<void> {
        signal.throwIfAborted();
        return new Promise<void>((resolve): void => {
            const finish: () => void = (): void => {
                clearTimeout(timer);
                signal.removeEventListener('abort', finish);
                resolve();
            };
            const timer: ReturnType<typeof setTimeout> | undefined =
                delay === undefined ? undefined : setTimeout(finish, delay);
            signal.addEventListener('abort', finish, { once: true });
            void checkpoint?.then(finish);
        });
    }

    /** Returns a saved receipt for a transport-generated stream in the authorized conversation. */
    public static async read(
        client: ClientConnection,
        sessionId: string,
        streamId: string,
        signal: AbortSignal,
    ): Promise<TurnEndData | undefined> {
        const probe: SessionHistoryPage = await client.call(
            Method.SessionsTranscript,
            { id: sessionId, pageBytes: 1 },
            { signal },
        );
        if (probe.format !== 1 || !/^\d+$/.test(probe.endCursor)) {
            return undefined;
        }
        let upper: bigint = BigInt(probe.endCursor);
        const lower: bigint = upper > this.#maximumBytes ? upper - this.#maximumBytes : 0n;
        let span: bigint = BigInt(this.#firstBytes);
        let remaining: number = this.#maximumPages;
        let fragment: string = '';
        while (upper > lower && remaining > 0) {
            const start: bigint = upper - lower > span ? upper - span : lower;
            let cursor: bigint = start;
            const parts: string[] = [];
            while (cursor < upper && remaining > 0) {
                remaining -= 1;
                const limit: number = Number(upper - cursor);
                const page: SessionHistoryPage = await client.call(
                    Method.SessionsTranscript,
                    {
                        id: sessionId,
                        cursor: cursor.toString(),
                        endCursor: upper.toString(),
                        pageBytes: limit,
                    },
                    { signal },
                );
                if (
                    page.format !== 1 ||
                    page.endCursor !== upper.toString() ||
                    page.chunk.length > 4 * Math.ceil(limit / 3)
                ) {
                    return undefined;
                }
                const chunk: string = atob(page.chunk);
                cursor += BigInt(chunk.length);
                if (
                    chunk.length === 0 ||
                    cursor > upper ||
                    page.nextCursor !== (cursor < upper ? cursor.toString() : undefined)
                ) {
                    return undefined;
                }
                parts.push(chunk);
            }
            if (cursor !== upper) {
                return undefined;
            }
            parts.push(fragment);
            const raw: string = parts.join('');
            const first: number = raw.indexOf('\n');
            if (first >= 0) {
                const record: TurnEndData | undefined = this.#terminal(
                    raw,
                    start === 0n ? 0 : first + 1,
                    sessionId,
                    streamId,
                );
                if (record !== undefined) {
                    return record;
                }
            }
            fragment = first < 0 ? raw : raw.slice(0, first + 1);
            upper = start;
            span *= 2n;
        }
        return undefined;
    }

    /** Uses byte-level newline boundaries so a suffix can start in a UTF-8 sequence. */
    static #terminal(
        raw: string,
        offset: number,
        sessionId: string,
        streamId: string,
    ): TurnEndData | undefined {
        const decoder: TextDecoder = new TextDecoder('utf-8', { fatal: true });
        for (
            let end: number = raw.indexOf('\n', offset);
            end >= 0;
            end = raw.indexOf('\n', offset)
        ) {
            const line: string = raw.slice(offset, end);
            offset = end + 1;
            // The server serializes the record discriminator as canonical JSON.
            if (!line.includes('"kind":"end"')) {
                continue;
            }
            let value: unknown;
            try {
                const bytes: Uint8Array = Uint8Array.from(line, (char: string): number =>
                    char.charCodeAt(0),
                );
                value = JSON.parse(decoder.decode(bytes));
            } catch {
                continue;
            }
            if (
                historyRecord(value) &&
                value.kind === 'end' &&
                value.data.streamId === streamId &&
                (value.data.sessionId === undefined || value.data.sessionId === sessionId)
            ) {
                return { ...value.data, sessionId };
            }
        }
        return undefined;
    }
}
