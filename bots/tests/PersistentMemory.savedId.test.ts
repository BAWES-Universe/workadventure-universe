import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import { AdminApiService } from '../server/AdminApiService';
import { playerIdOf } from '../utils/playerId';
import { memoryItemKey } from '../memory/MemoryItems';
import type { ForgetQueueChanges } from '../memory/ForgetQueue';

const BOT = 'bot-1';
const SARA = 7;
const EMAIL = 'sara@example.com';

/** Orbit hands back a saved person under the id that is never their email, while this server may know them by it (#505). */
describe('a saved memory of a person known here by their email', () => {
    const restored = async () => {
        // Typed loosely on purpose: the storage is swapped for one that answers as Orbit does
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        const source: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        source.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        const saved = source.cloneMemory(source.getMemory(BOT, SARA));
        saved.userUuid = playerIdOf(EMAIL);
        memory.memoryStorage.loadMemories = async () => [saved];
        await memory.loadMemories(BOT);
        return memory;
    };

    it('is found when they join, and they keep the id the game gave for what needs their account', async () => {
        const memory = await restored();
        expect(memory.getMemoryByUserUuid(BOT, EMAIL)).not.toBeNull();
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        expect(memory.getMemory(BOT, SARA).conversationHistory.map((line: { message: string }) => line.message)).toEqual(['I love lo-fi']);
        expect(memory.getMemory(BOT, SARA).userUuid).toBe(EMAIL);
    });

    it('is forgotten when Orbit names them by the saved id', async () => {
        const memory = await restored();
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        memory.forget(BOT, { everyone: false, userUuids: [playerIdOf(EMAIL)] });
        expect(memory.getMemory(BOT, SARA)?.conversationHistory ?? []).toEqual([]);
        expect(memory.getMemoryByUserUuid(BOT, EMAIL)).toBeNull();
    });
});

/** The game names such a person by their email and Orbit by the saved id: the ledger keeps one forget of one thing (#505). */
describe('a thing forgotten by a person known here by their email', () => {
    it('takes one place in the ledger, whichever id it came under, and no email', async () => {
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        memory.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        memory.getMemory(BOT, SARA).personalInfo.preferences = ['lo-fi'];
        const lofi = memoryItemKey('pref', null, 'lo-fi');
        expect(await memory.forgetThings(BOT, SARA, new Set([lofi]), new Map([[lofi, 'pref']]))).toBe(1);
        memory.forgetItems(BOT, [{ id: 'f1', userUuid: playerIdOf(EMAIL), itemKey: lofi, at: Date.now() }]);
        expect([...memory.forgottenLedger.values()].map((entry: any) => [entry.userUuid, entry.itemKey])).toEqual([[playerIdOf(EMAIL), lofi]]);
        expect(post).toHaveBeenCalled();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });
});

/** A Forget is noted only for the saves under way, so the notes do not grow for as long as the process runs. */
describe('the note of a Forget, kept for a save under way', () => {
    it('holds that save back, and is dropped once no save is under way', async () => {
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        memory.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        const one = memory.getMemory(BOT, SARA);
        memory.forget(BOT, { everyone: false, userUuids: ['uuid-somebody'] });
        expect(memory.forgottenAt.size).toBe(0);
        let release: () => void = () => undefined;
        memory.reportUnreportedForgets = () => new Promise<void>((resolve) => (release = resolve));
        const sent = vi.fn(async () => true);
        memory.memoryStorage.saveMemory = sent;
        const saving = memory.saveMemoryImmediately(BOT, one);
        memory.forget(BOT, { everyone: false, userUuids: [playerIdOf(EMAIL)] });
        expect(memory.forgottenAt.size).toBe(1);
        release();
        await saving;
        expect(sent).not.toHaveBeenCalled();
        expect(memory.forgottenAt.size).toBe(0);
    });
});

