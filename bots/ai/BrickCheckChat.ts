/**
 * One owner's direct reply (#2280). Only an Orbit delivery can be opened here and only from the chat it belongs to.
 * The tool sees the delivered words for this answer. No transcript, source id or callback goes into conversation memory.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { MatrixEvent } from '../matrix/MatrixEvent';
import type { AdminApiService, DeliveredCheck, DeliveredCheckRecord } from '../server/AdminApiService';
import { hideSecrets } from '../server/hideSecretsInChat';

interface CheckReply {
    botId: string;
    userId: string;
    replyTo?: unknown;
    botUserId: string;
    roomId: string;
    stillTheirs: () => boolean;
    read: (eventId: string) => Promise<MatrixEvent | null>;
}

type Reader = Partial<Pick<AdminApiService, 'deliveredCheck'>>;
const turns = new AsyncLocalStorage<{ turn?: CheckReply }>();

/** Work started by a tool must not retain the conversation after this reply finishes. */
export async function withCheckReply<T>(context: CheckReply, run: () => Promise<T>): Promise<T> {
    const scope: { turn?: CheckReply } = { turn: context };
    try {
        return await turns.run(scope, run);
    } finally {
        delete scope.turn;
    }
}

// Orbit creates UUIDs for all three tables. Event ids are Matrix identifiers, never arbitrary user text.
// https://spec.matrix.org/latest/appendices/#identifiers, and Orbit's existing deliveredSchema (255 bytes).
const uuid = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
const eventId = (id: unknown): id is string => typeof id === 'string' && id.length <= 255 && /^\$[a-z0-9._+=/-]+(?::[a-z0-9.:\[\]-]+)?$/i.test(id);
const unavailable = { error: 'That delivered message or item cannot be confirmed in this chat. Do not guess or change anything.' };
function validMessage(message: DeliveredCheck): boolean {
    return uuid(message.itemId) && uuid(message.runId) && eventId(message.deliveredEventId) &&
        typeof message.deliveredAt === 'string' && Number.isFinite(Date.parse(message.deliveredAt)) &&
        Number.isSafeInteger(message.raisedCount) && message.raisedCount >= 0 && Array.isArray(message.records);
}

function matches(record: DeliveredCheckRecord, message: DeliveredCheck): boolean {
    return uuid(record.id) && (record.lastActionId === null || uuid(record.lastActionId)) &&
        record.toldRunId === message.runId && record.toldEventId === message.deliveredEventId &&
        Number.isSafeInteger(record.index) && record.index >= 0 && record.index < message.raisedCount &&
        Number.isSafeInteger(record.version) && record.version > 0 &&
        ['open', 'got_it', 'done', 'remind'].includes(record.settlement);
}

export async function readCheck(admin: Reader, botId: string, userId: string): Promise<Record<string, unknown>> {
    const turn = turns.getStore()?.turn;
    if (!turn || turn.botId !== botId || turn.userId !== userId || !admin.deliveredCheck || !eventId(turn.replyTo)) return unavailable;
    const current = () => turns.getStore()?.turn === turn && turn.stillTheirs();
    try {
        if (!current()) return unavailable;
        const reply = await admin.deliveredCheck(botId, userId, turn.replyTo);
        if (!current() || !reply.ok || !Array.isArray(reply.messages) || reply.messages.length !== 1) return unavailable;
        const found = reply.messages[0];
        if (!validMessage(found) || found.deliveredEventId !== turn.replyTo || !found.records.every((row) => matches(row, found))) return unavailable;
        const event = await turn.read(turn.replyTo);
        if (!current() || !event || event.type !== 'm.room.message' || event.sender !== turn.botUserId || event.room_id !== turn.roomId ||
            event.event_id !== turn.replyTo || event.unsigned?.redacted_because || event.content?.msgtype !== 'm.text') return unavailable;
        const check = event.content['universe.check'];
        if (check?.v !== 1 || check.itemId !== found.itemId || check.runId !== found.runId ||
            !Array.isArray(check.items) || check.items.length !== found.raisedCount) return unavailable;
        const body = event.content.body;
        if (typeof body !== 'string' || !body.trim()) return unavailable;
        return {
            id: found.itemId, run_id: found.runId, at: found.deliveredAt, message: hideSecrets(body),
            items: found.records.map((record) => ({ item: record.index + 1, state: record.settlement, remind_at: record.remindAt })),
        };
    } catch {
        return unavailable;
    }
}
