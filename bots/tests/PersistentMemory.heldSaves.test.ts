/**
 * What Orbit has not taken when a bot server stops waits in the shared store for the next one: nothing a person said is lost
 * to a redeploy while Orbit is away, and nothing they forgot comes back with it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import { HeldSaves, type HeldSavesRedis } from '../memory/HeldSaves';
import type { BotPlayerMemory } from '../memory/ConversationMemory';
import { memoryItemKey } from '../memory/MemoryItems';

const BOT = 'bot-1';
const NUMBER = 7;

/** One hash, as the shared store keeps it. */
function store() {
    const hash = new Map<string, string>();
    const client: HeldSavesRedis = {
        hGetAll: async () => Object.fromEntries(hash),
        // The one script asked of it: take out each field that still holds the value given with it, '' for any
        eval: async (_script, { arguments: args }) => {
            for (let at = 0; at < args.length; at += 2) if (args[at + 1] === '' || hash.get(args[at]) === args[at + 1]) hash.delete(args[at]);
            return 1;
        },
        multi: () => {
            const writes: Array<() => void> = [];
            return {
                hSet: (_key: string, field: string, value: string) => writes.push(() => hash.set(field, value)),
                hDel: (_key: string, field: string) => writes.push(() => hash.delete(field)),
                expire: () => undefined,
                exec: async () => writes.forEach((write) => write()),
            };
        },
    };
    return { hash, client, saves: new HeldSaves(() => client, 3000, null) };
}

