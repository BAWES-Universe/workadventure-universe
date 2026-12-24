/**
 * A player number is let go when the connection that gave it ends. A reply or a file still being worked on then is that
 * person's: it must never read or write whoever holds the number next.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import { ConversationMemory, type BotPlayerMemory } from '../memory/ConversationMemory';
import { memoryItemKey } from '../memory/MemoryItems';

const BOT = 'bot-1';
const NUMBER = 7;

describe('PersistentMemory: a player number that was let go', () => {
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

    function benArrives(): void {
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        memory.addMessage(BOT, NUMBER, 'hello', 'person', 'bubble');
    }

    const lines = () => memory.getMemory(BOT, NUMBER)?.conversationHistory.map((m) => m.message) ?? [];

    it('keeps a turn that outlives the connection on its own person', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        await annasTurn(async () => {
            await Promise.resolve();
            expect(memory.getMemory(BOT, NUMBER)?.userUuid).toBe('anna');
            // A picture her reply made, a note on what she sent and the reply itself
            memory.getMemory(BOT, NUMBER)?.pendingMedia.push({ url: 'http://files/anna.png' } as never);
            memory.appendVisionDescription(BOT, NUMBER, 'a photo of her door', 'bubble');
            memory.addMessage(BOT, NUMBER, 'here is your picture', 'bot', 'bubble');
        });
        await vi.advanceTimersByTimeAsync(120_000);

        expect(lines()).toEqual(['hello']);
        expect(memory.getMemory(BOT, NUMBER)?.pendingMedia).toEqual([]);
        expect(saved).toEqual([
            { userUuid: 'anna', lines: ['my door code is 4711'] },
            { userUuid: 'ben', lines: ['hello'] },
        ]);
    });

    it('keeps what a person said when their file is only read after the connection ended', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(lines()).toEqual(['hello']);
        expect(saved.filter((one) => one.userUuid === 'anna').at(-1)?.lines).toEqual(['my door code is 4711', 'and here is the plan']);
        // And it is there when they are back under another number
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['my door code is 4711', 'and here is the plan']);
    });

    it('starts the next holder with nothing, also for a line that arrives before the game says who they are', () => {
        annaSpeaks();
        memory.release(BOT, NUMBER);
        memory.addMessage(BOT, NUMBER, 'who am I', 'person', 'bubble');
        expect(lines()).toEqual(['who am I']);
        memory.setUserUuid(BOT, NUMBER, 'ben', true);
        expect(lines()).toEqual(['who am I']);
    });

    it('lets a Forget of one thing reach the copy still being sent', async () => {
        let take: () => void = () => undefined;
        let sending: BotPlayerMemory | undefined;
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(
            (_bot: string, one: BotPlayerMemory) =>
                new Promise<boolean>((resolve) => {
                    sending = one;
                    take = () => resolve(true);
                })
        );
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'I am allergic to nuts', 'person', 'bubble');
        memory.getMemory(BOT, NUMBER)!.personalInfo.facts.set('allergy', 'nuts');
        memory.release(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(0);

        memory.forgetItems(BOT, [{ id: 'f1', userUuid: 'anna', itemKey: memoryItemKey('fact', 'allergy', 'nuts'), at: 0 }] as never);

        expect(sending?.personalInfo.facts.has('allergy')).toBe(false);
        take();
    });

    it('does not put an older copy from Orbit over the one a connection just left', async () => {
        annaSpeaks();
        memory.release(BOT, NUMBER);
        const older = { userUuid: 'anna', playerId: 1, conversationHistory: [], lastUpdated: Date.now() - 60_000 } as unknown as BotPlayerMemory;
        vi.spyOn(memory.getMemoryStorage(), 'loadMemories').mockResolvedValue([older]);
        await memory.loadMemories(BOT);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['my door code is 4711']);
    });
});
