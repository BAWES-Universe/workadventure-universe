/**
 * A player number is let go when the connection that gave it ends. A reply or a file still being worked on then is that
 * person's: it must never read or write whoever holds the number next.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import { ConversationMemory, type BotPlayerMemory } from '../memory/ConversationMemory';
import { memoryItemKey, memoryItemsOf } from '../memory/MemoryItems';

const BOT = 'bot-1';
const NUMBER = 7;

describe('PersistentMemory: a player number that was let go', () => {
    let memory: PersistentMemory;
    let saved: Array<{ userUuid?: string; lines: string[] }>;
    let guests: Array<[string | undefined, boolean | undefined]>;

    beforeEach(() => {
        // A token in the shell must not change what these tests see being saved
        vi.stubEnv('BOT_SERVICE_TOKEN', '');
        vi.useFakeTimers();
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        saved = [];
        guests = [];
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            guests.push([one.userUuid, one.isGuest]);
            saved.push({ userUuid: one.userUuid, lines: one.conversationHistory.map((m) => m.message) });
            return true;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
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

    it('does not say it has flushed while a save a let-go number started is still on its way', async () => {
        let arrive: (() => void) | undefined;
        vi.mocked(memory.getMemoryStorage().saveMemory).mockImplementationOnce(
            () => new Promise<boolean>((resolve) => (arrive = () => resolve(true))),
        );
        annaSpeaks();
        memory.release(BOT, NUMBER);

        let flushed = false;
        const flushing = memory.flushAllPendingSaves().then(() => (flushed = true));
        await vi.advanceTimersByTimeAsync(0);
        expect(arrive).toBeDefined();
        expect(flushed).toBe(false);

        arrive!();
        await flushing;
        expect(flushed).toBe(true);
    });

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

    it('keeps a first line whose turn began before it was known who they were', async () => {
        const turn = memory.turnOf(BOT, NUMBER);
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.release(BOT, NUMBER);
        benArrives();

        turn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([
            { userUuid: 'anna', lines: ['and here is the plan'] },
            { userUuid: 'ben', lines: ['hello'] },
        ]);
        expect(guests[0]).toEqual(['anna', false]);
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

    it('counts the conversation a late line began, for someone already known too', async () => {
        annaSpeaks();
        memory.startConversation(BOT, NUMBER);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);

        annasTurn(() => {
            const theirs = ConversationMemory.ofTurn(BOT, NUMBER)!;
            theirs.startConversation(BOT, NUMBER);
            theirs.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble');
            // One conversation, however many lines it has
            theirs.addMessage(BOT, NUMBER, 'and one more', 'person', 'bubble');
        });
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        expect(memory.getMemory(BOT, NUMBER + 1)?.relationship).toMatchObject({ totalConversations: 2, totalMessages: 3 });
    });

    it('keeps the lines of both chats when two tabs of one person end one after the other', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'said in the first tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(10);
        memory.addMessage(BOT, NUMBER + 1, 'said in the second tab', 'person', 'bubble');

        memory.release(BOT, NUMBER);
        memory.release(BOT, NUMBER + 1);
        memory.setUserUuid(BOT, NUMBER + 2, 'anna', true);

        expect(memory.getMemory(BOT, NUMBER + 2)?.conversationHistory.map((m) => m.message)).toEqual(['said in the first tab', 'said in the second tab']);
    });

    it('saves the lines of both tabs, whichever of them saves last', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'said in the first tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        memory.addMessage(BOT, NUMBER + 1, 'said in the second tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(saved.at(-1)?.lines).toEqual(['said in the first tab', 'said in the second tab']);

        memory.addMessage(BOT, NUMBER, 'and one more', 'person', 'bubble');
        memory.release(BOT, NUMBER + 1);
        memory.release(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(40_000);
        expect(saved.at(-1)?.lines).toEqual(['said in the first tab', 'said in the second tab', 'and one more']);
    });

    it('names a file in every copy of its line when the id comes after the connection ended', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        const name = annasTurn(() => {
            memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
            return memory.fileNoteNamer(BOT, NUMBER);
        });
        memory.release(BOT, NUMBER);
        benArrives();

        name('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.filter((one) => one.userUuid === 'anna').at(-1)?.lines).toEqual(['look [file 12: plan]']);
        expect(lines()).toEqual(['hello']);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['look [file 12: plan]']);
    });

    it('saves the name of a file sent in one tab when another tab was saved since', async () => {
        const times: number[] = [];
        vi.mocked(memory.getMemoryStorage().saveMemory).mockImplementation(async (_bot, one) => {
            // Orbit keeps the newest copy and skips an older one
            if (one.lastUpdated >= (times.at(-1) ?? 0)) {
                times.push(one.lastUpdated);
                saved.push({ userUuid: one.userUuid, lines: one.conversationHistory.map((m) => m.message) });
            }
            return true;
        });
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
        const name = memory.fileNoteNamer(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(10);
        memory.addMessage(BOT, NUMBER + 1, 'said in the second tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);

        name('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(40_000);

        expect(saved.at(-1)?.lines).toEqual(['look [file 12: plan]', 'said in the second tab']);
    });

    describe('what two tabs of one person each learned', () => {
        let info: Array<BotPlayerMemory['personalInfo']>;
        beforeEach(() => {
            info = [];
            vi.mocked(memory.getMemoryStorage().saveMemory).mockImplementation(async (_bot, one) => {
                info.push(structuredClone(one.personalInfo));
                return true;
            });
            memory.setUserUuid(BOT, NUMBER, 'anna', true);
            memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        });
        const say = async (number: number, line: string) => {
            memory.addMessage(BOT, number, line, 'person', 'bubble');
            await vi.advanceTimersByTimeAsync(1_000);
        };

        it('is saved together, whichever tab saves last, and kept together when both end', async () => {
            await say(NUMBER, 'My name is Anna. I like green tea');
            await say(NUMBER + 1, 'I like jazz');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(info.at(-1)?.name).toBe('Anna');
            expect(info.at(-1)?.preferences).toEqual(expect.arrayContaining(['green tea', 'jazz']));

            memory.release(BOT, NUMBER);
            memory.release(BOT, NUMBER + 1);
            memory.setUserUuid(BOT, NUMBER + 2, 'anna', true);
            memory.addMessage(BOT, NUMBER + 2, 'hello again', 'person', 'bubble');
            expect(memory.getMemory(BOT, NUMBER + 2)?.personalInfo.preferences).toEqual(
                expect.arrayContaining(['green tea', 'jazz']),
            );
        });

        it('takes what was said last where the two disagree', async () => {
            await say(NUMBER, 'My name is Anna. I like green tea');
            await say(NUMBER + 1, "My name is Annie. I don't like green tea");
            // The first tab saves again, without having heard either
            await say(NUMBER, 'what is the weather');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(info.at(-1)?.name).toBe('Annie');
            expect(info.at(-1)?.preferences ?? []).not.toContain('green tea');
            expect([...(info.at(-1)?.facts.values() ?? [])]).toContain('green tea');
        });

        it.each([
            ['a name', 'My name is Anna', 'My name is Sara', 'Anna'],
            ['a like they took back', 'I like tea', "I don't like tea", 'tea'],
            ['a dislike they took back', "I don't like tea", 'I like tea', 'tea'],
            ['a plain like that became the favorite', 'I like pizza', 'My favorite food is pizza', 'pizza'],
        ])('does not put the older one back when the newer is forgotten: %s', async (_what, before, after, older) => {
            await say(NUMBER, before);
            memory.release(BOT, NUMBER);
            memory.release(BOT, NUMBER + 1);
            await vi.advanceTimersByTimeAsync(60_000);
            memory.setUserUuid(BOT, NUMBER, 'anna', true);
            await say(NUMBER, after);
            const items = memoryItemsOf(memory.getMemory(BOT, NUMBER)!);
            expect(items).toHaveLength(1);
            await memory.forgetThings(BOT, NUMBER, new Set([items[0].id]), new Map([[items[0].id, items[0].kind]]));
            await say(NUMBER, 'thanks');
            await vi.advanceTimersByTimeAsync(60_000);
            const left = [info.at(-1)?.name, ...(info.at(-1)?.preferences ?? []), ...(info.at(-1)?.facts.values() ?? [])];
            expect(left).not.toContain(older);
            memory.release(BOT, NUMBER);
            memory.setUserUuid(BOT, NUMBER + 2, 'anna', true);
            expect(memoryItemsOf(memory.getMemory(BOT, NUMBER + 2)!)).toEqual([]);
        });

        it('keeps what was known of them when they speak before the game says who they are', async () => {
            await say(NUMBER, 'My name is Anna. I like green tea');
            memory.addMessage(BOT, NUMBER + 5, 'I like jazz', 'person', 'bubble');
            memory.setUserUuid(BOT, NUMBER + 5, 'anna', true);
            await say(NUMBER, 'what is the weather');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(info.at(-1)?.name).toBe('Anna');
            expect(info.at(-1)?.preferences).toEqual(expect.arrayContaining(['green tea', 'jazz']));
        });

        it('does not bring back a thing that was forgotten', async () => {
            await say(NUMBER, 'I like green tea');
            await say(NUMBER + 1, 'I like jazz');
            await vi.advanceTimersByTimeAsync(60_000);
            const like = memoryItemKey('pref', null, 'green tea');
            await memory.forgetThings(BOT, NUMBER + 1, new Set([like]), new Map([[like, 'pref']]));
            await say(NUMBER + 1, 'thanks');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(info.at(-1)?.preferences).toEqual(['jazz']);
        });
    });

    it.each([['still connected', false], ['gone', true]])('names each of two files sent in one moment in its own line, the person %s', async (_how, gone) => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const sent = () => {
            memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
            return memory.fileNoteNamer(BOT, NUMBER);
        };
        const [first, second] = [sent(), sent()];
        if (gone) memory.release(BOT, NUMBER);

        first('[file: plan]', '[file 12: plan]');
        second('[file: plan]', '[file 13: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)?.lines).toEqual(['look [file 12: plan]', 'look [file 13: plan]']);
    });

    it.each([['still connected', false], ['gone', true]])('gives a line that has left the history no part in naming the one said with it, the person %s', async (_how, gone) => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const sent = () => {
            memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
            return memory.fileNoteNamer(BOT, NUMBER);
        };
        const [first, second] = [sent(), sent()];
        while (lines().filter((line) => line.startsWith('look')).length > 1) memory.addMessage(BOT, NUMBER, 'and then', 'bot', 'bubble');
        if (gone) memory.release(BOT, NUMBER);

        first('[file: plan]', '[file 12: plan]');
        second('[file: plan]', '[file 13: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)?.lines[0]).toBe('look [file 13: plan]');
    });

    it.each([['still connected', false], ['gone', true]])('keeps and names both files of one moment when another tab saves in between, the first tab %s', async (_how, gone) => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        const sent = () => {
            memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
            return memory.fileNoteNamer(BOT, NUMBER);
        };
        const [first, second] = [sent(), sent()];
        await vi.advanceTimersByTimeAsync(10);
        if (gone) memory.release(BOT, NUMBER);
        memory.addMessage(BOT, NUMBER + 1, 'said in the second tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(saved.at(-1)?.lines).toEqual(['look [file: plan]', 'look [file: plan]', 'said in the second tab']);

        second('[file: plan]', '[file 13: plan]');
        first('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)?.lines).toEqual(['look [file 12: plan]', 'look [file 13: plan]', 'said in the second tab']);
    });

    it('saves the name of a file whose tab was closed, from the tab still open', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.addMessage(BOT, NUMBER + 1, 'said in the second tab', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(10);
        memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
        const name = memory.fileNoteNamer(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(60_000);

        name('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(60_000);

        expect(saved.at(-1)?.lines).toEqual(['said in the second tab', 'look [file 12: plan]']);
    });

    it('names a file whose line was only written after the connection ended', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        const name = annasTurn(() => {
            const own = ConversationMemory.ofTurn(BOT, NUMBER)!;
            own.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
            return own.fileNoteNamer(BOT, NUMBER);
        });
        name('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.filter((one) => one.userUuid === 'anna').at(-1)?.lines).toEqual(['my door code is 4711', 'look [file 12: plan]']);
        expect(lines()).toEqual(['hello']);
    });

    it('saves nothing of a forgotten person when a file of theirs gets its id', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'look [file: plan]', 'person', 'bubble');
        const name = memory.fileNoteNamer(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        await vi.advanceTimersByTimeAsync(0);
        memory.forget(BOT, { everyone: false, userUuids: ['anna'], rows: [{ id: 'r1', userUuid: 'anna' }] });
        saved.length = 0;

        name('[file: plan]', '[file 12: plan]');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([]);
    });

    it('counts a late line and keeps what it says about them in the copy kept for their return', () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'my name is Anna and I love tea', 'person', 'bubble'));
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);

        const back = memory.getMemory(BOT, NUMBER + 1)!;
        expect(back.relationship.totalMessages).toBe(2);
        expect(back.personalInfo.name).toBe('Anna');
        expect(back.personalInfo.preferences).toContain('tea');
    });

    it('sends again what Orbit did not take of someone who has left', async () => {
        let refusals = 2;
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            if (refusals-- > 0) return false;
            saved.push({ userUuid: one.userUuid, lines: one.conversationHistory.map((m) => m.message) });
            return true;
        });
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)).toEqual({ userUuid: 'anna', lines: ['my door code is 4711', 'and here is the plan'] });
    });

    it('sends again what Orbit did not take while they were still here, with who they are, though they left without another word', async () => {
        let refuses = true;
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            if (refuses) return false;
            guests.push([one.userUuid, one.isGuest]);
            saved.push({ userUuid: one.userUuid, lines: one.conversationHistory.map((m) => m.message) });
            return true;
        });
        annaSpeaks();
        await vi.advanceTimersByTimeAsync(40_000);
        memory.release(BOT, NUMBER);
        refuses = false;
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved).toEqual([{ userUuid: 'anna', lines: ['my door code is 4711'] }]);
        expect(guests).toEqual([['anna', false]]);
    });

    it('sends the next save of a person only when the one under way has been answered', async () => {
        const answers: Array<() => void> = [];
        const sent: string[][] = [];
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation((_bot: string, one: BotPlayerMemory) => {
            sent.push(one.conversationHistory.map((m) => m.message));
            return new Promise<boolean>((resolve) => answers.push(() => resolve(true)));
        });
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.addMessage(BOT, NUMBER, 'one', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        memory.addMessage(BOT, NUMBER, 'two', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(40_000);
        expect(sent).toHaveLength(1);

        answers[0]();
        await vi.advanceTimersByTimeAsync(0);
        expect(sent.at(-1)).toEqual(['one', 'two']);
        answers.forEach((answer) => answer());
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

    it('applies a Forget read late from the shared store to a copy still being sent, and to one waiting to be sent', async () => {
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
        const inside = memory as unknown as {
            pendingSaves: Map<string, BotPlayerMemory>;
            ledgerForget(entry: { botId: string; userUuid: string; itemKey: string; kind: string; since: number }): void;
            dropRecordedForgetsFromHeld(): void;
        };
        const waiting = { userUuid: 'anna', playerId: NUMBER, conversationHistory: [], personalInfo: { facts: new Map([['allergy', 'nuts']]), preferences: [], interests: [] } } as unknown as BotPlayerMemory;
        inside.pendingSaves.set(`${BOT}_99`, waiting);

        // What another bot server's Forget left in the store, taken in after both copies were made
        inside.ledgerForget({ botId: BOT, userUuid: 'anna', itemKey: memoryItemKey('fact', 'allergy', 'nuts'), kind: 'fact', since: 0 });
        inside.dropRecordedForgetsFromHeld();

        expect(sending?.personalInfo.facts.has('allergy')).toBe(false);
        expect(waiting.personalInfo.facts.has('allergy')).toBe(false);
        inside.pendingSaves.delete(`${BOT}_99`);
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

    it('carries out a Forget that comes with the answer to a save the last holder started', async () => {
        vi.useRealTimers();
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false, debounceInterval: 5 });
        let answer: () => void = () => undefined;
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockImplementation(async (_bot: string, one: BotPlayerMemory) => {
            if (one.userUuid !== 'anna') return true;
            await new Promise<void>((resolve) => (answer = resolve));
            memory.forget(BOT, { everyone: false, userUuids: ['ben'], rows: [{ id: 'r1', userUuid: 'ben' }] });
            return true;
        });
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.turnOf(BOT, NUMBER)(() => memory.addMessage(BOT, NUMBER, 'hi', 'person', 'bubble'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        memory.release(BOT, NUMBER);
        benArrives();

        answer();
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(memory.getMemory(BOT, NUMBER)).toBeNull();
    });

    it('does not bring back a line said before a Forget, also when they are back and talking', () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        memory.forget(BOT, { everyone: false, userUuids: ['anna'], rows: [{ id: 'r1', userUuid: 'anna' }] });
        memory.addMessage(BOT, NUMBER + 1, 'hello again', 'person', 'bubble');

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));

        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['hello again']);
    });

    it('does not bring back a line said before a thing was forgotten', () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.forgetItems(BOT, [{ id: 'f1', userUuid: 'anna', itemKey: memoryItemKey('fact', 'allergy', 'nuts'), at: 0 }] as never);

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'I am allergic to nuts', 'person', 'bubble'));
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);

        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['my door code is 4711']);
    });

    it('does not file the copy a turn still holds under the next holder', () => {
        annaSpeaks();
        const held = memory.getMemory(BOT, NUMBER)!;
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        annasTurn(() => memory.syncSnapshot(BOT, NUMBER, held));
        memory.setUserUuid(BOT, NUMBER + 1, 'ben', true);

        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['hello']);
    });

    it('keeps a first line that is only read after the connection ended', async () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(lines()).toEqual(['hello']);
        expect(saved.filter((one) => one.userUuid === 'anna').at(-1)?.lines).toEqual(['here is the plan']);
        // A signed-in person's row, not a guest's
        expect(guests.filter(([who]) => who === 'anna').at(-1)).toEqual(['anna', false]);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['here is the plan']);
    });

    it('saves a late line when its person is back under the same number', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        await vi.advanceTimersByTimeAsync(120_000);
        saved.length = 0;

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)?.lines).toEqual(['my door code is 4711', 'and here is the plan']);
        expect(saved.at(-1)?.userUuid).toBe('anna');
    });

    it('takes a thing forgotten meanwhile out of the copy a running turn still reads', async () => {
        annaSpeaks();
        memory.addMessage(BOT, NUMBER, 'my cat is called Miso', 'person', 'bubble');
        const held = memory.getMemory(BOT, NUMBER)!;
        held.personalInfo.name = 'Anna';
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        benArrives();
        // Once the save on the way out is done, only the turn holds her copy
        await vi.advanceTimersByTimeAsync(120_000);
        expect(annasTurn(() => memory.getMemory(BOT, NUMBER)?.personalInfo.name)).toBe('Anna');

        memory.forgetItems(BOT, [{ id: 'f1', userUuid: 'anna', itemKey: memoryItemKey('name', null, 'Anna'), at: 0 }]);

        expect(annasTurn(() => memory.getMemory(BOT, NUMBER)?.personalInfo.name)).toBeUndefined();
        expect(lines()).toEqual(['hello']);
    });

    it('leaves a running turn nothing to read of a person forgotten as a whole', () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        const otherTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        const read = () => memory.getMemory(BOT, NUMBER)?.conversationHistory.map((m) => m.message);
        expect(annasTurn(read)).toEqual(['my door code is 4711']);

        memory.forget(BOT, { everyone: false, userUuids: ['anna'] });

        expect(annasTurn(read)).toEqual([]);
        expect(otherTurn(read)).toEqual([]);
        // What the turn writes from here on is kept in its copy, and is not emptied again by the same Forget
        annasTurn(() => memory.addMessage(BOT, NUMBER, 'done', 'bot', 'bubble'));
        expect(annasTurn(read)).toEqual(['done']);
    });

    it('keeps in a turn what it writes after a Forget, when it held nothing before', () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.forget(BOT, { everyone: false, userUuids: ['anna'] });
        memory.release(BOT, NUMBER);

        annasTurn(() => memory.addMessage(BOT, NUMBER, 'are you there?', 'person', 'bubble'));

        expect(annasTurn(lines)).toEqual(['are you there?']);
    });

    it('keeps what a turn wrote after a Forget while the number was still theirs', () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.forget(BOT, { everyone: false, userUuids: ['anna'] });
        annasTurn(() => memory.addMessage(BOT, NUMBER, 'are you there?', 'person', 'bubble'));
        memory.release(BOT, NUMBER);

        expect(annasTurn(lines)).toEqual(['are you there?']);
    });

    it('keeps the copy of a turn that began after a Forget and never read it while the number was theirs', () => {
        memory.setUserUuid(BOT, NUMBER, 'anna', true);
        memory.turnOf(BOT, NUMBER)(() => memory.addMessage(BOT, NUMBER, 'hello', 'person', 'bubble'));
        memory.forgetItems(BOT, [{ id: 'f1', userUuid: 'anna', itemKey: memoryItemKey('fact', 'allergy', 'nuts'), at: 0 }] as never);
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);

        expect(annasTurn(lines)).toEqual(['hello']);
    });

    it('saves a late line when its person is back under another number', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);
        await vi.advanceTimersByTimeAsync(120_000);
        saved.length = 0;

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        await vi.advanceTimersByTimeAsync(120_000);

        expect(saved.at(-1)?.lines).toEqual(['my door code is 4711', 'and here is the plan']);
    });

    it('keeps a late line when it was somebody else who was forgotten meanwhile', async () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.forget(BOT, { everyone: false, userUuids: ['ben'], rows: [{ id: 'r1', userUuid: 'ben' }] });
        memory.forgetItems(BOT, [{ id: 'f1', userUuid: 'ben', itemKey: memoryItemKey('fact', 'allergy', 'nuts'), at: 0 }] as never);

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);

        expect(memory.getMemory(BOT, NUMBER + 1)?.conversationHistory.map((m) => m.message)).toEqual(['my door code is 4711', 'and here is the plan']);
    });

    it('drops a late line said before everyone was forgotten', () => {
        annaSpeaks();
        const annasTurn = memory.turnOf(BOT, NUMBER);
        memory.release(BOT, NUMBER);
        memory.forget(BOT, { everyone: true, userUuids: [], rows: [{ id: 'r1', userUuid: null }] });

        annasTurn(() => ConversationMemory.ofTurn(BOT, NUMBER)!.addMessage(BOT, NUMBER, 'and here is the plan', 'person', 'bubble'));
        memory.setUserUuid(BOT, NUMBER + 1, 'anna', true);

        expect(memory.getMemory(BOT, NUMBER + 1)).toBeNull();
    });

    it('keeps the copy of everyone, however many come and go: nothing reads it from Orbit again', () => {
        for (let person = 0; person < 2100; person++) {
            memory.setUserUuid(BOT, NUMBER, `person-${person}`, true);
            memory.addMessage(BOT, NUMBER, 'hello', 'person', 'bubble');
            memory.release(BOT, NUMBER);
        }

        memory.setUserUuid(BOT, NUMBER, 'person-0', true);

        expect(lines()).toEqual(['hello']);
    });

    it('goes on from what it held for someone whose number lost its memory to make room', async () => {
        (memory as unknown as { maxMemories: number }).maxMemories = 2;
        annaSpeaks();
        await vi.advanceTimersByTimeAsync(1_000);
        for (const other of [1, 2]) {
            memory.setUserUuid(BOT, NUMBER + other, `other-${other}`, true);
            memory.addMessage(BOT, NUMBER + other, 'hi', 'person', 'bubble');
            await vi.advanceTimersByTimeAsync(1_000);
        }
        expect(memory.getMemory(BOT, NUMBER)).toBeNull();

        memory.addMessage(BOT, NUMBER, 'still here', 'person', 'bubble');
        await vi.advanceTimersByTimeAsync(120_000);

        expect(lines()).toEqual(['my door code is 4711', 'still here']);
        expect(saved.filter((one) => one.userUuid === 'anna').at(-1)?.lines).toEqual(['my door code is 4711', 'still here']);
    });
});
