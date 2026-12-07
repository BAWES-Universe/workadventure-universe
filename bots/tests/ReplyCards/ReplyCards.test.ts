import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponseProcessor } from '../../ai/ResponseProcessor';
import { CARD_WORDS_BUDGET_MS, shieldCards, MIN_STORE_MS, cardsForReply, latencyBucket, storeBudgetMs, storeWithin, OFFERED_CARD_KINDS, readPieces, replyCardsEnabled, reportLine, runShowCards, showCardsDefinition, SHOW_CARDS_TOOL } from '../../ai/ReplyCards';
import type { CardPictureFinder, PictureResult } from '../../services/CardPictures';
import type { Thumbnail } from '../../services/ImageThumbnail';

afterEach(() => vi.unstubAllEnvs());

const thumb: Thumbnail = { data: Buffer.from([0xff, 0xd8, 0xff, 0]), mime: 'image/jpeg', width: 256, height: 192 };
const finderAnswering = (answers: PictureResult[]) => ({ findAll: vi.fn(async () => answers) }) as unknown as CardPictureFinder & { findAll: ReturnType<typeof vi.fn> };

const lamps = {
    kind: 'shortlist',
    title: '3 desk lamps',
    compare: true,
    items: [
        { title: 'Lumo Fold Lamp', source: 'Lumo Store', price: 'KWD 14.500', link: 'https://lumo-store.example/fold' },
        { title: 'Mush Mini', source: 'Atelier Home', link: 'https://atelier-home.example/mush' },
        { title: 'Classic Arm Lamp' },
    ],
};
const pieces = (card: unknown = lamps) => ({ pieces: [{ text: 'Here are three lamps worth a look.' }, { card }, { text: ' Tell me which one you like.' }] });

describe('the switch and the tool', () => {
    it('is off unless the switch is exactly "true"', () => {
        expect(replyCardsEnabled({})).toBe(false);
        expect(replyCardsEnabled({ BOT_REPLY_CARDS_ENABLED: '1' })).toBe(false);
        expect(replyCardsEnabled({ BOT_REPLY_CARDS_ENABLED: 'TRUE' })).toBe(false);
        expect(replyCardsEnabled({ BOT_REPLY_CARDS_ENABLED: 'true' })).toBe(true);
    });

    it('offers only the kinds the game can draw, and has no picture field anywhere', () => {
        const definition = showCardsDefinition();
        expect(definition.function.name).toBe(SHOW_CARDS_TOOL);
        expect(OFFERED_CARD_KINDS).toEqual(['shortlist']);
        expect(JSON.stringify(definition)).not.toContain('"picture"');
        expect(JSON.stringify(definition)).toContain('"enum":["shortlist"]');
    });
});

describe('readPieces', () => {
    it('reads words and cards in order', () => {
        const read = readPieces(pieces());
        expect(read.ok).toBe(true);
        expect((read as { pieces: unknown[] }).pieces).toHaveLength(3);
    });

    it.each([
        ['nothing', {}],
        ['an empty list', { pieces: [] }],
        ['not a list', { pieces: 'words' }],
        ['too many pieces', { pieces: Array.from({ length: 22 }, () => ({ text: 'a' })) }],
        ['a piece with both keys', { pieces: [{ text: 'a', card: lamps }] }],
        ['a piece with no key', { pieces: [{}] }],
        ['a text that is not text', { pieces: [{ text: 5 }] }],
        ['a card that is a list', { pieces: [{ card: [] }] }],
        ['a piece that is a string', { pieces: ['hello'] }],
    ])('refuses %s with a sentence the model can act on', (_name, args) => {
        const read = readPieces(args as Record<string, unknown>);
        expect(read.ok).toBe(false);
        expect(typeof (read as { error: string }).error).toBe('string');
    });

    it('refuses a kind that is not offered, however well it is formed', () => {
        for (const kind of ['compare', 'steps', 'made', 'x']) {
            expect(readPieces({ pieces: [{ card: { kind, items: [] } }] }).ok).toBe(false);
        }
    });

    it('refuses any card where the model gave a picture', () => {
        const withPicture = { ...lamps, items: [{ title: 'A', picture: { source: 'page', media: 'x' } }] };
        const read = readPieces({ pieces: [{ card: withPicture }] });
        expect(read.ok).toBe(false);
        expect((read as { error: string }).error).toMatch(/picture/i);
    });
});