/** A shared store from before may hold one forget under both names. */
describe('a thing forgotten under both names, come back from Orbit', () => {
    const lofi = memoryItemKey('pref', null, 'lo-fi');
    const T = Date.now() - 1_000_000;
    const ID = playerIdOf(EMAIL);
    const held = () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        memory.addMessage(BOT, SARA, 'x', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        const one = memory.getMemory(BOT, SARA);
        one.personalInfo.preferences = ['lo-fi'];
        return { memory, one };
    };
    const put = (map: Map<string, unknown>, userUuid: string, since: number) => map.set(`${BOT}|${userUuid}|${lofi}`, { botId: BOT, userUuid, itemKey: lofi, kind: 'pref', since, first: since });
    const told = (memory: any) => [...memory.unreportedItemForgets.values()].map((entry: any) => (entry.since === 0 ? 0 : entry.since - T));
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    for (const [name, first, second, latest] of [
        ['the email earlier', [EMAIL, T + 100], [ID, T + 200], 200],
        ['the saved id first', [ID, T + 200], [EMAIL, T + 100], 200],
        ['one of them "whenever it was said"', [EMAIL, T + 100], [ID, 0], 0],
    ] as const) {
        it(`tells Orbit the latest ask, ${name}`, () => {
            const { memory, one } = held();
            put(memory.forgottenLedger, first[0], first[1]);
            put(memory.forgottenLedger, second[0], second[1]);
            memory.dropRecordedForgets(BOT, one, EMAIL);
            expect(one.personalInfo.preferences).toEqual([]);
            expect(told(memory)).toContain(latest);
        });
    }

    it('tells the later ask where an earlier one is still owed, and only once', () => {
        const { memory, one } = held();
        put(memory.unreportedItemForgets, EMAIL, T + 100);
        put(memory.forgottenLedger, ID, T + 200);
        memory.dropRecordedForgets(BOT, one, EMAIL);
        expect(Math.max(...told(memory))).toBe(200);
        const owed = memory.unreportedItemForgets.size;
        one.personalInfo.preferences = ['lo-fi'];
        memory.dropRecordedForgets(BOT, one, EMAIL);
        expect(memory.unreportedItemForgets.size).toBe(owed);
    });
});

/** What waits for Orbit, and the record of what was forgotten, is kept in the shared store under the saved id (#505). */
describe('forgets kept in the shared store', () => {
    const lofi = memoryItemKey('pref', null, 'lo-fi');
    const ID = playerIdOf(EMAIL);
    const entry = (userUuid: string, since: number, kind?: string) => ({ botId: BOT, userUuid, itemKey: lofi, since, ...(kind ? { kind } : {}) });
    const store = (pending: object[], ledger: object[]) => {
        const writes: ForgetQueueChanges[] = [];
        return { writes, load: async () => ({ pending, ledger }) as never, write: async (changes: ForgetQueueChanges) => void writes.push(changes) };
    };
    const open = async (queue: ReturnType<typeof store>) => {
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local', forgetQueue: queue });
        await memory.forgetQueueReady;
        await memory.queueWriting;
        clearTimeout(memory.unreportedRetryTimer);
        return memory;
    };
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('moves what an earlier release kept under an email to the saved id, and takes the email out of the store', async () => {
        const queue = store([{ ...entry(EMAIL, 300, 'pref'), first: 100 }], [entry(EMAIL, 300, 'pref'), entry(ID, 0)]);
        const memory = await open(queue);
        expect([...memory.unreportedItemForgets.values()]).toEqual([{ ...entry(ID, 300, 'pref'), first: 100 }]);
        // "Whenever it was said" stands, and the kind the other one knew is kept
        expect([...memory.forgottenLedger.values()]).toEqual([entry(ID, 0, 'pref')]);
        const [written] = queue.writes;
        const at = `${BOT}|${EMAIL}|${lofi}`;
        expect(written.pending.del).toEqual([{ key: at, since: 300 }]);
        expect(written.ledger.del).toEqual([{ key: at, since: 300 }]);
        expect(JSON.stringify([written.pending.put, written.ledger.put])).not.toContain(EMAIL);
        expect([written.pending.put.length, written.ledger.put.length]).toEqual([1, 1]);
    });

    it('keeps what Orbit has not taken under the saved id, for a person known here by their email', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('down'));
        const queue = store([], []);
        const memory = await open(queue);
        memory.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        memory.getMemory(BOT, SARA).personalInfo.preferences = ['lo-fi'];
        expect(await memory.forgetThingsReported(BOT, SARA, new Set([lofi]), new Map([[lofi, 'pref']]))).toMatchObject({ went: 1, waiting: 1 });
        clearTimeout(memory.unreportedRetryTimer);
        expect([...memory.unreportedItemForgets.keys()]).toEqual([`${BOT}|${ID}|${lofi}`]);
        expect(JSON.stringify(queue.writes)).not.toContain(EMAIL);
        expect(JSON.stringify(post.mock.calls.map((call) => call[1]))).not.toContain(EMAIL);
        // Taken on the next try, it is let go of
        post.mockResolvedValue({ data: {} });
        await memory.reportUnreportedForgets();
        expect(memory.unreportedItemForgets.size).toBe(0);
    });
});

/** Orbit only names a person by their saved id to a bot server that says it matches them so (#505). */
describe('what Orbit is told when it is asked for Forgets', () => {
    it('says this server matches saved ids, on a save and on the privacy check', async () => {
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { hidden: false } });
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        memory.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, 'uuid-sara', true);
        await memory.memoryStorage.saveMemories(BOT, [memory.getMemory(BOT, SARA)]);
        const admin: any = new AdminApiService('http://orbit.local', 'service-secret');
        await admin.fetchBotPrivacy(BOT, undefined);
        for (const call of [post.mock.calls[0][2], get.mock.calls[0][1]]) expect(call?.headers).toMatchObject({ 'x-player-ids': 'saved' });
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });
});
