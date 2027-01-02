/**
 * A Stop while the record is slow to answer, or pressed on another bot server: what waited before it goes, what came after
 * it stays, and a reply whose finish already won is not stopped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryReplyRecords, RunningReplies, type ReplyRecords } from '../server/ReplyRecords';
import { alreadyFinishedLine, SharedTurns, type MidReplyAction } from '../server/SharedTurn';

const OWNER = { botId: 'bot', chat: '!dm:matrix.test', askerId: '@alice:matrix.test' };

const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => (open = resolve));
    return { open, closed };
};

/** Records whose `stop` answers only when let. */
function slowStop(records: ReplyRecords, until: Promise<void>): ReplyRecords {
    return { ...records, stop: async (replyId, askerId) => (await until, records.stop(replyId, askerId)) };
}

const hooks = (said: string[], action: MidReplyAction, message: string) => ({
    classify: async () => ({ action, message }),
    say: async (line: string) => void said.push(line),
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => vi.restoreAllMocks());

describe('a Stop and the reply that finishes meanwhile', () => {
    it('does not stop a reply whose finish reached the record first', async () => {
        const records = createMemoryReplyRecords();
        const answered = gate();
        const replies = new RunningReplies({ ...records, finish: async (id) => {
            const ended = await records.finish(id);
            await answered.closed;
            return ended;
        } });
        const running = replies.begin(OWNER, 'task');
        await settle();
        const words = running.stoppedFirst();
        await expect(replies.stop(running.replyId, OWNER.askerId)).resolves.toBe('nothing');
        answered.open();
        await expect(words).resolves.toBe(false);
        expect(running.signal.aborted).toBe(false);
        running.close();
    });

    it('stops a reply whose Stop reached the record before its finish', async () => {
        const records = createMemoryReplyRecords();
        const sent = gate();
        const replies = new RunningReplies({ ...records, finish: async (id) => (await sent.closed, records.finish(id)) });
        const running = replies.begin(OWNER, 'task');
        await settle();
        const words = running.stoppedFirst();
        await expect(replies.stop(running.replyId, OWNER.askerId)).resolves.toBe('here');
        sent.open();
        await expect(words).resolves.toBe(true);
        running.close();
    });
});

describe('quick answers waiting behind a reply', () => {
    it('are not said while a Stop is being settled, and those from before it are dropped', async () => {
        const answered = gate();
        const turns = new SharedTurns(slowStop(createMemoryReplyRecords(), answered.closed));
        const said: string[] = [];
        const turn = turns.begin(OWNER, 'task');
        await settle();
        turns.arrive({ id: '$a', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true }, hooks(said, 'answer', 'A minute.'));
        await settle();
        const stopping = turns.stop(OWNER.chat, OWNER.askerId, turn.running.replyId);
        const ending = turn.end();
        await settle();
        expect(said).toEqual([]);
        answered.open();
        await Promise.all([stopping, ending]);
        expect(said).toEqual([]);
        await expect(turns.verdictFor('$a')).resolves.toEqual({ take: 'done' });
    });

    it('to a message from after the Stop are still said', async () => {
        const turns = new SharedTurns(createMemoryReplyRecords());
        const said: string[] = [];
        const turn = turns.begin(OWNER, 'task');
        await settle();
        const slow = gate();
        turns.arrive(
            { id: '$stop', chat: OWNER.chat, askerId: OWNER.askerId, words: 'leave it please', plain: true },
            { classify: async () => (await slow.closed, { action: 'cancel' as const, message: 'Stopped.' }), say: async (line: string) => void said.push(line) }
        );
        turns.arrive({ id: '$after', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true }, hooks(said, 'answer', 'A minute.'));
        await settle();
        slow.open();
        await settle();
        await turn.end();
        expect(said).toEqual(['A minute.', 'Stopped.']);
    });

    it('to a later reply are not taken by a Stop pressed again for an earlier one', async () => {
        const records = createMemoryReplyRecords();
        const turns = new SharedTurns({ ...records, stop: async (replyId, askerId) => (await records.stop(replyId, askerId), 'stopped') });
        const said: string[] = [];
        const first = turns.begin(OWNER, 'first');
        await turns.stop(OWNER.chat, OWNER.askerId, first.running.replyId);
        await first.end();
        const second = turns.begin(OWNER, 'second');
        await settle();
        turns.arrive({ id: '$b', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true }, hooks(said, 'answer', 'A minute.'));
        await settle();
        await turns.stop(OWNER.chat, OWNER.askerId, first.running.replyId);
        await second.end();
        expect(said).toEqual(['A minute.']);
    });

    it('that do not reach the chat leave the message to be answered as usual', async () => {
        const turns = new SharedTurns(createMemoryReplyRecords());
        const turn = turns.begin(OWNER, 'task');
        await settle();
        turns.arrive(
            { id: '$a', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true },
            { classify: async () => ({ action: 'answer' as const, message: 'A minute.' }), say: async () => false }
        );
        await settle();
        await turn.end();
        await expect(turns.asksNothing('$a')).resolves.toBe(false);
        await expect(turns.verdictFor('$a')).resolves.toEqual({ take: 'reply' });
    });

    it('stay when the reply is only changed', async () => {
        const turns = new SharedTurns(createMemoryReplyRecords());
        const said: string[] = [];
        const turn = turns.begin(OWNER, 'task');
        await settle();
        turns.arrive({ id: '$a', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true }, hooks(said, 'answer', 'A minute.'));
        turns.arrive({ id: '$b', chat: OWNER.chat, askerId: OWNER.askerId, words: 'in Arabic', plain: true }, hooks(said, 'update', ''));
        await settle();
        expect(turn.running.signal.aborted).toBe(true);
        await turn.end();
        expect(said).toEqual(['A minute.']);
    });

    it('are dropped on the server writing the reply when the Stop was pressed on another', async () => {
        const records = createMemoryReplyRecords();
        const writer = new SharedTurns(records);
        const other = new SharedTurns(records);
        const said: string[] = [];
        const turn = writer.begin(OWNER, 'task');
        await settle();
        writer.arrive({ id: '$a', chat: OWNER.chat, askerId: OWNER.askerId, words: 'how long?', plain: true }, hooks(said, 'answer', 'A minute.'));
        await settle();
        await other.stop(OWNER.chat, OWNER.askerId, turn.running.replyId, async (id, keepWaiting) => writer.stoppedElsewhere(id, keepWaiting));
        expect(turn.running.signal.aborted).toBe(true);
        await turn.end();
        expect(said).toEqual([]);
        await expect(writer.verdictFor('$a')).resolves.toEqual({ take: 'done' });
    });
});

describe('a Stop still being weighed when the next reply is being written', () => {
    it('says the one it meant had finished, and the next one is left alone', async () => {
        const turns = new SharedTurns(createMemoryReplyRecords());
        const said: string[] = [];
        const first = turns.begin(OWNER, 'task');
        await settle();
        const slow = gate();
        turns.arrive(
            { id: '$stop', chat: OWNER.chat, askerId: OWNER.askerId, words: 'leave it please', plain: true },
            { ...hooks(said, 'cancel', 'Stopped.'), classify: async () => (await slow.closed, { action: 'cancel', message: 'Stopped.' }) }
        );
        await first.end();
        const next = turns.begin(OWNER, 'another task');
        await settle();
        slow.open();
        await expect(turns.verdictFor('$stop')).resolves.toEqual({ take: 'done' });
        await settle();
        expect(next.running.signal.aborted).toBe(false);
        expect(next.writing).toBe(true);
        expect(said).toEqual([alreadyFinishedLine('leave it please')]);
        await next.end();
    });
});