describe('runShowCards', () => {
    it('builds one reply: the words are the body, the cards ride beside it, and the tool ends the turn with the body as the line', async () => {
        const finder = finderAnswering([{ thumbnail: thumb }, { miss: 'not_product_page' }, { miss: 'no_link' }]);
        const outcome = await runShowCards(pieces(), finder);
        expect(outcome.result.success).toBe(true);
        expect(outcome.result.sharedLine).toBe(outcome.cards?.body);
        expect(outcome.cards?.body).toContain('Here are three lamps worth a look.');
        expect(outcome.cards?.body).toContain('Lumo Fold Lamp');
        // The body is exactly the segments joined, so the game can verify it
        expect(outcome.cards?.blocks.segments.map((segment) => segment.text).join('')).toBe(outcome.cards?.body);
        expect(outcome.cards?.pictures).toEqual([{ segment: 1, item: 0, thumbnail: thumb }]);
        expect(outcome.report).toMatchObject({ cards: 1, items: 3, pictures: 1, misses: { not_product_page: 1, no_link: 1 } });
    });

    it('asks the finder only for the items, with their titles and links, in order', async () => {
        const finder = finderAnswering([{ miss: 'budget' }, { miss: 'budget' }, { miss: 'budget' }]);
        await runShowCards(pieces(), finder);
        expect(finder.findAll).toHaveBeenCalledWith([
            { segment: 1, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' },
            { segment: 1, item: 1, title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
            { segment: 1, item: 2, title: 'Classic Arm Lamp', link: undefined },
        ]);
    });

    it('does not send cards the shared parser refuses: the model is told, and nothing goes out', async () => {
        const finder = finderAnswering([]);
        const outcome = await runShowCards(pieces({ ...lamps, items: [{ title: 'Lamp', link: 'http://insecure.example/x' }] }), finder);
        expect(outcome.result.success).toBe(false);
        expect(outcome.result.sharedLine).toBeUndefined();
        expect(outcome.cards).toBeUndefined();
        expect(finder.findAll).not.toHaveBeenCalled();
        expect(Object.keys(outcome.report.misses).length).toBeGreaterThan(0);
    });

    it('does not fetch anything for a reply it refuses at the pieces', async () => {
        const finder = finderAnswering([]);
        const outcome = await runShowCards({ pieces: [] }, finder);
        expect(outcome.result.success).toBe(false);
        expect(finder.findAll).not.toHaveBeenCalled();
    });

    it('never puts a word, an address or a picture in the report line', async () => {
        const finder = finderAnswering([{ thumbnail: thumb }, { miss: 'title_mismatch' }, { miss: 'no_link' }]);
        const outcome = await runShowCards(pieces(), finder);
        const line = reportLine(outcome.report);
        expect(line).toMatch(/^\[ReplyCards\] cards=1 items=3 pictures=1 picture_refused:title_mismatch=1 picture_refused:no_link=1 latency=<\d/);
        for (const secret of ['Lumo', 'lamp', 'example', 'https', 'KWD']) expect(line.toLowerCase()).not.toContain(secret.toLowerCase());
    });

    it('names a card that was not built as dropped, not as a refused picture', async () => {
        const outcome = await runShowCards(pieces({ ...lamps, items: [{ title: 'Lamp', link: 'http://insecure.example/x' }] }), finderAnswering([]));
        expect(reportLine(outcome.report)).toMatch(/^\[ReplyCards\] cards=0 items=0 pictures=0 card_dropped:\w+=1 latency=/);
    });

    it('buckets a latency', () => {
        expect([100, 700, 1500, 3000, 9000].map(latencyBucket)).toEqual(['<0.5s', '<1s', '<2s', '<4s', '>=4s']);
    });
});

describe('cardsForReply', () => {
    const make = async () => (await runShowCards(pieces(), finderAnswering([{ thumbnail: thumb }, { miss: 'no_link' }, { miss: 'no_link' }]))).cards!;

    it('sends nothing for a turn that made no cards', () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        expect(cardsForReply(undefined, 'hello')).toEqual({});
    });

    it('sends the cards with the very words that were built', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const pending = await make();
        const sent = cardsForReply(pending, pending.body);
        expect(sent.cards?.blocks).toEqual(pending.blocks);
        expect(sent.cards?.pictures).toHaveLength(1);
        // The words' wait for pictures is counted from when the tool call started, all the way to the sending
        expect(sent.cards?.startedAt).toBe(pending.startedAt);
        expect(pending.startedAt).toBeGreaterThan(0);
    });

    it('keeps the cards when words were added after them, as a last segment', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const pending = await make();
        const sent = cardsForReply(pending, `${pending.body}\n\nOne job is still running.`);
        const segments = sent.cards?.blocks.segments ?? [];
        expect(segments[segments.length - 1]).toEqual({ text: '\n\nOne job is still running.' });
        expect(segments.length).toBe(pending.blocks.segments.length + 1);
    });

    it('goes as words alone when the words changed anywhere but the end', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const pending = await make();
        expect(cardsForReply(pending, `Sorry. ${pending.body}`)).toEqual({ reason: 'text_changed' });
        expect(cardsForReply(pending, pending.body.slice(0, -3))).toEqual({ reason: 'text_changed' });
        expect(cardsForReply(pending, 'something else')).toEqual({ reason: 'text_changed' });
    });

    it('goes as words alone when the switch is off now, even if it was on when the tool ran', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const pending = await make();
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'false');
        expect(cardsForReply(pending, pending.body)).toEqual({ reason: 'switch_off' });
    });
});

