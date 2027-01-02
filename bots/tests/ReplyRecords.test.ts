import { randomUUID } from 'crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryReplyRecords, createSharedReplyRecords, REPLY_RECORD_SECONDS, RunningReplies, type ReplyRecords } from '../server/ReplyRecords';

/** The same promises for the map's records and for the shared store's (a real Redis; CI gives one). */
function contract(name: string, make: () => { one: ReplyRecords; other: ReplyRecords }) {
    describe(name, () => {
        const who = () => ({ botId: 'bot-1', chat: `!room/${randomUUID()}:matrix.test`, askerId: 'uuid-sara' });

        it('a reply is open for its person until it ends', async () => {
            const { one } = make();
            const owner = who();
            expect(await one.openReply(owner)).toBeNull();
            const id = await one.open(owner);
            expect(await one.openReply(owner)).toBe(id);
            expect(await one.isStopped(id)).toBe(false);
            expect(await one.finish(id)).toBe('finished');
            expect(await one.openReply(owner)).toBeNull();
        });

        it('a Stop from another server stops it, and the writer is told', async () => {
            const { one, other } = make();
            const owner = who();
            const id = await one.open(owner);
            expect(await other.stop(id, owner.askerId)).toBe('stopped');
            expect(await one.isStopped(id)).toBe(true);
            expect(await one.finish(id)).toBe('stopped');
            expect(await one.openReply(owner)).toBeNull();
            // Pressed twice, it is still stopped
            expect(await other.stop(id, owner.askerId)).toBe('stopped');
        });

        it('a late Stop says already finished and never reaches the next reply', async () => {
            const { one } = make();
            const owner = who();
            const first = await one.open(owner);
            await one.finish(first);
            const next = await one.open(owner);
            expect(await one.stop(first, owner.askerId)).toBe('already-finished');
            expect(await one.isStopped(next)).toBe(false);
            expect(await one.openReply(owner)).toBe(next);
        });

        it('a newer reply keeps its place when the older one ends', async () => {
            const { one } = make();
            const owner = who();
            const older = await one.open(owner);
            const newer = await one.open(owner);
            await one.finish(older);
            expect(await one.openReply(owner)).toBe(newer);
        });

        it('says what an open reply is answering, and nothing once it ends', async () => {
            const { one, other } = make();
            const owner = who();
            const id = await one.open(owner, undefined, 'make me a game');
            expect(await other.taskOf(id)).toBe('make me a game');
            await one.finish(id);
            expect(await other.taskOf(id)).toBeNull();
        });

        it('only the person who asked can stop it', async () => {
            const { one } = make();
            const owner = who();
            const id = await one.open(owner);
            expect(await one.stop(id, 'uuid-adam')).toBe('not-theirs');
            expect(await one.finish(id)).toBe('finished');
        });

        it('a reply nobody knows has nothing to stop', async () => {
            const { one } = make();
            expect(await one.stop(randomUUID(), 'uuid-sara')).toBe('already-finished');
        });

        it('a Stop racing the last word: exactly one wins, and both sides agree', async () => {
            const { one, other } = make();
            for (let i = 0; i < 200; i++) {
                const owner = who();
                const id = await one.open(owner);
                const [stopped, ended] = await (i % 2
                    ? Promise.all([other.stop(id, owner.askerId), one.finish(id)])
                    : Promise.all([one.finish(id), other.stop(id, owner.askerId)]).then(([e, s]) => [s, e] as const));
                expect([stopped, ended]).toEqual(stopped === 'stopped' ? ['stopped', 'stopped'] : ['already-finished', 'finished']);
            }
        });
    });
}

contract('reply records on the map (one process)', () => {
    const records = createMemoryReplyRecords();
    return { one: records, other: records };
});

describe('reply records on the map', () => {
    it('lets an old record go, so the list does not grow for ever', async () => {
        let at = 0;
        const records = createMemoryReplyRecords(() => at);
        const owner = { botId: 'bot-1', chat: 'bubble-1', askerId: 'uuid-sara' };
        const id = await records.open(owner);
        at = REPLY_RECORD_SECONDS * 1000;
        await records.open({ ...owner, askerId: 'uuid-adam' });
        expect(await records.openReply(owner)).toBeNull();
        expect(await records.stop(id, owner.askerId)).toBe('already-finished');
    });
});

const URL = process.env.BOTS_TEST_REDIS_URL;
describe.runIf(!!URL)('reply records in the shared store (a real Redis)', () => {
    const first = createClient({ url: URL });
    const second = createClient({ url: URL });
    beforeAll(async () => {
        await Promise.all([first.connect(), second.connect()]);
    });
    afterAll(async () => {
        await Promise.all([first.quit(), second.quit()]);
    });
    contract('two bot servers', () => ({ one: createSharedReplyRecords(first as never), other: createSharedReplyRecords(second as never) }));
});

describe('a Stop and the reply that finishes meanwhile', () => {
    const OWNER = { botId: 'bot', chat: '!dm:matrix.test', askerId: '@alice:matrix.test' };
    const opened = () => new Promise((resolve) => setTimeout(resolve, 10));

    it('ends once: a Stop after the finish reached the record stops nothing', async () => {
        const records = createMemoryReplyRecords();
        let answer!: () => void;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        const replies = new RunningReplies({
            ...records,
            finish: async (id) => {
                const ended = await records.finish(id);
                await answered;
                return ended;
            },
        });
        const running = replies.begin(OWNER);
        await opened();
        const words = running.stoppedFirst();
        await expect(replies.stop(running.replyId, OWNER.askerId)).resolves.toBe('nothing');
        answer();
        await expect(words).resolves.toBe(false);
        await expect(replies.stop(running.replyId, OWNER.askerId)).resolves.toBe('nothing');
        expect(running.signal.aborted).toBe(false);
        running.close();
    });

    it("gives up on a Stop for another server's reply when the store doesn't answer, and claims no stop", async () => {
        vi.useFakeTimers();
        try {
            const records = createMemoryReplyRecords();
            const replies = new RunningReplies({ ...records, stop: () => new Promise<never>(() => undefined) });
            const stopped = replies.stop('another-servers-reply', OWNER.askerId);
            await vi.advanceTimersByTimeAsync(2_000);
            await expect(stopped).resolves.toBe('unknown');
        } finally {
            vi.useRealTimers();
        }
    });

    it('ends once: a Stop that reached the record first stops it', async () => {
        const records = createMemoryReplyRecords();
        let send!: () => void;
        const sent = new Promise<void>((resolve) => (send = resolve));
        const replies = new RunningReplies({ ...records, finish: async (id) => (await sent, records.finish(id)) });
        const running = replies.begin(OWNER);
        await opened();
        const words = running.stoppedFirst();
        await expect(replies.stop(running.replyId, OWNER.askerId)).resolves.toBe('here');
        send();
        await expect(words).resolves.toBe(true);
        running.close();
    });
});
