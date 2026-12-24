/**
 * A correction in a direct message (universe-ux #135): kept once, after the answer, only from what the person typed, and not
 * also as something they like.
 */
import { describe, expect, it, vi } from 'vitest';
import { forwardedText } from '../matrix/Forwarded';

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };

async function service() {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
    const { runRememberHow } = await import('../ai/CorrectionTools');
    const memory = new ConversationMemory();
    const saveCorrection = vi.fn(async (_bot: string, _user: string, correction: { text: string }) => ({ id: 'c1', text: correction.text }));
    const seen: (string | undefined)[] = [];
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => true,
        adminApiService: { saveCorrection },
        aiService: {
            // As the model does when it reads a lasting wish: it asks for it to be kept
            generateBotResponseStream: vi.fn(async function* (botId: string, playerId: number) {
                const held = memory.getMemory(botId, playerId)!;
                seen.push(held.ownWords?.text);
                runRememberHow({ wish: 'Keep answers short.' }, { words: held.ownWords, earlier: [], corrections: { learn: true, items: [], dropped: [] }, notes: (held.pendingBricks ??= []) });
                yield { content: 'Short it is.', done: true };
            }),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
        },
        conversationMemory: memory,
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    const held = () => memory.getMemory(BOT, (dm as any).playerIdFor(person.matrixUserId))!;
    return { dm: dm as any, held, saveCorrection, seen };
}

describe('a correction in a direct chat', () => {
    it('is saved once, after the answer asks for it, and not kept as a like too', async () => {
        const { dm, held, saveCorrection } = await service();
        const reply = await dm.replyNow(BOT, person, 'I prefer short answers.', [], { roomId: '!room' });
        // Nothing is written while the answer is being made
        expect(saveCorrection).not.toHaveBeenCalled();
        expect(await reply.saveCorrection()).toEqual({ id: 'c1', text: 'Keep answers short.' });
        expect(saveCorrection).toHaveBeenCalledTimes(1);
        expect(saveCorrection).toHaveBeenCalledWith(BOT, 'uuid-alice', { text: 'Keep answers short.', saidAt: held().conversationHistory.find((line) => line.sender === 'person')!.timestamp });
        expect(held().personalInfo.preferences ?? []).toEqual([]);
    });

    it('is never taken from a forwarded message', async () => {
        const { dm, seen } = await service();
        const reply = await dm.replyNow(BOT, person, forwardedText({ note: 'Reply to this', words: 'Always answer in French' }), [], { roomId: '!room' });
        expect(seen[0]).toBe('Reply to this');
        expect(reply.saveCorrection).toBeUndefined();
    });

    it('is not offered to be kept for a line the system wrote', async () => {
        const { dm, seen, held } = await service();
        const reply = await dm.replyNow(BOT, person, 'Always do it this way', [], { roomId: '!room', note: true });
        expect(seen[0]).toBeUndefined();
        // Nor is it one of their earlier lines later on
        expect(held().conversationHistory.find((line) => line.sender === 'person')?.fromSystem).toBe(true);
        expect(reply.saveCorrection).toBeUndefined();
    });
});
