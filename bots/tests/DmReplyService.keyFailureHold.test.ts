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
        const line = '2 of 3 files reached this chat. Missing: bravo.pdf. Ask me and I will send just that one again.';
        reply.keepNotice(line, '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        expect(JSON.stringify(memory.conversationHistory)).toContain('Missing: bravo.pdf');
    });

    it('is not kept when Matrix gave the line no event (it never reached the person)', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('No file went with that message. Ask me and I will send it.', undefined);
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        expect(JSON.stringify(memory.conversationHistory)).not.toContain('No file went');
    });

    it('carries the review mark of the reply that produced it, so a file named from a review stays held', async () => {
        const dm = await service(undefined, [{ usedReviewNotes: true }]);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('That file did not reach this chat: "bravo.pdf". Ask me and I will send it again.', '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        const line = memory.conversationHistory.find((m: { message?: string }) => m.message?.includes('bravo.pdf'));
        expect(line?.fromReview).toBe(true);
    });

    it('carries no review mark when the reply used no review notes', async () => {
        const dm = await service(undefined);
        const reply = await (dm as any).replyNow(BOT, person, 'send me the PDFs', [], { roomId: '!room' });
        reply.keepNotice('That file did not reach this chat: "bravo.pdf". Ask me and I will send it again.', '$evt');
        const memory = (dm as any).conversationMemory.getMemory(BOT, dm.playerIdFor(person.matrixUserId));
        const line = memory.conversationHistory.find((m: { message?: string }) => m.message?.includes('bravo.pdf'));
        expect(line?.fromReview).toBeUndefined();
    });
});