describe('PersistentMemory: saves left for the next bot server', () => {
    let taken: BotPlayerMemory[];

    beforeEach(() => {
        vi.stubEnv('BOT_SERVICE_TOKEN', '');
        vi.useFakeTimers();
        taken = [];
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    function server(orbit: { away: boolean; holds?: () => BotPlayerMemory[] }): PersistentMemory {
        const memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        const storage = memory.getMemoryStorage();
        vi.spyOn(storage, 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            if (orbit.away) return false;
            taken.push(structuredClone(one));
            return true;
        });
        vi.spyOn(storage, 'loadMemories').mockImplementation(async () => {
            if (orbit.away) throw new Error('Orbit is away');
            return orbit.holds?.() ?? [];
        });
        return memory;
    }

    async function annaSays(memory: PersistentMemory, line: string): Promise<void> {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, line, 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
    }

    /** The bot server stops as BotManager stops it. */
    async function stop(memory: PersistentMemory, saves: HeldSaves): Promise<void> {
        await memory.flushAllPendingSaves();
        await memory.keepForNextServer(saves);
    }

    const lines = (one?: BotPlayerMemory) => one?.conversationHistory.map((m) => m.message);

    it('sends what Orbit did not take once the next server has read the bot', async () => {
        const { hash, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(1);

        // The first process has ended: what it sees of Orbit no longer matters
        const later = { ...orbit };
        orbit.away = true;
        const next = server(later);
        await next.takeFromLastServer(saves);
        // Still there while Orbit has not taken it
        expect(hash.size).toBe(1);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(1);
        later.away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
        expect(taken.at(-1)?.personalInfo.preferences).toEqual(['green tea']);
        expect(hash.size).toBe(0);
    });

    it('saves how often a file has been tried when another chat of theirs has tried it more', async () => {
        const bots = server({ away: false });
        await annaSays(bots, 'send me both');
        bots.setUserUuid(BOT, 8, 'anna', true);
        bots.addMessage(BOT, 8, 'and here', 'person', 'bubble');
        const file = { url: 'https://files.example/a.pdf', mediaType: 'file' as const, mimeType: 'application/pdf', createdAt: 1 };
        bots.getMemory(BOT, NUMBER)!.pendingMedia = [{ ...file, retryCount: 0 }];
        bots.getMemory(BOT, 8)!.pendingMedia = [{ ...file, retryCount: 2, lastRetryAt: 5000 }];
        // Both chats have the same lines: only what was tried differs
        bots.getMemory(BOT, NUMBER)!.conversationHistory = bots.getMemory(BOT, 8)!.conversationHistory.map((line) => ({ ...line }));
        taken = [];

        bots.addMessage(BOT, NUMBER, 'now?', 'person', 'bubble');
        await bots.flushAllPendingSaves();

        expect(taken.at(-1)!.pendingMedia).toMatchObject([{ retryCount: 2, lastRetryAt: 5000 }]);
    });

    it('keeps the waiting files of both when two stopped servers each left one, and each file once', async () => {
        const { hash, client, saves } = store();
        const file = (url: string, retryCount = 0) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt: 1, retryCount });
        for (const [server_, files] of [
            [server({ away: true }), [file('https://files.example/a.pdf'), file('https://files.example/both.pdf', 2)]],
            [server({ away: true }), [file('https://files.example/b.pdf'), file('https://files.example/both.pdf')]],
        ] as const) {
            await annaSays(server_, 'send me both');
            server_.getMemory(BOT, NUMBER)!.pendingMedia = [...files];
            await stop(server_, new HeldSaves(() => client, 3000, null));
        }
        expect(hash.size).toBe(2);
        taken = [];

        const next = server({ away: false, holds: () => [] });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);

        const waiting = taken.at(-1)!.pendingMedia;
        expect(waiting.map((one) => [one.url, one.retryCount]).sort()).toEqual([
            ['https://files.example/a.pdf', 0],
            ['https://files.example/b.pdf', 0],
            ['https://files.example/both.pdf', 2],
        ]);
    });

    it('does not bring back a file it has sent since, from a copy that still has it waiting', async () => {
        const { client, saves } = store();
        const file = (url: string, createdAt: number) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt, retryCount: 0 });
        const [sent, waits, theirs] = [file('https://files.example/sent.pdf', 1), file('https://files.example/waits.pdf', 2), file('https://files.example/theirs.pdf', 3)];
        const orbit = { away: false };
        const next = server(orbit);
        await next.loadMemories(BOT);
        await annaSays(next, 'send me both');
        next.getMemory(BOT, NUMBER)!.pendingMedia = [{ ...sent }, { ...waits }];
        await annaSays(next, 'are they there?');
        // Sent now. Another server, which still has it from Orbit, stops
        next.getMemory(BOT, NUMBER)!.pendingMedia = [{ ...waits }];
        const other = server({ away: true });
        await annaSays(other, 'and theirs');
        // The same file asked for again later is another one
        other.getMemory(BOT, NUMBER)!.pendingMedia = [{ ...sent }, { ...theirs }, { ...sent, createdAt: 4 }];
        await stop(other, new HeldSaves(() => client, 3000, null));

        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(next.getMemory(BOT, NUMBER)!.pendingMedia).toEqual([waits, theirs, { ...sent, createdAt: 4 }]);
    });

    it('leaves nothing of the turn being answered in what it keeps, and everything kept of the person', async () => {
        const { hash, saves } = store();
        const first = server({ away: true });
        await annaSays(first, 'I like green tea');
        const active = first.getMemory(BOT, NUMBER)!;
        Object.assign(active, {
            dmRoomId: '!room:chat',
            computerConfirmations: { size: 1, say: () => undefined },
            artifactCalls: new Map([['make', {}]]),
            instantCalls: new Map([['run', Promise.resolve({})]]),
            sharedInFlight: new Map([['job', Promise.resolve()]]),
            feltUnread: [],
        });
        await stop(first, saves);

        const left = (JSON.parse([...hash.values()][0]) as { memory: Record<string, unknown> }).memory;
        expect(Object.keys(left).sort()).toEqual(
            [
                ...['userUuid', 'isGuest', 'playerId', 'conversationHistory', 'maxHistorySize', 'emotions'],
                ...['personalInfo', 'relationship', 'lastUpdated', 'createdAt', 'feltUnread', 'pendingMedia', 'maxPendingMedia'],
            ].sort(),
        );
    });

    it('puts what was begun without Orbit on top of what Orbit holds', async () => {
        const { saves } = store();
        let older: BotPlayerMemory;
        {
            const before = server({ away: false });
            await annaSays(before, 'I like jazz');
            older = taken.at(-1)!;
            taken = [];
        }
        vi.setSystemTime(Date.now() + 60_000);
        const orbit = { away: true, holds: () => [{ ...structuredClone(older), personalInfo: older.personalInfo }] };
        const first = server(orbit);
        await first.loadMemories(BOT).catch(() => undefined);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);

        // The first process has ended: what it sees of Orbit no longer matters
        const later = { ...orbit };
        orbit.away = true;
        const next = server(later);
        await next.takeFromLastServer(saves);
        later.away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like jazz', 'I like green tea']);
        expect(taken.at(-1)?.personalInfo.preferences).toEqual(expect.arrayContaining(['jazz', 'green tea']));
    });

    it('leaves nothing behind of a person who was forgotten before it stopped', async () => {
        const { hash, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        first.forget(BOT, { everyone: false, userUuids: ['anna'] });
        await stop(first, saves);
        expect(hash.size).toBe(0);
    });

    it('lets a Forget that reaches the next server take what was left', async () => {
        const { saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);

        // The first process has ended: what it sees of Orbit no longer matters
        const later = { ...orbit };
        orbit.away = true;
        const next = server(later);
        await next.takeFromLastServer(saves);
        next.forget(BOT, { everyone: false, userUuids: ['anna'] });
        later.away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
    });

    it('drops a thing forgotten since from what was left', async () => {
        const { saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea and jazz');
        await annaSays(first, 'I like jazz');
        await stop(first, saves);

        // The first process has ended: what it sees of Orbit no longer matters
        const later = { ...orbit };
        orbit.away = true;
        const next = server(later);
        await next.takeFromLastServer(saves);
        const like = memoryItemKey('pref', null, 'jazz');
        next.forgetItems(BOT, [{ id: 'f1', userUuid: 'anna', itemKey: like, at: Date.now() }]);
        later.away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken.at(-1)?.personalInfo.preferences ?? []).not.toContain('jazz');
    });

    it('takes out what it left once Orbit has it', async () => {
        const { hash, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        expect(hash.size).toBe(1);
        orbit.away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken.length).toBe(1);
        await stop(first, saves);
        expect(hash.size).toBe(0);
    });
    it('leaves nothing of a person who was forgotten after it had left them there', async () => {
        const { hash, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        first.forget(BOT, { everyone: false, userUuids: ['anna'] });
        await stop(first, saves);
        const next = server({ away: false });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(0);
    });
    it('leaves a save Orbit is still not answering when the time is up for the next server', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.spyOn(first.getMemoryStorage(), 'saveMemory').mockImplementation(() => new Promise<boolean>(() => undefined));
        await annaSays(first, 'I like green tea');
        await first.keepForNextServer(saves);
        expect(hash.size).toBe(1);

        const next = server({ away: false, holds: () => [] });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
    });

    it('leaves nothing of a person who was forgotten while their save was on its way', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.spyOn(first.getMemoryStorage(), 'saveMemory').mockImplementation(() => new Promise<boolean>(() => undefined));
        await annaSays(first, 'I like green tea');
        first.forget(BOT, { everyone: false, userUuids: ['anna'] });
        await first.keepForNextServer(saves);
        expect(hash.size).toBe(0);
    });
    it('does not bring back a person Orbit had and no longer has', async () => {
        const { saves } = store();
        const orbit = { away: false, holds: () => [] as BotPlayerMemory[] };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        taken = [];
        const next = server({ away: false, holds: () => [] });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
    });

    it('keeps what a forgotten person has said to the new server since, and nothing from before', async () => {
        const { saves } = store();
        const orbit = { away: false, holds: () => [] as BotPlayerMemory[] };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        taken = [];
        const later = { away: true, holds: () => [] as BotPlayerMemory[] };
        const next = server(later);
        await next.takeFromLastServer(saves);
        await annaSays(next, 'good morning');
        later.away = false;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(lines(taken.at(-1))).toEqual(['good morning']);
        expect(taken.at(-1)?.personalInfo.preferences ?? []).toEqual([]);
    });

    it('keeps nothing the Brick has said since from what was kept of a forgotten person', async () => {
        const { saves } = store();
        const orbit = { away: false, holds: () => [] as BotPlayerMemory[] };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        taken = [];
        const later = { away: true, holds: () => [] as BotPlayerMemory[] };
        const next = server(later);
        await next.takeFromLastServer(saves);
        await annaSays(next, 'what do you know of me?');
        next.addMessage(BOT, NUMBER, 'You like green tea.', 'bot', 'bubble');
        later.away = false;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(lines(taken.at(-1))).toEqual(['what do you know of me?']);
    });

    it('keeps what a forgotten person has said since also when they have left again', async () => {
        const { saves } = store();
        const orbit = { away: false, holds: () => [] as BotPlayerMemory[] };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        taken = [];
        const later = { away: true, holds: () => [] as BotPlayerMemory[] };
        const next = server(later);
        await next.takeFromLastServer(saves);
        await annaSays(next, 'good morning');
        // Her number goes to somebody else
        next.setUserUuid(BOT, NUMBER, 'omar', true);
        later.away = false;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(taken.map((one) => [one.userUuid, lines(one)])).toEqual([['anna', ['good morning']]]);
        expect(taken[0].personalInfo.preferences ?? []).toEqual([]);
    });

    it('leaves a Forget to the next server once it has handed its copies over', async () => {
        const { saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        const report = vi.spyOn(first.getMemoryStorage(), 'acknowledgeForgets').mockResolvedValue(true);
        const notice = (id: string) => ({ everyone: false, userUuids: ['anna'], rows: [{ id, userUuid: 'anna' }] });
        await first.loadMemories(BOT);
        first.forget(BOT, notice('forget-1'));
        expect(report).toHaveBeenCalledTimes(1);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        first.forget(BOT, notice('forget-2'));
        expect(report).toHaveBeenCalledTimes(1);
    });

    it('does not write again what the next server has taken and sent', async () => {
        const { hash, client, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: false });
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        await stop(first, saves);
        expect(hash.size).toBe(0);
    });

    it('keeps what it took in the store until Orbit has it, so a server that stops in between loses nothing', async () => {
        const { hash, client, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);

        // It reads the entry and is gone before the bot is read and the save made: nothing of its own is written
        await server({ away: true }).takeFromLastServer(new HeldSaves(() => client, 3000, null));
        expect(hash.size).toBe(1);

        const third = server({ away: false });
        await third.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
        expect(hash.size).toBe(0);
    });

    it('takes a forgotten person out of the store before it reports the Forget', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);

        const next = server({ away: true });
        const report = vi.spyOn(next.getMemoryStorage(), 'acknowledgeForgets').mockResolvedValue(true);
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        const drop = client.eval;
        client.eval = async () => {
            throw new Error('store is away');
        };
        const notice = { everyone: false, userUuids: ['anna'], rows: [{ id: 'forget-1', userUuid: 'anna' }] };
        next.forget(BOT, notice);
        await vi.advanceTimersByTimeAsync(100);
        expect(report).not.toHaveBeenCalled();
        expect(hash.size).toBe(1);
        client.eval = drop;
        // Orbit keeps sending it until it is reported
        next.forget(BOT, notice);
        await vi.advanceTimersByTimeAsync(100);
        expect(hash.size).toBe(0);
        expect(report).toHaveBeenCalledTimes(1);
    });

    it('leaves a newer copy that was written over the one it read', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const taking = new HeldSaves(() => client, 3000, null);
        const [held] = await taking.take();
        hash.set(held.claim.field, `${held.claim.raw} `);
        await taking.drop([held.claim]);
        expect(hash.size).toBe(1);
    });

    /** Orbit holding a copy that the next save does not come after: it refuses it, as `saveMemory` tells. */
    function refusing(memory: PersistentMemory, orbit: { refuses: boolean }) {
        vi.mocked(memory.getMemoryStorage().saveMemory).mockImplementation(async (_bot, one, _type, _stands, onRefused) => {
            if (orbit.refuses) {
                onRefused?.();
                return false;
            }
            taken.push(structuredClone(one));
            return true;
        });
    }

    /** What a bot server that could not send leaves in the store, and the copy of the same person another one saved since. */
    async function leftAndSavedSince(saves: HeldSaves): Promise<BotPlayerMemory> {
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        await annaSays(server({ away: false }), 'I like jazz');
        const since = taken.at(-1)!;
        taken = [];
        // Older by its time of change than what was left, so only the refusal says it holds something else
        return { ...since, lastUpdated: 1 };
    }

    it('keeps a save Orbit refused, reads what Orbit holds, and sends both', async () => {
        const { hash, saves } = store();
        const since = await leftAndSavedSince(saves);
        const orbit = { refuses: true };
        const next = server({ away: false, holds: () => [structuredClone(since)] });
        refusing(next, orbit);
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(1);

        orbit.refuses = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(expect.arrayContaining(['I like green tea', 'I like jazz']));
        expect(taken.at(-1)?.personalInfo.preferences).toEqual(expect.arrayContaining(['green tea', 'jazz']));
        expect(hash.size).toBe(0);
    });

    it('goes on from the copy of the chat, not from an older one kept of them, once a refused save was merged', async () => {
        let older: BotPlayerMemory;
        {
            const before = server({ away: false });
            await annaSays(before, 'I like jazz');
            older = taken.at(-1)!;
            taken = [];
        }
        vi.setSystemTime(Date.now() + 60_000);
        const one = server({ away: false, holds: () => [structuredClone(older)] });
        await one.loadMemories(BOT);
        vi.mocked(one.getMemoryStorage().saveMemory).mockImplementationOnce(async (_bot, _one, _type, _stands, onRefused) => {
            onRefused?.();
            return false;
        });
        one.setUserUuid(BOT, NUMBER, 'anna', true);
        one.addMessage(BOT, NUMBER, 'You are awful', 'person', 'bubble');
        one.updateEmotions(BOT, NUMBER, { botEmotion: { anger: 80, happiness: 5, trust: 10, familiarity: 9 } });
        await vi.advanceTimersByTimeAsync(40_000);
        one.addMessage(BOT, NUMBER, 'Really awful', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        // They write to it as well: a second chat of the same person
        one.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        const there = one.getMemory(BOT, NUMBER + 1);
        expect(lines(there ?? undefined)).toEqual(['I like jazz', 'You are awful', 'Really awful']);
        expect(there?.emotions.botEmotion.anger).toBe(80);
    });

    it.each([['before', 1], ['in the same moment as', 0]])('keeps a line it left that was said %s the last one, when a newer copy in Orbit has only that', async (_when, apart) => {
        const { hash, saves } = store();
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await annaSays(first, 'and jazz');
        await stop(first, saves);
        const [[field, raw]] = [...hash];
        const entry = JSON.parse(raw) as { memory: BotPlayerMemory };
        const left = entry.memory;
        const shared = left.conversationHistory.find((line) => line.message === 'and jazz')!;
        left.conversationHistory[0].timestamp = shared.timestamp - apart;
        hash.set(field, JSON.stringify(entry));
        const theirs: BotPlayerMemory = {
            ...left,
            personalInfo: { ...left.personalInfo, facts: new Map() },
            conversationHistory: [shared, { ...shared, message: 'and mint', timestamp: shared.timestamp + 1000 }],
            lastUpdated: left.lastUpdated + 5000,
        };
        await server({ away: false, holds: () => [structuredClone(theirs)] }).takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(62_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea', 'and jazz', 'and mint']);
    });

    it('drops a copy a week after it last changed, however often it is handed on, and keeps the newer ones beside it', async () => {
        const day = 24 * 60 * 60 * 1000;
        const { hash, client, saves } = store();
        const away = async () => {
            const one = server({ away: true });
            vi.mocked(one.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
            return one;
        };
        const first = await away();
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        vi.setSystemTime(Date.now() + 6 * day);
        const second = server({ away: true });
        // Each server has its own hold on the store
        const later = new HeldSaves(() => client, 3000, null);
        await second.takeFromLastServer(later);
        await stop(second, later);
        expect(hash.size).toBeGreaterThan(0);

        vi.setSystemTime(Date.now() + 2 * day);
        expect(await saves.take()).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('sends what it merged as changed since both, so Orbit takes it where it places copies by their time of change', async () => {
        const { hash, saves } = store();
        // Saved by a bot server that numbers nothing, and changed after anything left here
        const since = { ...(await leftAndSavedSince(saves)), lastUpdated: Date.now() + 5_000 };
        const next = server({ away: false, holds: () => [structuredClone(since)] });
        vi.mocked(next.getMemoryStorage().saveMemory).mockImplementation(async (_bot, one, _type, _stands, onRefused) => {
            if (one.lastUpdated <= since.lastUpdated) {
                onRefused?.();
                return false;
            }
            taken.push(structuredClone(one));
            return true;
        });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(62_000);
        expect(lines(taken.at(-1))).toEqual(expect.arrayContaining(['I like green tea', 'I like jazz']));
        expect(hash.size).toBe(0);
    });

    it.each([['before', false], ['after', true]])('puts what was left and what another server saved %s it together, with nothing refused', async (_when, savedAfter) => {
        const { hash, saves } = store();
        const other = async () => {
            await annaSays(server({ away: false }), 'I like jazz');
            const since = taken.at(-1)!;
            taken = [];
            return since;
        };
        const before = savedAfter ? undefined : await other();
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const theirs = before ?? (await other());

        await server({ away: false, holds: () => [structuredClone(theirs)] }).takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(savedAfter ? ['I like green tea', 'I like jazz'] : ['I like jazz', 'I like green tea']);
        expect(taken.at(-1)?.personalInfo.preferences).toEqual(expect.arrayContaining(['green tea', 'jazz']));
        expect(hash.size).toBe(0);
    });

    it('still reads before it sends when the server stops between the refusal and the next try', async () => {
        const { hash, saves } = store();
        const since = await leftAndSavedSince(saves);
        const next = server({ away: false, holds: () => [structuredClone(since)] });
        refusing(next, { refuses: true });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        await stop(next, saves);
        expect(hash.size).toBe(1);
        expect([...hash.values()][0]).toContain('"behind":true');

        await server({ away: false, holds: () => [structuredClone(since)] }).takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(expect.arrayContaining(['I like green tea', 'I like jazz']));
        expect(hash.size).toBe(0);
    });

    it('sends nothing over a copy it was refused for and cannot read', async () => {
        const { hash, saves } = store();
        await leftAndSavedSince(saves);
        const orbit = { refuses: true };
        const next = server({ away: false });
        refusing(next, orbit);
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        orbit.refuses = false;
        vi.mocked(next.getMemoryStorage().loadMemories).mockRejectedValue(new Error('Orbit is away'));
        await vi.advanceTimersByTimeAsync(62_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(1);
    });

    it('takes in a copy that replaced the one it read, and takes it out only once that is sent too', async () => {
        const { hash, saves } = store();
        const since = await leftAndSavedSince(saves);
        const next = server({ away: false, holds: () => [structuredClone(since)] });
        await next.takeFromLastServer(saves);
        const [field, raw] = [...hash][0];
        const newer = JSON.parse(raw) as { memory: BotPlayerMemory };
        newer.memory.conversationHistory.push({ message: 'and mint', sender: 'person', timestamp: Date.now(), spaceName: 'bubble' });
        hash.set(field, JSON.stringify(newer));
        await vi.advanceTimersByTimeAsync(100_000);
        expect(taken.flatMap((one) => lines(one))).toContain('and mint');
        expect(hash.size).toBe(0);
    });

    it('finds what a server still stopping wrote after this one had looked', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.mocked(first.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await annaSays(first, 'I like green tea');

        const next = server({ away: false });
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await first.keepForNextServer(saves);
        expect(taken).toEqual([]);
        await vi.advanceTimersByTimeAsync(100_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
        expect(hash.size).toBe(0);
    });

    it('joins what arrives late with what this server has heard since, and keeps both', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.mocked(first.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await annaSays(first, 'I like green tea');

        const next = server({ away: false });
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await annaSays(next, 'good morning');
        await first.keepForNextServer(saves);
        await vi.advanceTimersByTimeAsync(100_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea', 'good morning']);
        expect(lines(next.getMemory(BOT, NUMBER) ?? undefined)).toEqual(['I like green tea', 'good morning']);
        expect(hash.size).toBe(0);
    });

    it('does not send what arrives late of a person Orbit no longer has', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        vi.mocked(first.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await annaSays(first, 'I like green tea');
        taken = [];
        const next = server({ away: false, holds: () => [] });
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await first.keepForNextServer(saves);
        await vi.advanceTimersByTimeAsync(100_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('looks again when the store could not be read at the start', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.mocked(first.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await annaSays(first, 'I like green tea');
        await first.keepForNextServer(saves);

        const next = server({ away: false });
        const read = vi.spyOn(client, 'hGetAll').mockRejectedValueOnce(new Error('store is away'));
        await expect(next.takeFromLastServer(saves)).rejects.toThrow('store is away');
        await vi.advanceTimersByTimeAsync(100_000);
        read.mockRestore();
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
        expect(hash.size).toBe(0);
    });

    it('leaves beside each other what two servers stopping at the same time leave of one person, and sends both', async () => {
        const { hash, client } = store();
        const [one, two] = [server({ away: false }), server({ away: false })];
        for (const [memory, line] of [[one, 'I like green tea'], [two, 'I like jazz']] as const) {
            await memory.loadMemories(BOT);
            vi.mocked(memory.getMemoryStorage().saveMemory).mockResolvedValue(false);
            await annaSays(memory, line);
        }
        const stores = [new HeldSaves(() => client, 3000, null), new HeldSaves(() => client, 3000, null)];
        // Each writes twice, and neither sees the other's before it writes
        await Promise.all([one.keepForNextServer(stores[0]), two.keepForNextServer(stores[1])]);
        await Promise.all([one.keepForNextServer(stores[0]), two.keepForNextServer(stores[1])]);

        await server({ away: false }).takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(100_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea', 'I like jazz']);
        expect(taken.at(-1)?.personalInfo.preferences).toEqual(expect.arrayContaining(['green tea', 'jazz']));
        expect(hash.size).toBe(0);
    });

    it('loses nothing when a server stops before it has found what the one before it left', async () => {
        const { hash, client } = store();
        const saves = () => new HeldSaves(() => client, 3000, null);
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.mocked(first.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await annaSays(first, 'I like green tea');

        const next = server({ away: false });
        vi.mocked(next.getMemoryStorage().saveMemory).mockResolvedValue(false);
        await next.takeFromLastServer(saves());
        await next.loadMemories(BOT);
        await annaSays(next, 'I like jazz');
        await first.keepForNextServer(saves());
        await stop(next, saves());

        await server({ away: false }).takeFromLastServer(saves());
        await vi.advanceTimersByTimeAsync(100_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea', 'I like jazz']);
        expect(hash.size).toBe(0);
    });

    it('forgets a person in every copy it holds of them', async () => {
        const { hash, client } = store();
        for (const line of ['I like green tea', 'I like jazz']) {
            const memory = server({ away: false });
            await memory.loadMemories(BOT);
            vi.mocked(memory.getMemoryStorage().saveMemory).mockResolvedValue(false);
            await annaSays(memory, line);
            await memory.keepForNextServer(new HeldSaves(() => client, 3000, null));
        }
        expect(hash.size).toBe(2);
        const next = server({ away: true });
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        next.forget(BOT, { everyone: false, userUuids: ['anna'], rows: [{ id: 'row-1', userUuid: 'anna' }] });
        await vi.advanceTimersByTimeAsync(100);
        expect(hash.size).toBe(0);
    });

    it('writes a newer copy than the one the next server has taken', async () => {
        const { hash, saves } = store();
        const save = (lastUpdated: number) => ({
            botId: BOT,
            userUuid: 'anna',
            late: false,
            known: true,
            memory: { lastUpdated, conversationHistory: [], personalInfo: { facts: new Map() } } as unknown as BotPlayerMemory,
        });
        await saves.keep([save(1)]);
        // The next server took it and sent it
        hash.clear();
        await saves.keep([save(1)]);
        expect(hash.size).toBe(0);
        await saves.keep([save(2)]);
        expect(hash.size).toBe(1);
    });

    it('puts the thing said last over one said earlier, whichever copy has the later news', async () => {
        const first = server({ away: false });
        await first.loadMemories(BOT);
        await annaSays(first, 'I like jazz');
        const theirs = structuredClone(taken.at(-1)!);
        // Another server heard a new name at 20; this one then learns a preference at 30, still holding the name from 10
        theirs.personalInfo = { ...theirs.personalInfo, name: 'Beth', drawnFrom: { name: 20 }, lastInfoUpdate: 20 };
        const ours = first.getMemory(BOT, NUMBER)!;
        ours.personalInfo = { ...ours.personalInfo, name: 'Anna', drawnFrom: { name: 10 }, lastInfoUpdate: 30 };
        (first as unknown as { takeLate(bot: string, saved: BotPlayerMemory, user: string, blank: boolean): void }).takeLate(BOT, theirs, 'anna', false);
        expect(first.getMemory(BOT, NUMBER)?.personalInfo.name).toBe('Beth');
    });

    it('still sends a person Orbit never had', async () => {
        const { saves } = store();
        const first = server({ away: true });
        vi.mocked(first.getMemoryStorage().loadMemories).mockResolvedValueOnce([]);
        await first.loadMemories(BOT);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: false });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
    });

    it('still sends what they said after they were forgotten', async () => {
        const { saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'my door code is 4711');
        first.forget(BOT, { everyone: false, userUuids: ['anna'] });
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: false });
        await next.takeFromLastServer(saves);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(lines(taken.at(-1))).toEqual(['I like green tea']);
    });

    it('does not lay an entry over Orbit again when the server that sent it stopped before it was out of the store', async () => {
        const { hash, client, saves } = store();
        await annaSays(server({ away: false }), 'I like jazz');
        let row = taken.at(-1)!;
        taken = [];
        vi.setSystemTime(Date.now() + 60_000);
        const first = server({ away: true });
        await first.loadMemories(BOT).catch(() => undefined);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);

        // Orbit takes it, and the store is away until this server is gone
        const drop = client.eval;
        client.eval = async () => {
            throw new Error('store is away');
        };
        await server({ away: false, holds: () => [structuredClone(row)] }).takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        row = structuredClone(taken.at(-1)!);
        expect(row.relationship.totalMessages).toBe(2);
        client.eval = drop;
        expect(hash.size).toBe(1);

        await server({ away: false, holds: () => [structuredClone(row)] }).takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken.at(-1)?.relationship.totalMessages).toBe(2);
        expect(lines(taken.at(-1))).toEqual(['I like jazz', 'I like green tea']);
        expect(hash.size).toBe(0);
    });

    it.each([true, false])('counts what Orbit had once, when a copy is taken by a server that already talks with them and has not read yet (their copy had read Orbit: %s)', async (hadRead) => {
        const { saves } = store();
        const orbit = { away: false };
        const earlier = server(orbit);
        await annaSays(earlier, 'I like jazz');
        const had = structuredClone(taken.at(-1)!);
        had.relationship = { ...had.relationship, totalConversations: 9, totalMessages: 90 };
        vi.setSystemTime(Date.now() + 60_000);
        const stopped = { away: false, holds: () => [structuredClone(had)] };
        const first = server(stopped);
        if (hadRead) await first.loadMemories(BOT);
        stopped.away = true;
        if (!hadRead) await first.loadMemories(BOT).catch(() => undefined);
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        taken = [];

        const later = { away: true, holds: () => [structuredClone(had)] };
        const next = server(later);
        await next.loadMemories(BOT).catch(() => undefined);
        await annaSays(next, 'and coffee');
        await next.takeFromLastServer(saves);
        later.away = false;
        await vi.advanceTimersByTimeAsync(62_000);

        // What Orbit had, the line the stopped server heard and the line this one heard
        expect(taken.at(-1)!.relationship.totalMessages).toBe(92);
    });

    describe('a copy joined with what is held, one of them begun without what Orbit has', () => {
        const insult = { personSentiment: -80, isInsult: true, insultSeverity: 7, context: 'angry' };
        /** What Orbit has of Anna: 90 messages, and feelings built over time. */
        const inOrbit = async () => {
            await annaSays(server({ away: false }), 'I like jazz');
            const had = structuredClone(taken.at(-1)!);
            had.relationship = { ...had.relationship, totalConversations: 9, totalMessages: 90 };
            had.emotions.botEmotion = { ...had.emotions.botEmotion, anger: 0, happiness: 40, familiarity: 80, trust: 60 };
            had.emotions.personEmotion = { ...had.emotions.personEmotion, anger: 0, happiness: 40 };
            vi.setSystemTime(Date.now() + 60_000);
            return had;
        };
        const starts = async (had: BotPlayerMemory, read: boolean) => {
            const orbit = { away: !read, holds: () => [structuredClone(had)] };
            const bots = server(orbit);
            await bots.loadMemories(BOT).catch(() => undefined);
            return { orbit, bots };
        };

        it.each([
            ['had', 'before'],
            ['had', 'after'],
            ['had not', 'before'],
            ['had not', 'after'],
        ])('counts what Orbit had once over two stopped servers: the first %s read it, and the last talks %s it takes the copy', async (read, when) => {
            const { saves } = store();
            const had = await inOrbit();
            const one = await starts(had, read === 'had');
            one.orbit.away = true;
            await annaSays(one.bots, 'one');
            await stop(one.bots, saves);
            const two = await starts(had, false);
            await two.bots.takeFromLastServer(saves);
            await annaSays(two.bots, 'two');
            await stop(two.bots, saves);

            const { orbit, bots } = await starts(had, false);
            if (when === 'before') await annaSays(bots, 'three');
            await bots.takeFromLastServer(saves);
            if (when === 'after') await annaSays(bots, 'three');
            orbit.away = false;
            await vi.advanceTimersByTimeAsync(62_000);

            expect(lines(taken.at(-1))).toEqual(['I like jazz', 'one', 'two', 'three']);
            expect(taken.at(-1)!.relationship.totalMessages).toBe(93);
        });

        it.each([
            [true, false],
            [false, true],
            [false, false],
        ])('counts every line of two servers that stopped side by side (one had read Orbit: %s, the other: %s)', async (oneRead, twoRead) => {
            const { client } = store();
            const had = await inOrbit();
            for (const [read, line] of [[oneRead, 'one'], [twoRead, 'two']] as const) {
                const { orbit, bots } = await starts(had, read);
                orbit.away = true;
                await annaSays(bots, line);
                await stop(bots, new HeldSaves(() => client, 3000, null));
            }

            const { orbit, bots } = await starts(had, false);
            await annaSays(bots, 'three');
            await bots.takeFromLastServer(new HeldSaves(() => client, 3000, null));
            orbit.away = false;
            await vi.advanceTimersByTimeAsync(62_000);

            expect(lines(taken.at(-1))).toEqual(['I like jazz', 'one', 'two', 'three']);
            expect(taken.at(-1)!.relationship.totalMessages).toBe(93);
        });

        it('does not count again what the copy says when Orbit has it already', async () => {
            const { saves } = store();
            const had = await inOrbit();
            const one = await starts(had, false);
            await annaSays(one.bots, 'one');
            one.bots.updateEmotionsFromAI(BOT, NUMBER, insult);
            // Another server took the copy and sent it, and stopped before the copy was out of the store
            const said = structuredClone(one.bots.getMemory(BOT, NUMBER)!.conversationHistory);
            // The Brick's answer had not reached Orbit: only what the person says is counted
            one.bots.addMessage(BOT, NUMBER, 'calm down', 'bot', 'bubble');
            await vi.advanceTimersByTimeAsync(1000);
            await stop(one.bots, saves);
            had.conversationHistory.push(...said);
            had.relationship.totalMessages += 1;
            had.emotions.botEmotion.anger = 56;

            const { orbit, bots } = await starts(had, false);
            await annaSays(bots, 'three');
            await bots.takeFromLastServer(saves);
            orbit.away = false;
            await vi.advanceTimersByTimeAsync(62_000);

            expect(lines(taken.at(-1))).toEqual(['I like jazz', 'one', 'calm down', 'three']);
            expect(taken.at(-1)!.relationship.totalMessages).toBe(92);
            expect(taken.at(-1)!.emotions.botEmotion.anger).toBe(56);
        });

        it.each([
            ['talked with them before it took the copy', false, true],
            ['had read Orbit', true, false],
            ['had read Orbit and talked with them', true, true],
        ])('keeps the feelings built over time and what was felt at the stopped server, when the next one %s', async (_what, read, talks) => {
            const { saves } = store();
            const had = await inOrbit();
            const one = await starts(had, false);
            await annaSays(one.bots, 'You are awful');
            one.bots.updateEmotionsFromAI(BOT, NUMBER, insult);
            await stop(one.bots, saves);

            const { orbit, bots } = await starts(had, read);
            if (talks) await annaSays(bots, 'three');
            await bots.takeFromLastServer(saves);
            orbit.away = false;
            await vi.advanceTimersByTimeAsync(62_000);

            const { relationship, emotions } = taken.at(-1)!;
            expect(relationship.totalMessages).toBe(talks ? 92 : 91);
            expect(emotions.botEmotion.anger).toBeGreaterThan(40);
            expect(emotions.botEmotion.familiarity).toBeGreaterThan(70);
            expect(emotions.wounds).toHaveLength(1);
        });

        it('puts what Orbit has under a person who talks again after a Forget dropped the copy left of them', async () => {
            const { saves } = store();
            const had = await inOrbit();
            const one = await starts(had, true);
            one.orbit.away = true;
            await annaSays(one.bots, 'one');
            await stop(one.bots, saves);

            const { orbit, bots } = await starts(had, false);
            await bots.takeFromLastServer(saves);
            bots.forget(BOT, { everyone: false, userUuids: ['anna'] });
            // Another server heard them after the Forget
            vi.setSystemTime(Date.now() + 1000);
            taken = [];
            await annaSays(server({ away: false }), 'I like tea');
            const since = structuredClone(taken.at(-1)!);
            orbit.holds = () => [structuredClone(since)];
            vi.setSystemTime(Date.now() + 1000);
            await annaSays(bots, 'hello');
            orbit.away = false;
            taken = [];
            await vi.advanceTimersByTimeAsync(62_000);

            expect(lines(taken.at(-1))).toEqual(['I like tea', 'hello']);
            expect(taken.at(-1)!.relationship.totalMessages).toBe(2);
        });
    });

    it('takes a forgotten person out of the store also when the stopping server wrote them there again', async () => {
        const { hash, client, saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        orbit.away = true;
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: true });
        const report = vi.spyOn(next.getMemoryStorage(), 'acknowledgeForgets').mockResolvedValue(true);
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        // A stop writes twice: the last lines come after the next server has read
        first.addMessage(BOT, NUMBER, 'and jazz', 'person', 'bubble');
        await stop(first, saves);

        next.forget(BOT, { everyone: false, userUuids: ['anna'], rows: [{ id: 'forget-1', userUuid: 'anna' }] });
        await vi.advanceTimersByTimeAsync(100);
        expect(hash.size).toBe(0);
        expect(report).toHaveBeenCalledTimes(1);
    });

    it('tries a store that does not answer once for everyone forgotten together, and still leaves what it has', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        for (const [number, who] of [[NUMBER, 'anna'], [NUMBER + 1, 'ben'], [NUMBER + 2, 'cara']] as const) {
            first.setUserUuid(BOT, number, who, true);
            first.addMessage(BOT, number, 'hello', 'person', 'bubble');
        }
        await vi.advanceTimersByTimeAsync(40_000);
        await stop(first, saves);
        const next = server({ away: true });
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        const hung = vi.fn(() => new Promise<number>(() => undefined));
        client.eval = hung;
        next.forget(BOT, { everyone: true, userUuids: [] });
        next.setUserUuid(BOT, NUMBER, 'dana', true);
        next.addMessage(BOT, NUMBER, 'me too', 'person', 'bubble');
        const leaving = next.keepForNextServer(new HeldSaves(() => client, 3000, null));
        // One try is waited for, not one for each of them: the write comes after that
        await vi.advanceTimersByTimeAsync(3_100);
        expect([...hash.values()].map((raw) => (JSON.parse(raw) as { userUuid: string }).userUuid)).toContain('dana');
        // And one more once it is written
        await vi.advanceTimersByTimeAsync(3_100);
        await leaving;
        expect(hung).toHaveBeenCalledTimes(2);
    });

    const waitingFile = (url: string) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt: 1, retryCount: 0 });

    it('leaves nothing in the shared store when there is no token to seal it with', async () => {
        const { hash, client } = store();
        const first = server({ away: true });
        await annaSays(first, 'I like green tea');
        await expect(stop(first, new HeldSaves(() => client, 3000, ''))).rejects.toThrow('BOT_SERVICE_TOKEN');
        expect(hash.size).toBe(0);
    });

    it('keeps a file that began to wait after Orbit took the last line', async () => {
        const { saves } = store();
        const orbit = { away: false };
        const first = server(orbit);
        await first.loadMemories(BOT);
        await annaSays(first, 'send me a');
        const row = structuredClone(taken.at(-1)!);
        first.getMemory(BOT, NUMBER)!.pendingMedia = [{ ...waitingFile('https://files.example/a.pdf'), createdAt: Date.now() }];
        orbit.away = true;
        (first as unknown as { scheduleDebouncedSave(bot: string, number: number): void }).scheduleDebouncedSave(BOT, NUMBER);
        await stop(first, saves);
        const next = server({ away: false, holds: () => [structuredClone(row)] });
        await next.takeFromLastServer(saves);
        await next.loadMemories(BOT);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken.at(-1)?.pendingMedia.map((one) => one.url)).toEqual(['https://files.example/a.pdf']);
    });

    it('saves the files waiting in every chat of a person once Orbit can be read', async () => {
        const orbit = { away: true };
        const memory = server(orbit);
        await memory.loadMemories(BOT).catch(() => undefined);
        for (const [number, line] of [[NUMBER, 'send me a'], [NUMBER + 1, 'send me b']] as const) {
            memory.setUserUuid(BOT, number, 'anna', true);
            memory.addMessage(BOT, number, line, 'person', 'bubble');
        }
        memory.getMemory(BOT, NUMBER)!.pendingMedia = [waitingFile('https://files.example/a.pdf')];
        memory.getMemory(BOT, NUMBER + 1)!.pendingMedia = [waitingFile('https://files.example/b.pdf')];
        await vi.advanceTimersByTimeAsync(40_000);
        orbit.away = false;
        await vi.advanceTimersByTimeAsync(120_000);

        expect(taken.at(-1)?.pendingMedia.map((one) => one.url).sort()).toEqual(['https://files.example/a.pdf', 'https://files.example/b.pdf']);
    });

    it('does not send a file again when the server that sent it stopped before it was out of the store', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        await first.loadMemories(BOT).catch(() => undefined);
        await annaSays(first, 'send me a');
        first.getMemory(BOT, NUMBER)!.pendingMedia = [waitingFile('https://files.example/a.pdf')];
        await stop(first, saves);
        const drop = client.eval;
        client.eval = async () => {
            throw new Error('store is away');
        };
        const second = server({ away: false, holds: () => [] });
        await second.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        // Anna comes, gets the file and says thanks
        second.setUserUuid(BOT, NUMBER, 'anna', true);
        const held = second.getMemory(BOT, NUMBER)!;
        expect(held.pendingMedia.length).toBe(1);
        held.pendingMedia = [];
        second.syncSnapshot(BOT, NUMBER, held);
        second.addMessage(BOT, NUMBER, 'thanks', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        const row = structuredClone(taken.at(-1)!);
        expect(row.pendingMedia).toEqual([]);
        client.eval = drop;
        expect(hash.size).toBe(1);
        const third = server({ away: false, holds: () => [structuredClone(row)] });
        await third.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await third.loadMemories(BOT);
        await vi.advanceTimersByTimeAsync(31_000);
        third.setUserUuid(BOT, NUMBER, 'anna', true);
        expect(third.getMemory(BOT, NUMBER)!.pendingMedia).toEqual([]);
    });

    it('carries the files that wait in the other chats of a person in every save, until they are sent', async () => {
        const memory = server({ away: false });
        await memory.loadMemories(BOT);
        for (const number of [NUMBER, NUMBER + 1]) memory.setUserUuid(BOT, number, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'send me a', 'person', 'bubble');
        memory.getMemory(BOT, NUMBER)!.pendingMedia = [waitingFile('https://files.example/a.pdf')];
        await vi.advanceTimersByTimeAsync(40_000);
        expect(taken.at(-1)?.pendingMedia.length).toBe(1);
        memory.addMessage(BOT, NUMBER + 1, 'hello', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(taken.at(-1)?.pendingMedia.length).toBe(1);
        // Sent in the first chat: no save brings it back
        const one = memory.getMemory(BOT, NUMBER)!;
        one.pendingMedia = [];
        memory.syncSnapshot(BOT, NUMBER, one);
        memory.addMessage(BOT, NUMBER + 1, 'and again', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(taken.at(-1)?.pendingMedia).toEqual([]);
        memory.release(BOT, NUMBER);
        memory.addMessage(BOT, NUMBER + 1, 'once more', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(taken.at(-1)?.pendingMedia).toEqual([]);
    });

    it('leaves the files waiting in every chat of a person, each once', async () => {
        const { hash, saves } = store();
        const file = (url: string) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt: 1, retryCount: 0 });
        const first = server({ away: true });
        for (const [number, line] of [[NUMBER, 'send me a'], [NUMBER + 1, 'send me b']] as const) {
            first.setUserUuid(BOT, number, 'anna', true);
            first.addMessage(BOT, number, line, 'person', 'bubble');
        }
        await vi.advanceTimersByTimeAsync(40_000);
        first.getMemory(BOT, NUMBER)!.pendingMedia = [file('https://files.example/a.pdf'), file('https://files.example/both.pdf')];
        first.getMemory(BOT, NUMBER + 1)!.pendingMedia = [file('https://files.example/b.pdf'), file('https://files.example/both.pdf')];
        await first.keepForNextServer(saves);
        const left = (JSON.parse([...hash.values()][0]) as { memory: BotPlayerMemory }).memory.pendingMedia;
        expect(left.map((one) => one.url).sort()).toEqual(['https://files.example/a.pdf', 'https://files.example/b.pdf', 'https://files.example/both.pdf']);
        expect(first.getMemory(BOT, NUMBER)!.pendingMedia).toHaveLength(2);
    });

    it('does not take in a copy that an Orbit without numbers says was forgotten', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: false, holds: () => [] });
        vi.spyOn(next.getMemoryStorage(), 'forgetsSince').mockResolvedValue({ numbered: false, notice: { everyone: false, userUuids: ['anna'] } });
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        await vi.advanceTimersByTimeAsync(31_000);
        expect(taken).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('says again how far a copy was looked through when it leaves it for a further server', async () => {
        const { hash, client, saves } = store();
        const first = server({ away: true });
        await annaSays(first, 'I like green tea');
        await stop(first, saves);
        const next = server({ away: true });
        vi.spyOn(next.getMemoryStorage(), 'forgetsSince').mockResolvedValue({ numbered: true, notice: null, heard: 42 });
        await next.takeFromLastServer(new HeldSaves(() => client, 3000, null));
        hash.clear();
        await next.keepForNextServer(new HeldSaves(() => client, 3000, null));
        expect((JSON.parse([...hash.values()][0]) as { heard?: number }).heard).toBe(42);
    });

    it('names no Brick and no person in the open, and still opens what was left under a name that did', async () => {
        const { hash, client } = store();
        const memory = server({ away: true });
        await annaSays(memory, 'I grow tomatoes');
        const held = new HeldSaves(() => client, 3000, 'the token');
        await stop(memory, held);
        const [[field, raw]] = [...hash];
        expect(hash.size).toBe(1);
        expect(field).toMatch(/^[0-9a-f]{32}:[0-9a-f-]{36}$/);
        const [first] = await held.take();
        expect(first.botId).toBe(BOT);
        // As an earlier server named and sealed it
        const old = `${BOT}:${NUMBER}:earlier`;
        const { claim, ...save } = first;
        expect(claim).toEqual({ field, raw });
        hash.clear();
        const facts = [...save.memory.personalInfo.facts];
        const text = JSON.stringify({ ...save, memory: { ...save.memory, personalInfo: { ...save.memory.personalInfo, facts } } });
        hash.set(old, (held as unknown as { seal(field: string, changed: number, text: string): string }).seal(old, save.memory.lastUpdated, text));
        expect((await held.take()).map((one) => one.claim.field)).toEqual([old]);
    });

    it('seals what it leaves in the shared store: only a server with the same token reads it', async () => {
        const { hash, client } = store();
        const sealing = (token: string) => new HeldSaves(() => client, 3000, token);
        const first = server({ away: true });
        first.setUserUuid(BOT, NUMBER, 'anna@example.com', true);
        first.addMessage(BOT, NUMBER, 'my door code is 4711', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        await stop(first, sealing('the token'));
        const [[field, stored]] = [...hash];
        expect(stored.startsWith('v1:')).toBe(true);
        for (const secret of ['anna@example.com', '4711', 'door code']) expect(`${field} ${Buffer.from(stored.slice(stored.lastIndexOf(':') + 1), 'base64').toString('latin1')} ${stored}`).not.toContain(secret);

        expect(await sealing('another token').take()).toEqual([]);
        expect(await new HeldSaves(() => client, 3000, '').take()).toEqual([]);
        expect(hash.get(field)).toBe(stored);
        // Moved under another entry's place, it does not open there
        hash.set(`${field}-elsewhere`, stored);
        const [held, ...more] = await sealing('the token').take();
        expect(more).toEqual([]);
        expect(held.claim).toEqual({ field, raw: stored });
        expect(held.userUuid).toBe('anna@example.com');
        expect(held.memory.conversationHistory.map((line) => line.message)).toEqual(['my door code is 4711']);
    });

    it('takes out a copy no server can open once its days are up, however long the store is kept alive', async () => {
        const { hash, client } = store();
        const first = server({ away: true });
        await annaSays(first, 'I like green tea');
        await stop(first, new HeldSaves(() => client, 3000, 'the token before'));
        const now = new HeldSaves(() => client, 3000, 'the token');
        await vi.advanceTimersByTimeAsync(6 * 24 * 60 * 60_000);
        expect(await now.take()).toEqual([]);
        expect(hash.size).toBe(1);
        await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        expect(await now.take()).toEqual([]);
        expect(hash.size).toBe(0);
    });

    it('does not leave a file that was sent since the person came, though the copy they came back to still has it', async () => {
        const { hash, saves } = store();
        const file = (url: string, createdAt: number) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt, retryCount: 0 });
        const orbit = { away: false, holds: () => [] as BotPlayerMemory[] };
        const before = server(orbit);
        await before.loadMemories(BOT);
        await annaSays(before, 'send me both');
        const row = { ...taken.at(-1)!, pendingMedia: [file('https://files.example/a.pdf', 1), file('https://files.example/b.pdf', 2)] };
        orbit.holds = () => [structuredClone(row)];
        const first = server(orbit);
        await first.loadMemories(BOT);
        first.setUserUuid(BOT, NUMBER, 'anna', true);
        // The first is sent, as the bot server does it
        first.getMemory(BOT, NUMBER)!.pendingMedia.shift();
        orbit.away = true;
        first.addMessage(BOT, NUMBER, 'got one', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        await stop(first, saves);
        const left = () => (JSON.parse([...hash.values()][0]) as { memory: BotPlayerMemory }).memory.pendingMedia.map((one) => one.url);
        expect(left()).toEqual(['https://files.example/b.pdf']);
        first.release(BOT, NUMBER);
        await stop(first, saves);
        expect(left()).toEqual(['https://files.example/b.pdf']);
    });

    it('still leaves the files of every chat once the chats have ended, as they have by the last save of a stop', async () => {
        const { hash, saves } = store();
        const file = (url: string) => ({ url, mediaType: 'file' as const, mimeType: 'application/pdf', createdAt: 1, retryCount: 0 });
        const first = server({ away: true });
        for (const number of [NUMBER, NUMBER + 1]) {
            first.setUserUuid(BOT, number, 'anna', true);
            first.addMessage(BOT, number, 'send it', 'person', 'bubble');
        }
        first.getMemory(BOT, NUMBER)!.pendingMedia = [file('https://files.example/a.pdf')];
        first.getMemory(BOT, NUMBER + 1)!.pendingMedia = [file('https://files.example/b.pdf')];
        await vi.advanceTimersByTimeAsync(40_000);
        await stop(first, saves);
        for (const number of [NUMBER, NUMBER + 1]) first.release(BOT, number);
        await stop(first, saves);
        const left = (JSON.parse([...hash.values()][0]) as { memory: BotPlayerMemory }).memory.pendingMedia;
        expect(left.map((one) => one.url).sort()).toEqual(['https://files.example/a.pdf', 'https://files.example/b.pdf']);
    });

    it('does not leave a file that was sent while a save that still had it was on its way', async () => {
        const { hash, saves } = store();
        const first = server({ away: false });
        await first.loadMemories(BOT);
        vi.spyOn(first.getMemoryStorage(), 'saveMemory').mockImplementation(() => new Promise<boolean>(() => undefined));
        // Also in another chat, so what is saved is a copy with the lines of both
        for (const [number, line] of [[NUMBER + 1, 'hello from here'], [NUMBER, 'make me a file']] as const) {
            first.setUserUuid(BOT, number, 'anna', true);
            first.addMessage(BOT, number, line, 'person', 'bubble');
            await vi.advanceTimersByTimeAsync(10);
        }
        first.getMemory(BOT, NUMBER)!.pendingMedia = [{ url: 'https://files.example/a.pdf', mediaType: 'file', mimeType: 'application/pdf', createdAt: 1, retryCount: 0 }];
        await vi.advanceTimersByTimeAsync(40_000);
        first.getMemory(BOT, NUMBER)!.pendingMedia = [];
        await first.keepForNextServer(saves);
        const left = (JSON.parse([...hash.values()][0]) as { memory: BotPlayerMemory }).memory;
        expect(lines(left)).toEqual(['hello from here', 'make me a file']);
        expect(left.pendingMedia).toEqual([]);
    });
});
