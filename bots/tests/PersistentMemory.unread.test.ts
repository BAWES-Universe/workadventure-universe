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
            expect(one.emotions.botEmotion.familiarity).toBe(80);
        }
    };

    it('saves nothing until they have been read, and then what was there with what was said since', async () => {
        annaSays('hi');
        await vi.advanceTimersByTimeAsync(31_000);
        expect(saved).toEqual([]);

        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        bothHeld();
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
        const held = memory.getMemory(BOT, NUMBER)!;
        held.emotions.botEmotion.familiarity = 2;
        held.emotions.personEmotion.happiness = 70;
        away = false;
        await vi.advanceTimersByTimeAsync(31_000);

        const last = saved.at(-1)!;
        expect(last.emotions.botEmotion.familiarity).toBe(82);
        expect(last.emotions.personEmotion.happiness).toBe(60);
        expect(last.emotions.botEmotion.trust).toBe(60);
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
