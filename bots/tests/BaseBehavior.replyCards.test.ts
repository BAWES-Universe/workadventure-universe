/** A replacement attempt (asked for again after a repeat) may make cards of its own: they stand aside for its answer checks too. */
import { describe, expect, it, vi } from 'vitest';
import { BaseBehavior } from '../behaviors/BaseBehavior';
import { ResponseProcessor } from '../ai/ResponseProcessor';
import { runShowCards, shieldCards } from '../ai/ReplyCards';
import type { CardPictureFinder } from '../services/CardPictures';

const rulesCard = {
    kind: 'shortlist',
    title: 'Board game RULES books',
    items: [
        { title: 'RULES of Chess', link: 'https://books.example/chess' },
        { title: 'GUIDELINES for Go', link: 'https://books.example/go' },
    ],
};
const finder = { findAll: vi.fn(async () => [{ miss: 'no_link' as const }, { miss: 'no_link' as const }]) } as unknown as CardPictureFinder;

class TestBehavior extends BaseBehavior {
    constructor(replacement: string) {
        super({ type: 'idle' });
        this.bot = { sendStreamMessage: vi.fn() } as unknown as NonNullable<typeof this.bot>;
        this.aiService = {
            isRestingLine: () => false,
            generateBotResponseStream: async function* () {
                yield await Promise.resolve({ content: replacement, done: true });
            },
        } as unknown as NonNullable<typeof this.aiService>;
        this.responseProcessor = new ResponseProcessor({ recordMetrics: vi.fn(), recordResponseQuality: vi.fn() } as never, { monitorResponse: vi.fn() } as never);
    }
    update(): void {}
    protected async generateAIResponseStream(): Promise<void> {}
    again(params: { first: string; shieldReplacement?: Parameters<TestBehavior['regenerateOnRepetition']>[0]['shieldReplacement'] }) {
        // the first answer is on record, so the same one again scores as a repeat
        const processor = this.responseProcessor!;
        const processed = processor.processResponse('b1', 1, params.first, '', 10, undefined);
        processor.processResponse('b1', 1, params.first, '', 10, undefined);
        return this.regenerateOnRepetition({
            botId: 'b1',
            playerId: 1,
            playerMessage: 'Which books?',
            chatInstructions: '',
            aiProviderRef: 'x',
            spaceName: 'dm',
            context: '',
            processed: { ...processed, metrics: { ...processed.metrics, repetitionScore: 0.9 } },
            processedMessage: params.first,
            fullMessage: params.first,
            responseId: 'r',
            debugLabel: 'test',
            shieldReplacement: params.shieldReplacement,
        });
    }
}

describe('a replacement attempt with cards of its own', () => {
    it('keeps its cards through the answer checks when it is shielded, and loses them when it is not', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const made = (await runShowCards({ pieces: [{ text: 'Another try.' }, { card: rulesCard }] }, finder)).cards!;
        const kept: { pending?: unknown } = {};

        // without the shield the check cuts the multi-line reply to its first line (a title says RULES)
        const bare = new TestBehavior(made.body);
        const plain = await bare.again({ first: 'Something else entirely.' });
        expect(plain.processedMessage).not.toBe(made.body);

        const shieldedBot = new TestBehavior(made.body);
        const result = await shieldedBot.again({
            first: 'Something else entirely.',
            shieldReplacement: (replacement) => {
                const shield = shieldCards(made, replacement);
                return {
                    text: shield.text,
                    restore: (checked) => {
                        const restored = shield.restore(checked);
                        kept.pending = restored.pending;
                        return restored.text;
                    },
                };
            },
        });
        expect(result.processedMessage).toBe(made.body);
        expect(kept.pending).toMatchObject({ body: made.body });
        vi.unstubAllEnvs();
    });
});
