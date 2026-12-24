/**
 * Orbit may be away when a bot starts. A bot that could not read what it saved knows nobody, and a save from it would
 * replace what Orbit holds: it saves nothing until it has read, and then saves both.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
});
