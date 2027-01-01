/**
 * Orbit may be away when a bot starts. A bot that could not read what it saved knows nobody, and a save from it would
 * replace what Orbit holds: it saves nothing until it has read, and then saves both.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import { PersistentMemory } from '../memory/PersistentMemory';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

const BOT = 'bot-1';
const NUMBER = 7;

function before(): BotPlayerMemory {
    return {
        userUuid: 'anna',
        isGuest: false,
        playerId: 0,
        conversationHistory: [{ sender: 'person', message: 'my cat is Miso', timestamp: 1000 }],
        maxHistorySize: 50,
        pendingMedia: [],
        maxPendingMedia: 5,
        personalInfo: { name: 'Anna', preferences: ['tea'], facts: new Map([['cat', 'Miso']]), lastInfoUpdate: 1000 },
        relationship: { firstMet: 1000, lastMet: 1000, totalConversations: 9, totalMessages: 90, importantEvents: [] },
        emotions: {
            botEmotion: { anger: 0, happiness: 40, familiarity: 80, trust: 60 },
            personEmotion: { anger: 0, happiness: 40 },
            wounds: [],
            recentSentiment: 'positive',
            lastEmotionUpdate: 1000,
        },
        createdAt: 1000,
        lastUpdated: 1000,
    } as unknown as BotPlayerMemory;
}

describe('PersistentMemory: saved memories that could not be read', () => {
    let memory: PersistentMemory;
    let away: boolean;
    let saved: BotPlayerMemory[];

    beforeEach(async () => {
        vi.useFakeTimers({ now: 1_000_000 });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        away = true;
        saved = [];
        vi.spyOn(memory.getMemoryStorage(), 'loadMemories').mockImplementation(async () => {
            if (away) throw new Error('Orbit is away');
            return [before()];
        });
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            saved.push(structuredClone(one));
            return true;
        });
        await expect(memory.loadMemories(BOT)).rejects.toThrow('Orbit is away');
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function annaSays(line: string): void {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, line, 'person', 'bubble');
    }

    const lines = (one: BotPlayerMemory) => one.conversationHistory.map((m) => m.message);
    const bothHeld = () => {
        expect(saved.length).toBeGreaterThan(0);
        for (const one of saved) {
            expect(lines(one)).toEqual(['my cat is Miso', 'hi']);
            expect(one.personalInfo.name).toBe('Anna');
            expect(one.personalInfo.facts.get('cat')).toBe('Miso');
            expect(one.personalInfo.preferences).toContain('tea');
            expect(one.relationship.totalConversations).toBe(9);
            expect(one.relationship.totalMessages).toBe(91);
            expect(one.emotions.botEmotion.familiarity).toBe(80);
        }
    };

    it('is not saved now while Orbit has not been read, so no receipt follows', async () => {
        annaSays('hi');
        expect(await memory.saveNow(BOT, NUMBER)).toBe(false);
        expect(saved).toEqual([]);

        away = false;
        expect(await memory.saveNow(BOT, NUMBER)).toBe(true);
        bothHeld();
    });

    it('keeps the requests to another Brick that either copy had written down', async () => {
        vi.mocked(memory.getMemoryStorage().loadMemories).mockImplementation(async () => {
            if (away) throw new Error('Orbit is away');
            const one = before();
            one.relationship.keptWork = ['job-1'];
            return [one];
        });
        annaSays('hi');
        memory.getMemory(BOT, NUMBER)!.relationship.keptWork = ['job-2'];

        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        expect(memory.getMemory(BOT, NUMBER)!.relationship.keptWork!.sort()).toEqual(['job-1', 'job-2']);
        expect(saved.at(-1)!.relationship.keptWork!.sort()).toEqual(['job-1', 'job-2']);
    });

    it('saves nothing until they have been read, and then what was there with what was said since', async () => {
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        expect(saved).toEqual([]);

        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        bothHeld();
    });

    it('adds what was counted while waiting to what Orbit had counted', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.startConversation(BOT, NUMBER);
        annaSays('hi');
        annaSays('are you there');
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        expect(saved.at(-1)!.relationship).toMatchObject({ totalConversations: 10, totalMessages: 92 });
    });

    it('keeps both for a person who left before the read worked', async () => {
        annaSays('hi');
        memory.release(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(saved).toEqual([]);

        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        bothHeld();
    });

    it('reads again as a save falls due, and puts it on the number they hold', async () => {
        annaSays('hi');
        away = false;
        await memory.flushAllPendingSaves();

        bothHeld();
        expect(lines(memory.getMemory(BOT, NUMBER)!)).toEqual(['my cat is Miso', 'hi']);
    });

    it('brings nothing back after a Forget that came meanwhile', async () => {
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        memory.forget(BOT, { everyone: false, userUuids: ['anna'] });

        away = false;
        // Orbit has removed her by now, so the read holds nobody
        vi.mocked(memory.getMemoryStorage().loadMemories).mockResolvedValue([]);
        await vi.advanceTimersByTimeAsync(31_000);

        expect(saved).toEqual([]);
    });

    it('does not hold a like and a dislike of one thing', async () => {
        annaSays("I don't like tea");
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const info = saved.at(-1)!.personalInfo;
        expect(info.preferences ?? []).not.toContain('tea');
        expect([...info.facts.values()]).toEqual(['Miso', 'tea']);
    });

    it('keeps what was felt while waiting, on top of what was built before', async () => {
        annaSays('hi');
        memory.updateEmotionsFromAI(BOT, NUMBER, { personSentiment: 60, isInsult: false, insultSeverity: 0, context: 'sincere' });
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!;
        // 18 of happiness for the person, half of it for the bot, and a little more familiarity, all on top of what was saved
        expect(last.emotions.personEmotion.happiness).toBe(58);
        expect(last.emotions.botEmotion.happiness).toBe(49);
        expect(last.emotions.botEmotion.familiarity).toBeCloseTo(81.09, 1);
    });

    it('lets an old wound heal across the changes replayed on it, as it does when they are made one after another', async () => {
        const hurt = () => {
            const one = before();
            one.emotions.wounds = [{ type: 'insult', severity: 4, timestamp: Date.now() - 36_000_000, trigger: 'x', healed: 15.6 }];
            return one;
        };
        const kind = { personSentiment: 60, isInsult: false, insultSeverity: 0, context: 'sincere' };
        vi.mocked(memory.getMemoryStorage().loadMemories).mockImplementation(async () => {
            if (away) throw new Error('Orbit is away');
            return [hurt()];
        });
        annaSays('hi');
        memory.updateEmotionsFromAI(BOT, NUMBER, kind);
        memory.updateEmotionsFromAI(BOT, NUMBER, kind);
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        // Healed enough by the second change for trust to come back
        expect(saved.at(-1)!.emotions.botEmotion.trust).toBeGreaterThan(60);
        expect(saved.at(-1)!.emotions.wounds).toHaveLength(1);
        // Twice an hour's tenth for ten hours, as each change found it
        expect(saved.at(-1)!.emotions.wounds[0].healed).toBeCloseTo(17.6, 1);
    });

    it('keeps a fall that could not show on a bot that knew nothing yet', async () => {
        annaSays('hi');
        memory.updateEmotionsFromAI(BOT, NUMBER, { personSentiment: -80, isInsult: true, insultSeverity: 3, context: 'angry' });
        // Nothing to lose before anything was built
        expect(memory.getMemory(BOT, NUMBER)!.emotions.botEmotion.familiarity).toBe(0);
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!;
        expect(last.emotions.botEmotion.familiarity).toBe(78);
        expect(last.emotions.botEmotion.trust).toBe(30);
    });

    it('keeps feelings set outright while waiting, for the bot and for the person', async () => {
        annaSays('hi');
        memory.updateEmotions(BOT, NUMBER, { personEmotion: { anger: 0, happiness: 70, trust: 55 } });
        memory.setBotEmotion(BOT, NUMBER, { trust: 20 });
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!;
        expect(last.emotions.personEmotion.happiness).toBe(70);
        expect(last.emotions.botEmotion.trust).toBe(20);
        expect(last.emotions.botEmotion.familiarity).toBe(80);
    });

    it('does not give a name said since to those who heard the older one', async () => {
        const heard = { place: 'bubble', with: ['sara'] };
        vi.mocked(memory.getMemoryStorage().loadMemories).mockImplementation(async () => {
            if (away) throw new Error('Orbit is away');
            const one = before();
            one.personalInfo.heard = { name: heard, 'fact:cat': heard } as never;
            return [one];
        });
        annaSays('hi');
        const info = memory.getMemory(BOT, NUMBER)!.personalInfo;
        info.name = 'Beth';
        info.drawnFrom = { name: 5000 };
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!.personalInfo;
        expect(last.name).toBe('Beth');
        expect(last.heard?.name).toBeUndefined();
        expect(last.heard?.['fact:cat']).toBeDefined();
    });

    it('tries a save that waited again until Orbit takes it', async () => {
        const save = vi.mocked(memory.getMemoryStorage().saveMemory);
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        save.mockResolvedValueOnce(false);
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);
        expect(save).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(31_000);

        expect(save).toHaveBeenCalledTimes(2);
        bothHeld();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(save).toHaveBeenCalledTimes(2);
    });

    it('does not hold the read, or another try, for a save that is never answered', async () => {
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        vi.mocked(memory.getMemoryStorage().saveMemory).mockImplementation(() => new Promise<boolean>(() => undefined));
        away = false;

        await expect(memory.loadMemories(BOT)).resolves.toBeUndefined();
    });

    it('waits, in a flush that has the bot read, until what waited has been sent', async () => {
        const save = vi.mocked(memory.getMemoryStorage().saveMemory);
        const quick = save.getMockImplementation()!;
        save.mockImplementation(async (...args) => {
            await new Promise((resolve) => setTimeout(resolve, 500));
            return quick(...args);
        });
        annaSays('hi');
        away = false;
        let sent = -1;
        const flushed = memory.flushAllPendingSaves().then(() => (sent = saved.length));
        await vi.advanceTimersByTimeAsync(1_000);
        await flushed;

        expect(sent).toBe(1);
        bothHeld();
    });

    it('never puts a save that waited on top of a newer one, when Orbit was slow to answer it', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(memory.getMemoryStorage(), 'loadMemories').mockImplementation(async () => {
            if (away) throw new Error('Orbit is away');
            return [before()];
        });
        const landed: string[][] = [];
        let unanswered = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body, options) => {
            const [one] = (body as { memories: { memories: { conversationHistory: { message: string }[] } }[] }).memories;
            const said = one.memories.conversationHistory.map((line) => line.message);
            if (!said.includes('one more') && unanswered++ < 2) {
                await new Promise((resolve) => setTimeout(resolve, options!.timeout));
                throw new Error('timeout');
            }
            landed.push(said);
            return { data: { status: 'saved' } };
        });
        await expect(memory.loadMemories(BOT)).rejects.toThrow('Orbit is away');
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        away = false;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(post).toHaveBeenCalledTimes(1);
        annaSays('one more');
        await vi.advanceTimersByTimeAsync(200_000);
        const posts = post.mock.calls.length;
        // Orbit took it: nothing is tried again
        await vi.advanceTimersByTimeAsync(100_000);
        expect(post).toHaveBeenCalledTimes(posts);
        vi.unstubAllEnvs();

        expect(landed.length).toBeGreaterThan(0);
        for (const said of landed) expect(said).toEqual(['my cat is Miso', 'hi', 'one more']);
    });

    it('undoes nothing from since for a bot read before, whose later read failed', async () => {
        away = false;
        await memory.loadMemories(BOT);
        annaSays('hi');
        const held = memory.getMemory(BOT, NUMBER)!;
        held.emotions.botEmotion.familiarity = 95;
        held.personalInfo.preferences = ['coffee'];
        away = true;
        await expect(memory.loadMemories(BOT)).rejects.toThrow('Orbit is away');
        annaSays('again');
        await vi.advanceTimersByTimeAsync(31_000);
        expect(saved).toEqual([]);

        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!;
        expect(lines(last)).toEqual(['my cat is Miso', 'hi', 'again']);
        expect(last.emotions.botEmotion.familiarity).toBe(95);
        expect(last.personalInfo.preferences).toEqual(['coffee']);
    });
});

describe('MemoryStorage: an answer that is not a list of memories', () => {
    beforeEach(() => vi.stubEnv('BOT_SERVICE_TOKEN', 's'));
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });
    const storage = () => new PersistentMemory({ adminApiUrl: 'http://orbit.local' }).getMemoryStorage();

    it.each([404, 405, 503])('a %i does not mean the bot knows nobody', async (status) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error('refused'), { response: { status } }));
        await expect(storage().loadMemories(BOT)).rejects.toThrow('refused');
    });

    it('nor does a page', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: '<html></html>' });
        await expect(storage().loadMemories(BOT)).rejects.toThrow('No memories in the answer');
    });

    it('an empty list does', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { memories: [] } });
        await expect(storage().loadMemories(BOT)).resolves.toEqual([]);
    });
});
