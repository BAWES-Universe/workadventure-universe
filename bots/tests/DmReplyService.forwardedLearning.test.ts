import { describe, expect, it, vi } from 'vitest';
import { forwardedText } from '../matrix/Forwarded';

/**
 * What a Brick learns about a person from a forwarded message (game, 8 Dec): only from what they wrote themselves. The words they forwarded
 * are somebody else's: a friend's "my name is Sam" is not the name of the person who passed it on.
 */

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

async function service() {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
    const memory = new ConversationMemory();
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => true,
        aiService: {
            generateBotResponseStream: vi.fn(async function* () {
                yield { content: 'Done.', done: true };
            }),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
        },
        conversationMemory: memory,
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    const nameLearned = () => {
        const id = (dm as any).playerIdFor(person.matrixUserId);
        return memory.getMemory(BOT, id)?.personalInfo.name ?? null;
    };
    return { dm: dm as any, nameLearned, memory };
}

describe('learning from a message in a direct chat', () => {
    it('does not take a forwarded "my name is Sam" as the name of the person who forwarded it', async () => {
        const { dm, nameLearned } = await service();
        await dm.replyNow(BOT, person, forwardedText({ note: 'Reply to this for me', words: 'my name is Sam' }), [], { roomId: '!room' });
        expect(nameLearned()).not.toBe('Sam');
    });

    it('still learns from what the person wrote with it', async () => {
        const { dm, nameLearned } = await service();
        await dm.replyNow(BOT, person, forwardedText({ note: 'my name is Noor, reply to this', words: 'my name is Sam' }), [], { roomId: '!room' });
        expect(nameLearned()).toBe('Noor');
    });

    it('learns from an ordinary message as before', async () => {
        const { dm, nameLearned } = await service();
        await dm.replyNow(BOT, person, 'my name is Noor', [], { roomId: '!room' });
        expect(nameLearned()).toBe('Noor');
    });

    it('keeps the forwarded words in the history, where the Brick reads them as material', async () => {
        const { dm, memory } = await service();
        await dm.replyNow(BOT, person, forwardedText({ note: 'Reply to this', words: 'my name is Sam' }), [], { roomId: '!room' });
        const id = dm.playerIdFor(person.matrixUserId);
        expect(memory.getMemory(BOT, id)?.conversationHistory[0].message).toContain('> my name is Sam');
    });
});

describe('what is offered as "my exact words" on a suggestion', () => {
    it('is only what they typed in this turn', async () => {
        const { dm, memory } = await service();
        const typed = () => memory.getMemory(BOT, dm.playerIdFor(person.matrixUserId))?.typedWords;
        await dm.replyNow(BOT, person, forwardedText({ note: 'Reply to this', words: 'my name is Sam' }), [], { roomId: '!room', typed: 'Reply to this' });
        expect(typed()).toBe('Reply to this');
        // A forward with no note, a line the system wrote and a tapped card carry nothing of theirs, and nothing is left from the turn before
        await dm.replyNow(BOT, person, forwardedText({ note: '', words: 'my name is Sam' }), [], { roomId: '!room' });
        expect(typed()).toBeUndefined();
        await dm.replyNow(BOT, person, 'The file is ready.', [], { roomId: '!room', note: true, typed: 'The file is ready.' });
        expect(typed()).toBeUndefined();
        await dm.replyNow(BOT, person, 'Start a new job', [], { roomId: '!room', newJobAsked: { title: 'Report' }, typed: 'Start a new job' });
        expect(typed()).toBeUndefined();
    });

    it('covers each of the messages answered together', async () => {
        const { dm } = await service();
        Object.assign(dm, { queues: new Map(), waiting: new Map() });
        const seen: unknown[] = [];
        dm.replyNow = vi.fn(async (_bot: string, _person: unknown, _text: string, _files: unknown, hooks: { typed?: string }) => {
            seen.push(hooks.typed);
            return null;
        });
        await Promise.all(['one', 'two', 'three'].map((words) => dm.reply(BOT, person, words, [], { typed: words })));
        expect(seen).toEqual(['one', 'two\nthree']);
    });
});
