import { describe, expect, it, vi } from 'vitest';

/**
 * A failure kept for the chat that is let go because the reply has words (a visible answer whose continuation was refused) must let go of the notice hold it
 * may have taken, or it keeps the owner's next refusals from being told for the length of the hold (CodeRabbit on #2216).
 */

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

async function service(failure: Record<string, unknown> | undefined, before: Record<string, unknown>[] = []) {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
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
                for (const chunk of before) yield chunk;
                yield { content: 'Here is the start of it.', done: true };
            }),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
            takeKeyFailure: vi.fn(() => failure),
        },
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    return dm;
}

describe('the failure kept for a reply that has words', () => {
    it('is not carried, and lets go of the notice hold it may have taken', async () => {
        const noticeFailed = vi.fn();
        const dm = await service({ reason: 'model_refused', provider: 'OpenAI', model: 'gpt-x', askerIsOwner: true, noticeNow: true, noticeFailed });
        const reply = await (dm as any).replyNow(BOT, person, 'hello', [], { roomId: '!room' });
        expect(reply.text).toContain('Here is the start of it.');
        expect(reply.keyFailure).toBeUndefined();
        expect(noticeFailed).toHaveBeenCalledTimes(1);
    });
});

describe('the fixed line about files that did not arrive (game #2247)', () => {
    it('is kept in the history once it reached the chat, so the next turn knows which file is missing', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        const line = '2 of 3 files reached this chat. Missing: bravo.pdf. Ask me and I will try to send just that one again.';
        reply.keepNotice(line, '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        expect(JSON.stringify(memory.conversationHistory)).toContain('Missing: bravo.pdf');
    });

    it('is not kept when Matrix gave the line no event (it never reached the person)', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('No file went with that message. Ask me and I will try to send it.', undefined);
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        expect(JSON.stringify(memory.conversationHistory)).not.toContain('No file went');
    });

    it('carries the review mark of the reply that produced it, so a file named from a review stays held', async () => {
        const dm = await service(undefined, [{ usedReviewNotes: true }]);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('That file did not reach this chat: "bravo.pdf". Ask me and I will try to send it again.', '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        const line = memory.conversationHistory.find((m: { message?: string }) => m.message?.includes('bravo.pdf'));
        expect(line?.fromReview).toBe(true);
    });

    it('carries no review mark when the reply used no review notes', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('That file did not reach this chat: "bravo.pdf". Ask me and I will try to send it again.', '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        const line = memory.conversationHistory.find((m: { message?: string }) => m.message?.includes('bravo.pdf'));
        expect(line?.fromReview).toBeUndefined();
    });
});

describe('the words the history keeps when the chat changed them (game #2247)', () => {
    it('keeps the corrected words when they are given, and the reply words otherwise', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDF', [], { roomId: '!room' });
        reply.keep('$evt', 'No file went with that message. Ask me and I will try to send it.');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        const bot = memory.conversationHistory.filter((m: { sender: string }) => m.sender === 'bot');
        expect(bot.map((m: { message: string }) => m.message)).toEqual(['No file went with that message. Ask me and I will try to send it.']);

        const other = await service(undefined);
        const again = await (other as any).replyNow(BOT, person, 'hello', [], { roomId: '!room' });
        again.keep('$evt2');
        const kept = (other as any).conversationMemory
            .getMemory(BOT, other.playerIdFor(person.matrixUserId))
            .conversationHistory.filter((m: { sender: string }) => m.sender === 'bot');
        expect(kept.map((m: { message: string }) => m.message)).toEqual(['Here is the start of it.']);
    });
});

describe('the words apart from the fixed job lines (game #2247, CodeRabbit on 8d406f78)', () => {
    it("hands the chat the reply's own words and the job lines apart, so a change to the words never touches a line", async () => {
        const dm = await service(undefined);
        const playerId = dm.playerIdFor(person.matrixUserId);
        (dm as any).conversationMemory.addMessage(BOT, playerId, 'hello', 'person');
        const line = 'Your job is done.';
        (dm as any).conversationMemory.getMemory(BOT, playerId).computerConfirmations = { tell: () => [line], deliver: vi.fn(), notes: () => [] };
        const reply = await (dm as any).replyNow(BOT, person, 'how is it going', [], { roomId: '!room' });
        expect(reply.ownWords).toBe('Here is the start of it.');
        expect(reply.jobLines).toEqual([line]);
        expect(reply.text).toContain(line);
        expect(reply.text.startsWith('Here is the start of it.')).toBe(true);
    });

    it('sets neither when the reply names no job', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'hello', [], { roomId: '!room' });
        expect(reply.ownWords).toBeUndefined();
        expect(reply.jobLines).toBeUndefined();
    });
});
