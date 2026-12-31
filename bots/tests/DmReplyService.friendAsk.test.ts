import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A turn that asks a friend's Brick: when that is all it did, the offer card is the whole reply. A file or any other
 * tool's work made in the same turn still reaches the person.
 */

const offered = vi.fn();
vi.mock('../server/FriendAskRunner', () => ({
    friendTurnFor: async () => ({ asked: undefined }),
    offerFromOwner: (...args: unknown[]) => offered(...args),
}));

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const person = { matrixUserId: '@alice:matrix.test', uuid: 'uuid-alice', name: 'Alice', isGuest: false };
const question = 'Are you free on Thursday?';
const card = { text: '', media: [], answeredTogether: true };
const file = { url: 'https://files.test/menu.png', originalUrl: 'https://files.test/menu.png', mimeType: 'image/png', caption: 'Menu' };

type Chunk = Record<string, unknown>;

/** `work` is what the turn does besides asking: it gets the turn's memory. */
async function reply(chunks: Chunk[], work: (held: any) => void = () => {}) {
    const { DmReplyService } = await import('../server/DmReplyService');
    const { ConversationMemory } = await import('../memory/ConversationMemory');
    const memory = new ConversationMemory();
    const dm = Object.create(DmReplyService.prototype) as any;
    Object.assign(dm, {
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p', brick: { ownerUuid: person.uuid } }),
        shouldShowToolCalls: async () => false,
        aiService: {
            generateBotResponseStream: vi.fn(async function* (_bot: string, playerId: number) {
                const held = memory.getMemory(BOT, playerId) as any;
                held.friendAsk.asked = { friendName: 'Dana', question };
                work(held);
                yield* chunks;
            }),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
        },
        conversationMemory: memory,
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
    });
    return dm.replyNow(BOT, person, 'make us a menu and ask Dana about Thursday', [], { roomId: '!room', eventId: '$typed' });
}

const onlyAsked: Chunk[] = [{ content: question, done: false }, { content: '', done: true }];

describe('a reply that asked a friend', () => {
    beforeEach(() => offered.mockReset().mockResolvedValue(card));

    it('is the card alone when asking is all it did', async () => {
        expect(await reply(onlyAsked)).toBe(card);
    });

    it('keeps a request sent to another of the owner’s Bricks in the same turn', async () => {
        const made = await reply(onlyAsked, (held) => (held.pendingWork = 'job-1'));
        expect(made.work).toBe('job-1');
        expect(made.answeredTogether).toBeUndefined();
    });

    it('keeps the skill card and its accompanying words when the same reply asks a friend', async () => {
        const offer = { title: 'Plan a menu', steps: 'Ask about food preferences.' };
        const made = await reply([{ content: 'You can save this menu plan.', done: true }], (held) => (held.pendingSkillOffer = offer));
        expect(made.text).toBe('You can save this menu plan.');
        expect(made.skillOffer).toEqual({ botId: BOT, ...offer });
        expect(made.answeredTogether).toBeUndefined();
    });

    it('keeps a spreadsheet made in the same reply even without a progress step', async () => {
        const { queueSheetPart } = await import('../ai/SpreadsheetTools');
        const item = {
            url: 'https://files.test/Menu.xlsx', name: 'Menu.xlsx', mediaType: 'file' as const,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            createdAt: Date.now(), retryCount: 0,
            sheetPart: { forOne: true, stillAllowed: async () => true, sent: vi.fn() },
        };
        const made = await reply(onlyAsked, (held) => queueSheetPart(held, item));
        expect(made.media).toEqual([item]);
        expect(made.answeredTogether).toBeUndefined();
    });

    it('still delivers a file made in the same turn', async () => {
        const made = await reply(
            [{ reset: true, content: '', done: false }, { content: '', done: true }],
            (held) => (held.pendingMedia = [file])
        );
        expect(made.media).toEqual([file]);
        expect(made.answeredTogether).toBeUndefined();
    });

    it('keeps the words about other work, with why there is no card after them', async () => {
        offered.mockResolvedValue({ text: 'I couldn’t find a friend with that name.', media: [] });
        const made = await reply([{ reset: true, content: '', done: false }, { content: 'Here is the menu.', done: true }]);
        expect(made.text).toBe('Here is the menu.\n\nI couldn’t find a friend with that name.');
    });

    it('is the card when the other work left nothing to send', async () => {
        expect(await reply([{ reset: true, content: '', done: false }, { content: '', done: true }])).toBe(card);
    });
});
