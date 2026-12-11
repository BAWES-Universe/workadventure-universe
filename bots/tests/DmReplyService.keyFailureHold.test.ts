import { describe, expect, it, vi } from 'vitest';

/**
 * A failure kept for the chat that is let go because the reply has words (a visible answer whose continuation was refused) must let go of the notice hold it
 * may have taken, or it keeps the owner's next refusals from being told for the length of the hold (CodeRabbit on #2216).
 */

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

async function service(failure: Record<string, unknown> | undefined) {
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