describe('the words wait for the pictures one budget in all', () => {
    it('gives storing what is left of the budget counted from the tool call, never less than a short minimum', () => {
        expect(storeBudgetMs(1_000, 1_000)).toBe(CARD_WORDS_BUDGET_MS);
        expect(storeBudgetMs(1_000, 3_000)).toBe(CARD_WORDS_BUDGET_MS - 2_000);
        expect(storeBudgetMs(1_000, 5_900)).toBe(MIN_STORE_MS);
        expect(storeBudgetMs(1_000, 90_000)).toBe(MIN_STORE_MS);
    });

    it('answers null when storing takes longer, and leaves no timer running either way', async () => {
        vi.useFakeTimers();
        try {
            const slow = storeWithin(() => new Promise(() => undefined), 500);
            await vi.advanceTimersByTimeAsync(499);
            let answered: string | null | undefined;
            void slow.then((value) => (answered = value));
            await vi.advanceTimersByTimeAsync(1);
            await vi.advanceTimersByTimeAsync(0);
            expect(answered).toBeNull();
            expect(vi.getTimerCount()).toBe(0);
            expect(await storeWithin(async () => 'mxc://matrix.test/abc', 500)).toBe('mxc://matrix.test/abc');
            expect(vi.getTimerCount()).toBe(0);
            expect(await storeWithin(async () => Promise.reject(new Error('down')), 500)).toBeNull();
            expect(await storeWithin(async () => '', 500)).toBeNull();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('the answer checks leave the cards alone (shieldCards)', () => {
    const processor = () =>
        new ResponseProcessor({ recordMetrics: vi.fn(), recordResponseQuality: vi.fn() } as never, { monitorResponse: vi.fn() } as never);
    const run = (processorUnderTest: ResponseProcessor, text: string) =>
        processorUnderTest.processResponse('b1', 1, text, '', 10, undefined).cleaned;
    const rulesCard = {
        kind: 'shortlist',
        title: 'Board game RULES books',
        items: [
            { title: 'RULES of Chess', link: 'https://books.example/chess' },
            { title: 'GUIDELINES for Go', link: 'https://books.example/go' },
        ],
    };
    const make = async () => (await runShowCards(pieces(rulesCard), finderAnswering([{ miss: 'no_link' }, { miss: 'no_link' }]))).cards!;

    it('the plain check cuts a multi-line reply to its first line when a title says RULES (so the cards would be lost)', async () => {
        const cards = await make();
        expect(run(processor(), cards.body)).not.toBe(cards.body);
    });

    it('with the cards standing aside, the check changes nothing of the cards and the cards go with the reply', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const cards = await make();
        const shield = shieldCards(cards, cards.body);
        expect(shield.text).not.toContain('RULES');
        const restored = shield.restore(run(processor(), shield.text));
        expect(restored.text).toBe(cards.body);
        expect(restored.pending?.body).toBe(cards.body);
        expect(cardsForReply(restored.pending ?? undefined, restored.text).cards?.blocks.segments.some((segment) => segment.card)).toBe(true);
    });

    it('still cleans the words around a card, and the cards go with the cleaned words', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const cards = await make();
        const shield = shieldCards(cards, cards.body);
        const dirty = shield.text.replace('Here are three lamps worth a look.', 'Here you go. (tool call: show_cards) Look.');
        const restored = shield.restore(run(processor(), dirty));
        expect(restored.text).not.toContain('tool call');
        expect(restored.pending?.body).toBe(restored.text);
        expect(restored.pending?.blocks.segments.map((segment) => segment.text).join('')).toBe(restored.text);
        expect(cardsForReply(restored.pending ?? undefined, restored.text).cards).toBeDefined();
    });

    it('two replies with the same words around different cards do not look like a repeat', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const first = await make();
        const other = (await runShowCards(pieces({ kind: 'shortlist', title: 'Two other books', items: [{ title: 'Moby Dick', link: 'https://books.example/moby' }, { title: 'Emma', link: 'https://books.example/emma' }] }), finderAnswering([{ miss: 'no_link' }, { miss: 'no_link' }]))).cards!;
        const a = shieldCards(first, first.body).text;
        const b = shieldCards(other, other.body).text;
        expect(a).not.toBe(b);
        const checker = processor();
        const shown = checker.processResponse('b1', 7, a, '', 10, undefined);
        expect(shown.repetitionScore ?? 0).toBeLessThan(1);
        expect(checker.processResponse('b1', 7, b, '', 10, undefined).issues).not.toContain('BLOCKED: Exact duplicate');
        // The same cards again are, correctly, a repeat
        expect(checker.processResponse('b1', 7, a, '', 10, undefined).issues).toContain('BLOCKED: Exact duplicate');
    });

    it('does nothing when the words were not the cards body, or the checks wrote the reply again (no marker left)', async () => {
        const cards = await make();
        const other = shieldCards(cards, 'something else');
        expect(other.text).toBe('something else');
        expect(other.restore('x')).toEqual({ text: 'x' });
        const shield = shieldCards(cards, cards.body);
        expect(shield.restore('A new answer in words.')).toEqual({ text: 'A new answer in words.' });
        expect(shieldCards(undefined, 'hi').text).toBe('hi');
    });

    it('puts the cards own words back and sends no card when a marker was doubled', async () => {
        const cards = await make();
        const shield = shieldCards(cards, cards.body);
        const marker = shield.text.match(/\uE000[^\uE001]+\uE001/)![0];
        // Only card marker gone: the words were written again, nothing of the old cards is put back
        expect(shield.restore(shield.text.replace(marker, ''))).toEqual({ text: shield.text.replace(marker, '') });
        const doubled = shield.restore(`${shield.text} ${marker}`);
        expect(doubled.pending).toBeNull();
        expect(doubled.text).not.toMatch(/[\uE000\uE001]/);
        expect(doubled.text).toContain('RULES of Chess');
    });
});
