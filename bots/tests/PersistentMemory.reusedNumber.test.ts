/**
 * The game can give one person's player number to another (a room made again while the bot server stays up). Nothing of
 * the first may be saved under, or shown to, the second.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

const BOT = 'bot-1';
const NUMBER = 7;

describe('PersistentMemory: a player number given to somebody else', () => {
    let memory: PersistentMemory;
    let saved: Array<{ userUuid?: string; lines: string[] }>;

    beforeEach(() => {
        vi.useFakeTimers();
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        saved = [];
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            saved.push({ userUuid: one.userUuid, lines: one.conversationHistory.map((m) => m.message) });
            return true;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function annaSpeaks(): void {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'my door code is 4711', 'person', 'bubble');
    }

    it('saves what was waiting under its own person, and the next one never speaks', async () => {
        annaSpeaks();
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([{ userUuid: 'anna', lines: ['my door code is 4711'] }]);
        expect(memory.getMemory(BOT, NUMBER)?.conversationHistory ?? []).toEqual([]);
    });

    it('keeps the next one’s own lines theirs', async () => {
        annaSpeaks();
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        memory.addMessage(BOT, NUMBER, 'hello', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([
            { userUuid: 'anna', lines: ['my door code is 4711'] },
            { userUuid: 'ben', lines: ['hello'] },
        ]);
    });

    it('does not file a snapshot held across the change under the new person', () => {
        annaSpeaks();
        const held = memory.getMemory(BOT, NUMBER)!;
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        memory.syncSnapshot(BOT, NUMBER, held);
        // Ben joins again: nothing of Anna's comes back to them
        memory.setUserUuid(BOT, NUMBER, 'ben', true);

        expect(memory.getMemory(BOT, NUMBER)?.conversationHistory ?? []).toEqual([]);
    });

    it('knows the first one again under another number, so their next save does not drop what they said before', async () => {
        annaSpeaks();
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.addMessage(BOT, NUMBER + 1, 'back again', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)).toEqual({ userUuid: 'anna', lines: ['my door code is 4711', 'back again'] });
    });

    it('leaves the same person’s chat alone when their number is told again', async () => {
        annaSpeaks();
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        expect(saved).toEqual([]);
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([{ userUuid: 'anna', lines: ['my door code is 4711'] }]);
    });
});
