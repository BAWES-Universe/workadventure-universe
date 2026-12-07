import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponseProcessor } from '../../ai/ResponseProcessor';
import { CARD_WORDS_BUDGET_MS, PICTURE_LOOKUP_BUDGET_MS, STORE_RESERVE_MS, shieldCards, cardsForReply, latencyBucket, storeBudgetMs, storeWithin, OFFERED_CARD_KINDS, readPieces, replyCardsEnabled, reportLine, runShowCards, showCardsDefinition, SHOW_CARDS_TOOL } from '../../ai/ReplyCards';
import { hideSecrets } from '../../server/hideSecretsInChat';
import type { CardPictureFinder, PictureResult } from '../../services/CardPictures';
import { MAX_BODY_BYTES } from '../../../libs/shared-utils/src/ReplyCards';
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
        const finder = finderAnswering([{ thumbnail: thumb }, { miss: 'not_product_page' }]);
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

    it('asks the finder only for the items that have a page, with their titles and links, in order, inside the lookup budget', async () => {
        const finder = finderAnswering([{ miss: 'budget' }, { miss: 'budget' }]);
        await runShowCards(pieces(), finder);
        expect(finder.findAll).toHaveBeenCalledWith(
            [
                { segment: 1, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' },
                { segment: 1, item: 1, title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
            ],
            PICTURE_LOOKUP_BUDGET_MS
        );
    });

    it('lets items without a page take no picture place: ten of them do not keep a later linked item from its picture', async () => {
        const bare = { kind: 'shortlist', title: 'Ten bare', items: Array.from({ length: 10 }, (_, n) => ({ title: `Plain lamp ${n}` })) };
        const linked = { kind: 'shortlist', title: 'One linked', items: [{ title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }] };
        const finder = finderAnswering([{ thumbnail: thumb }]);
        const outcome = await runShowCards({ pieces: [{ text: 'Two lists.' }, { card: bare }, { card: linked }] }, finder);
        expect(outcome.result.success).toBe(true);
        expect(finder.findAll).toHaveBeenCalledWith([{ segment: 3, item: 0, title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' }], PICTURE_LOOKUP_BUDGET_MS);
        expect(outcome.cards?.pictures).toHaveLength(1);
        expect(outcome.report).toMatchObject({ items: 11, pictures: 1, misses: { no_link: 10 } });
    });

    it('gives the model a sentence, not an error, for a card the shared validator refuses (items: null and the like)', async () => {
        for (const card of [{ kind: 'shortlist', items: null }, { kind: 'shortlist', items: [null] }, { kind: 'shortlist', items: [{ title: 5 }] }, { kind: 'shortlist', items: 'x' }]) {
            const finder = finderAnswering([]);
            const outcome = await runShowCards({ pieces: [{ text: 'Here.' }, { card }] }, finder);
            expect(outcome.result.success).toBe(false);
            expect(typeof outcome.result.error).toBe('string');
            expect(outcome.cards).toBeUndefined();
            expect(finder.findAll).not.toHaveBeenCalled();
        }
    });

    it('does not send cards the shared parser refuses: the model is told, and nothing goes out', async () => {
        const finder = finderAnswering([]);
        // A valid shortlist, but its prose is past the body the shared parser reads: the card is refused by the parser, not by the card check
        const long = { pieces: [{ text: 'Here are three lamps. '.repeat(MAX_BODY_BYTES) }, { card: lamps }] };
        const outcome = await runShowCards(long, finder);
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
        const finder = finderAnswering([{ thumbnail: thumb }, { miss: 'title_mismatch' }]);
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
        // What finding the pictures took goes all the way to the sending: it decides how long storing may take
        expect(sent.cards?.lookupMs).toBe(pending.lookupMs);
        expect(pending.lookupMs).toBeGreaterThanOrEqual(0);
    });

    it('drops the cards, and so the key in them, when the secret hider changed the words: a card never carries what the words no longer say', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const withKey = { ...lamps, items: [{ title: 'Lumo Fold Lamp key pl_7Hq2Xk9Wz4Rt', link: 'https://lumo-store.example/fold?token=abc123def456' }] };
        const pending = (await runShowCards(pieces(withKey), finderAnswering([{ miss: 'no_link' }]))).cards!;
        const said = hideSecrets(pending.body);
        expect(said).not.toBe(pending.body);
        const outcome = cardsForReply(pending, said);
        expect(outcome.cards).toBeUndefined();
        expect(outcome.reason).toBe('text_changed');
        // Nothing of the cards goes out: the field is the only place the original words could ride
        expect(JSON.stringify(outcome)).not.toContain('pl_7Hq2Xk9Wz4Rt');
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
    it('is four seconds in all, and finding the pictures leaves the last of it for storing', () => {
        expect(CARD_WORDS_BUDGET_MS).toBe(4_000);
        expect(PICTURE_LOOKUP_BUDGET_MS + STORE_RESERVE_MS).toBe(CARD_WORDS_BUDGET_MS);
    });

    it('gives storing what finding left of the budget, however long the reply did other things in between, and nothing once it is spent', () => {
        expect(storeBudgetMs(0)).toBe(CARD_WORDS_BUDGET_MS);
        expect(storeBudgetMs(2_000)).toBe(CARD_WORDS_BUDGET_MS - 2_000);
        // A finding that used its whole share leaves the reserve for storing
        expect(storeBudgetMs(PICTURE_LOOKUP_BUDGET_MS)).toBe(STORE_RESERVE_MS);
        expect(storeBudgetMs(5_000)).toBe(0);
        expect(storeBudgetMs(-5)).toBe(CARD_WORDS_BUDGET_MS);
    });

    it('stores nothing, and never starts the upload, when no time is left', async () => {
        const store = vi.fn(async () => 'mxc://matrix.test/abc');
        expect(await storeWithin(store, 0)).toBeNull();
        expect(store).not.toHaveBeenCalled();
    });

    it('tells the upload to stop when the time is up, and not when it finished in time', async () => {
        vi.useFakeTimers();
        try {
            let signal: AbortSignal | undefined;
            const slow = storeWithin((given) => ((signal = given), new Promise(() => undefined)), 500);
            await vi.advanceTimersByTimeAsync(499);
            expect(signal?.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(await slow).toBeNull();
            expect(signal?.aborted).toBe(true);
            let quick: AbortSignal | undefined;
            expect(await storeWithin(async (given) => ((quick = given), 'mxc://matrix.test/abc'), 500)).toBe('mxc://matrix.test/abc');
            await vi.advanceTimersByTimeAsync(1_000);
            expect(quick?.aborted).toBe(false);
        } finally {
            vi.useRealTimers();
        }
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
        expect(shown.metrics.repetitionScore).toBeLessThan(1);
        const second = checker.processResponse('b1', 7, b, '', 10, undefined);
        expect(second.issues).not.toContain('BLOCKED: Exact duplicate');
        // below the line at which a reply is asked for again (0.85), though the words around the card are the same
        expect(second.metrics.repetitionScore).toBeLessThan(0.85);
        // The same cards again are, correctly, a repeat
        expect(checker.processResponse('b1', 7, a, '', 10, undefined).issues).toContain('BLOCKED: Exact duplicate');
    });

    it('tells two cards apart by everything in them, the compare offer included, wherever the words around them touch', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const make2 = async (compare: boolean, glued: boolean) => {
            const card = { kind: 'shortlist', title: 'Same books', compare, items: [{ title: 'Emma', link: 'https://books.example/emma' }, { title: 'Dune', link: 'https://books.example/dune' }] };
            const pending = (await runShowCards({ pieces: [{ text: 'Here are the books.' }, { card }] }, finderAnswering([{ miss: 'no_link' }, { miss: 'no_link' }]))).cards!;
            // `glued` writes the words straight against the first marker, as a model's last word and the card can touch
            const shield = shieldCards(pending, pending.body);
            return glued ? shield.text.replace(/\s+(?=\uE000)/, '') : shield.text;
        };
        const withCompare = await make2(true, false);
        const without = await make2(false, false);
        expect(withCompare).not.toBe(without);
        expect(await make2(true, true)).not.toBe(await make2(true, false));
        // two identical cards stand for the same: an exact repeat, as the words would be
        expect(await make2(true, false)).toBe(withCompare);
    });

    it('moves a card pictures with the card when the checks take words away before it', async () => {
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'true');
        const finder = finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]);
        const two = {
            pieces: [
                { text: 'Intro first. (tool call: show_cards) Look.' },
                { card: { kind: 'shortlist', title: 'One', items: [{ title: 'Alpha', link: 'https://a.example/a' }] } },
                { card: { kind: 'shortlist', title: 'Two', items: [{ title: 'Beta', link: 'https://b.example/b' }] } },
            ],
        };
        const cards = (await runShowCards(two, finder)).cards!;
        expect(cards.pictures.map((picture) => picture.segment)).toEqual([1, 3]);
        const shield = shieldCards(cards, cards.body);
        // the check takes the whole opening line away: the first card now opens the reply
        const checked = shield.text.replace(/^[^\uE000]*/, '');
        const restored = shield.restore(checked);
        const segments = restored.pending!.blocks.segments;
        expect(restored.pending!.pictures.map((picture) => segments[picture.segment].card?.kind)).toEqual(['shortlist', 'shortlist']);
        // each picture still belongs to its own card: the first card's picture is on the first card
        const titles = restored.pending!.pictures.map((picture) => (segments[picture.segment].card as { title?: string }).title);
        expect(titles).toEqual(['One', 'Two']);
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
        // the whole run of tokens that stands for the card (one card here)
        const marker = shield.text.match(/\uE000[\s\S]*\uE001/)![0];
        // Only card marker gone: the words were written again, nothing of the old cards is put back
        expect(shield.restore(shield.text.replace(marker, ''))).toEqual({ text: shield.text.replace(marker, '') });
        const doubled = shield.restore(`${shield.text} ${marker}`);
        expect(doubled.pending).toBeNull();
        expect(doubled.text).not.toMatch(/[\uE000\uE001]/);
        expect(doubled.text).toContain('RULES of Chess');
    });
});
