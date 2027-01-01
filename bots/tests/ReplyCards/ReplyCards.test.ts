import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponseProcessor } from '../../ai/ResponseProcessor';
import * as ReplyCardsModule from '../../ai/ReplyCards';
import {
    CARD_PICTURES_BUDGET_MS,
    addPictures,
    pictureReportLine,
    PICTURE_LOOKUP_BUDGET_MS,
    STORE_RESERVE_MS,
    shieldCards,
    cardsForReply,
    latencyBucket,
    storeBudgetMs,
    storeWithin,
    OFFERED_CARD_KINDS,
    readPieces,
    reportLine,
    runShowCards as runShowCardsWith,
    linkKey,
    linksIn,
    SEEN_LINKS_MAX,
    showCardsDefinition,
    SHOW_CARDS_TOOL,
    goalIdsAsked,
    stepsCardOf,
    rememberCardLinks,
} from '../../ai/ReplyCards';
import type { BrickItemView } from '../../server/AdminApiService';
import { hideSecrets } from '../../server/hideSecretsInChat';
import type { CardPictureFinder, PictureResult } from '../../services/CardPictures';
import { MAX_BODY_BYTES } from '../../../libs/shared-utils/src/ReplyCards';
import type { Thumbnail } from '../../services/ImageThumbnail';

afterEach(() => vi.unstubAllEnvs());

// Most tests here are about the cards, not about which addresses were seen: they see every address
const everyAddress = { has: () => true } as unknown as ReadonlySet<string>;
const runShowCards = (args: Record<string, unknown>, seen: ReadonlySet<string> = everyAddress) => runShowCardsWith(args, seen);

const thumb: Thumbnail = {
    data: Buffer.from([0xff, 0xd8, 0xff, 0]),
    mime: 'image/jpeg',
    width: 256,
    height: 192,
};
/** A finder that answers each item as it is asked, in order (the real one hands answers to `findEach` as they are ready). */
const finderAnswering = (answers: PictureResult[]) =>
    ({
        findEach: vi.fn(async (items: unknown[], _budget: number, onResult: (index: number, result: PictureResult) => Promise<void> | void) => {
            for (let index = 0; index < items.length; index++) await onResult(index, answers[index] ?? { miss: 'budget' });
        }),
    } as unknown as CardPictureFinder & { findEach: ReturnType<typeof vi.fn> });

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

describe('the tool', () => {
    it('has no switch: no environment value is read to offer it', () => {
        expect(Object.keys(ReplyCardsModule)).not.toContain('replyCardsEnabled');
    });

    it('offers only the kinds the game can draw, and has no picture field anywhere', () => {
        const definition = showCardsDefinition();
        expect(definition.function.name).toBe(SHOW_CARDS_TOOL);
        expect(OFFERED_CARD_KINDS).toEqual(['shortlist', 'compare', 'steps', 'facts', 'colours']);
        expect(JSON.stringify(definition)).not.toContain('"picture"');
        expect(JSON.stringify(definition)).toContain('"enum":["shortlist","compare","steps","facts","colours"]');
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
        for (const kind of ['feature', 'rows', 'universe', 'made', 'x']) {
            expect(readPieces({ pieces: [{ card: { kind, items: [] } }] }).ok).toBe(false);
        }
    });

    it('refuses any card where the model gave a picture', () => {
        const withPicture = { ...lamps, items: [{ title: 'A', picture: { source: 'page', media: 'x' } }] };
        const read = readPieces({ pieces: [{ card: withPicture }] });
        expect(read.ok).toBe(false);
        expect((read as { error: string }).error).toMatch(/picture/i);
    });

    it('refuses a picture given deeper in the card too', () => {
        const nested = { ...lamps, items: [{ title: 'A', extra: { picture: 'x' } }] };
        expect(readPieces({ pieces: [{ card: nested }] }).ok).toBe(false);
    });

    it('does not mistake the word "picture" in a title for a picture: only a property of that name is one', () => {
        const titled = { ...lamps, title: 'picture', items: [{ ...lamps.items[0], title: 'picture' }, ...lamps.items.slice(1)] };
        const read = readPieces({ pieces: [{ card: titled }] });
        expect(read.ok).toBe(true);
    });
});

describe('which addresses a picture is looked for at (only those the Brick was shown this turn)', () => {
    const three = () => ({
        pieces: [
            { text: 'Here are three lamps worth a look.' },
            {
                card: {
                    kind: 'shortlist',
                    title: '3 lamps',
                    items: [
                        { title: 'Lumo Fold Lamp', source: 'Lumo Store', link: 'https://lumo-store.example/fold' },
                        { title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
                        { title: 'Plain Desk Lamp', link: 'https://shop.example/plain?ref=1' },
                    ],
                },
            },
        ],
    });

    it('looks for none when the Brick was shown none: the links stay links, and the report says why', async () => {
        for (const seen of [undefined, new Set<string>()]) {
            const outcome = await runShowCardsWith(three(), seen);
            expect(outcome.result.success).toBe(true);
            expect(outcome.cards?.wanted).toEqual([]);
            expect(outcome.report.misses).toEqual({ link_not_seen: 3 });
            // the card is the same: its links are still there to open
            expect(outcome.cards?.body).toContain('https://lumo-store.example/fold');
            expect(outcome.cards?.blocks.segments.some((segment) => segment.card)).toBe(true);
        }
    });

    it('looks only at the ones it was shown, the same page by its address and query (host case and fragment do not matter)', async () => {
        const seen = new Set([linkKey('https://LUMO-store.example/fold#specs')!, linkKey('https://shop.example/plain?ref=1')!]);
        const outcome = await runShowCardsWith(three(), seen);
        expect(outcome.cards?.wanted.map((entry) => entry.link)).toEqual(['https://lumo-store.example/fold', 'https://shop.example/plain?ref=1']);
        expect(outcome.report.misses).toEqual({ link_not_seen: 1 });
        // another query is another page
        const other = await runShowCardsWith(three(), new Set([linkKey('https://shop.example/plain?ref=2')!]));
        expect(other.cards?.wanted).toEqual([]);
    });

    it('linkKey: the page by origin, path and query, in lower case host, and nothing for what is not a web address', () => {
        expect(linkKey('https://Shop.Example/a/b?x=1#frag')).toBe('https://shop.example/a/b?x=1');
        expect(linkKey('http://shop.example')).toBe('http://shop.example/');
        expect(linkKey('mxc://server/abc')).toBeUndefined();
        expect(linkKey('javascript:alert(1)')).toBeUndefined();
        expect(linkKey('not an address')).toBeUndefined();
    });

    it('linksIn: finds the addresses in what a tool answered, in text and in JSON, without the punctuation after them', () => {
        const into = new Set<string>();
        linksIn(
            JSON.stringify({ results: [{ url: 'https://a.example/p?q=1', snippet: 'See https://b.example/x, or (https://c.example/y).' }], md: '[d](https://d.example/z)' }),
            into
        );
        expect([...into].sort()).toEqual(['https://a.example/p?q=1', 'https://b.example/x', 'https://c.example/y', 'https://d.example/z']);
    });

    it('linksIn: a long run of full stops inside a text is read in linear time, and the address keeps what it should', () => {
        const into = new Set<string>();
        const started = Date.now();
        // a public text file can hold this: the run has no end that would strip it, so a regex for "trailing punctuation" is tried again from every dot
        linksIn('see https://a.example/' + '.'.repeat(40_000) + 'x', into);
        linksIn('and https://b.example/page' + '.'.repeat(40_000), into);
        expect(Date.now() - started).toBeLessThan(250);
        expect(into.has('https://b.example/page')).toBe(true);
        expect([...into].filter((key) => key.startsWith('https://a.example/'))).toHaveLength(1);
    });

    it('linksIn and linkKey: no shape of a long text or address makes them slow (every regex of the seen-link code was swept)', () => {
        const shapes = [
            'https://a.example/' + '.'.repeat(49_000) + 'x',
            'https://a.example/' + '.,;:!?'.repeat(8_000) + 'x',
            'https://'.repeat(6_000),
            'https://a '.repeat(5_000),
            'https://a.example/' + '/'.repeat(49_000),
            'https://a.example/?' + 'a=b&'.repeat(12_000),
            'https://a.example/' + '%41'.repeat(16_000),
            ('https://a.example/' + '.'.repeat(100) + ' ').repeat(400),
        ];
        const started = Date.now();
        for (const text of shapes) {
            linksIn(text, new Set());
            linkKey(text.slice(0, 49_000));
        }
        expect(Date.now() - started).toBeLessThan(500);
    });

    it('linksIn: keeps no more than the most it may, and reads a huge answer quickly', () => {
        const into = new Set<string>();
        const started = Date.now();
        linksIn(Array.from({ length: SEEN_LINKS_MAX * 3 }, (_, index) => `https://s${index}.example/p`).join(' '), into);
        linksIn('https://' + 'a'.repeat(2_000_000), into);
        expect(into.size).toBe(SEEN_LINKS_MAX);
        expect(Date.now() - started).toBeLessThan(500);
    });
});

describe('runShowCards', () => {
    it('builds one reply: the words are the body, the cards ride beside it, and the tool ends the turn with the body as the line', async () => {
        const outcome = await runShowCards(pieces());
        expect(outcome.result.success).toBe(true);
        expect(outcome.result.sharedLine).toBe(outcome.cards?.body);
        expect(outcome.cards?.body).toContain('Here are three lamps worth a look.');
        expect(outcome.cards?.body).toContain('Lumo Fold Lamp');
        // The body is exactly the segments joined, so the game can verify it
        expect(outcome.cards?.blocks.segments.map((segment) => segment.text).join('')).toBe(outcome.cards?.body);
        expect(outcome.report).toMatchObject({ cards: 1, items: 3, pictures: 0 });
    });

    it('never waits for a picture: it looks nothing up, it only names the items to look up once the words are sent', async () => {
        const outcome = await runShowCards(pieces());
        expect(outcome.cards?.wanted.map(({ seen, ...rest }) => rest)).toEqual([
            {
                segment: 1,
                item: 0,
                title: 'Lumo Fold Lamp',
                link: 'https://lumo-store.example/fold',
            },
            {
                segment: 1,
                item: 1,
                title: 'Mush Mini',
                link: 'https://atelier-home.example/mush',
            },
        ]);
        // each carries the addresses the Brick was shown, so a redirect of its page can be kept to them
        expect(outcome.cards?.wanted.every((entry) => entry.seen !== undefined)).toBe(true);
        expect(outcome.cards?.withoutLink).toBe(1);
        // The cards as sent carry no picture at all: a letter tile for every item
        const card = outcome.cards?.blocks.segments[1].card;
        expect(JSON.stringify(card)).not.toContain('"picture"');
    });

    it('lets items without a page take no picture place: bare items do not keep a later linked item from its picture', async () => {
        const bare = {
            kind: 'shortlist',
            title: 'Eight bare',
            items: Array.from({ length: 8 }, (_, n) => ({
                title: `Plain lamp ${n}`,
            })),
        };
        const linked = {
            kind: 'shortlist',
            title: 'Two linked',
            items: [
                { title: 'Lumo Fold Lamp', link: 'https://lumo-store.example/fold' },
                { title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
            ],
        };
        const outcome = await runShowCards({
            pieces: [{ text: 'Two lists.' }, { card: bare }, { card: linked }],
        });
        expect(outcome.result.success).toBe(true);
        expect(outcome.cards?.wanted.map((entry) => entry.segment)).toEqual([3, 3]);
        expect(outcome.report).toMatchObject({ items: 10 });
        expect(outcome.cards?.withoutLink).toBe(8);
    });

    it('counts every item of the reply, also the ones whose picture is not looked for (two cards of five linked items: ten, not eight)', async () => {
        const five = (name: string) => ({
            kind: 'shortlist',
            title: name,
            items: Array.from({ length: 5 }, (_, n) => ({ title: `${name} lamp ${n}`, link: `https://lumo-store.example/${name}-${n}` })),
        });
        const outcome = await runShowCards({ pieces: [{ text: 'Two lists.' }, { card: five('first') }, { card: five('second') }] });
        expect(outcome.result.success).toBe(true);
        expect(outcome.cards?.wanted).toHaveLength(8);
        expect(outcome.report).toMatchObject({ cards: 2, items: 10 });
    });

    it('asks for at most eight pictures in one reply', async () => {
        const many = (name: string) => ({
            kind: 'shortlist',
            title: name,
            items: Array.from({ length: 8 }, (_, n) => ({
                title: `${name} ${n}`,
                link: `https://shop${n}.example/${name}`,
            })),
        });
        const outcome = await runShowCards({
            pieces: [{ text: 'Sixteen.' }, { card: many('a') }, { card: many('b') }],
        });
        expect(outcome.cards?.wanted).toHaveLength(8);
        expect(outcome.cards?.wanted.every((entry) => entry.segment === 1)).toBe(true);
    });

    it('is a list of two to eight: one item is not a list to choose from, and nine are too many', async () => {
        const one = await runShowCards({
            pieces: [
                { text: 'One.' },
                {
                    card: {
                        kind: 'shortlist',
                        items: [{ title: 'Lamp', link: 'https://a.example/x' }],
                    },
                },
            ],
        });
        expect(one.result.success).toBe(false);
        const nine = await runShowCards({
            pieces: [
                { text: 'Nine.' },
                {
                    card: {
                        kind: 'shortlist',
                        items: Array.from({ length: 9 }, (_, n) => ({
                            title: `Lamp ${n}`,
                        })),
                    },
                },
            ],
        });
        expect(nine.result.success).toBe(false);
    });

    it('gives the model a sentence, not an error, for a card the shared validator refuses (items: null and the like)', async () => {
        for (const card of [
            { kind: 'shortlist', items: null },
            { kind: 'shortlist', items: [null] },
            { kind: 'shortlist', items: [{ title: 5 }] },
            { kind: 'shortlist', items: 'x' },
        ]) {
            const outcome = await runShowCards({
                pieces: [{ text: 'Here.' }, { card }],
            });
            expect(outcome.result.success).toBe(false);
            expect(typeof outcome.result.error).toBe('string');
            expect(outcome.cards).toBeUndefined();
        }
    });

    it('does not send cards the shared parser refuses: the model is told, and nothing goes out', async () => {
        // A valid shortlist, but its prose is past the body the shared parser reads: the card is refused by the parser, not by the card check
        const long = {
            pieces: [{ text: 'Here are three lamps. '.repeat(MAX_BODY_BYTES) }, { card: lamps }],
        };
        const outcome = await runShowCards(long);
        expect(outcome.result.success).toBe(false);
        expect(outcome.result.sharedLine).toBeUndefined();
        expect(outcome.cards).toBeUndefined();
        expect(Object.keys(outcome.report.misses).length).toBeGreaterThan(0);
    });

    it('builds nothing for a reply it refuses at the pieces', async () => {
        const outcome = await runShowCards({ pieces: [] });
        expect(outcome.result.success).toBe(false);
        expect(outcome.cards).toBeUndefined();
    });

    it('never puts a word, an address or a picture in the report line', async () => {
        const outcome = await runShowCards(pieces());
        const line = reportLine(outcome.report);
        expect(line).toMatch(/^\[ReplyCards\] cards=1 items=3 pictures=0 latency=<\d/);
        for (const secret of ['Lumo', 'lamp', 'example', 'https', 'KWD']) expect(line.toLowerCase()).not.toContain(secret.toLowerCase());
    });

    it('names a card that was not built as dropped, not as a refused picture', async () => {
        const outcome = await runShowCards(
            pieces({
                ...lamps,
                items: [{ title: 'Lamp', link: 'http://insecure.example/x' }],
            })
        );
        expect(reportLine(outcome.report)).toMatch(/^\[ReplyCards\] cards=0 items=0 pictures=0 card_dropped:\w+=1 latency=/);
    });

    it('buckets a latency', () => {
        expect([100, 700, 1500, 3000, 9000].map(latencyBucket)).toEqual(['<0.5s', '<1s', '<2s', '<4s', '>=4s']);
    });
});

describe('cardsForReply', () => {
    const make = async () => (await runShowCards(pieces())).cards!;

    it('sends nothing for a turn that made no cards', () => {
        expect(cardsForReply(undefined, 'hello')).toEqual({});
    });

    it('sends the cards with the very words that were built', async () => {
        const pending = await make();
        const sent = cardsForReply(pending, pending.body);
        expect(sent.cards?.blocks).toEqual(pending.blocks);
        // The items to look pictures up for go along: they are looked up only after the words are sent
        expect(sent.cards?.wanted).toEqual(pending.wanted);
        expect(sent.cards?.wanted).toHaveLength(2);
    });

    it('drops the cards, and so the key in them, when the secret hider changed the words: a card never carries what the words no longer say', async () => {
        const withKey = {
            ...lamps,
            items: [
                {
                    title: 'Lumo Fold Lamp key pl_7Hq2Xk9Wz4Rt',
                    link: 'https://lumo-store.example/fold?token=abc123def456',
                },
                { title: 'Mush Mini' },
            ],
        };
        const pending = (await runShowCards(pieces(withKey))).cards!;
        const said = hideSecrets(pending.body);
        expect(said).not.toBe(pending.body);
        const outcome = cardsForReply(pending, said);
        expect(outcome.cards).toBeUndefined();
        expect(outcome.reason).toBe('text_changed');
        // Nothing of the cards goes out: the field is the only place the original words could ride
        expect(JSON.stringify(outcome)).not.toContain('pl_7Hq2Xk9Wz4Rt');
    });

    it('keeps the cards when words were added after them, as a last segment', async () => {
        const pending = await make();
        const sent = cardsForReply(pending, `${pending.body}\n\nOne job is still running.`);
        const segments = sent.cards?.blocks.segments ?? [];
        expect(segments[segments.length - 1]).toEqual({ text: '\n\nOne job is still running.' });
        expect(segments.length).toBe(pending.blocks.segments.length + 1);
    });

    it('goes as words alone when the words changed anywhere but the end', async () => {
        const pending = await make();
        expect(cardsForReply(pending, `Sorry. ${pending.body}`)).toEqual({ reason: 'text_changed' });
        expect(cardsForReply(pending, pending.body.slice(0, -3))).toEqual({ reason: 'text_changed' });
        expect(cardsForReply(pending, 'something else')).toEqual({ reason: 'text_changed' });
    });

    it('goes as cards whatever the environment says: nothing in it can turn them off', async () => {
        const pending = await make();
        vi.stubEnv('BOT_REPLY_CARDS_ENABLED', 'false');
        expect(cardsForReply(pending, pending.body).cards).toBeDefined();
        expect(cardsForReply(pending, pending.body).reason).toBeUndefined();
    });
});

describe('the pictures have one background budget, and the words never wait for it', () => {
    it('is four seconds in all (provisional until the release test measures it), and finding the pictures leaves the last of it for storing', () => {
        expect(CARD_PICTURES_BUDGET_MS).toBe(4_000);
        expect(PICTURE_LOOKUP_BUDGET_MS + STORE_RESERVE_MS).toBe(CARD_PICTURES_BUDGET_MS);
    });

    it('gives storing what finding left of the budget, however long the reply did other things in between, and nothing once it is spent', () => {
        expect(storeBudgetMs(0)).toBe(CARD_PICTURES_BUDGET_MS);
        expect(storeBudgetMs(2_000)).toBe(CARD_PICTURES_BUDGET_MS - 2_000);
        // A finding that used its whole share leaves the reserve for storing
        expect(storeBudgetMs(PICTURE_LOOKUP_BUDGET_MS)).toBe(STORE_RESERVE_MS);
        expect(storeBudgetMs(5_000)).toBe(0);
        expect(storeBudgetMs(-5)).toBe(CARD_PICTURES_BUDGET_MS);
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
    const make = async () => (await runShowCards(pieces(rulesCard))).cards!;

    it('the plain check cuts a multi-line reply to its first line when a title says RULES (so the cards would be lost)', async () => {
        const cards = await make();
        expect(run(processor(), cards.body)).not.toBe(cards.body);
    });

    it('with the cards standing aside, the check changes nothing of the cards and the cards go with the reply', async () => {
        const cards = await make();
        const shield = shieldCards(cards, cards.body);
        expect(shield.text).not.toContain('RULES');
        const restored = shield.restore(run(processor(), shield.text));
        expect(restored.text).toBe(cards.body);
        expect(restored.pending?.body).toBe(cards.body);
        expect(cardsForReply(restored.pending ?? undefined, restored.text).cards?.blocks.segments.some((segment) => segment.card)).toBe(true);
    });

    it('still cleans the words around a card, and the cards go with the cleaned words', async () => {
        const cards = await make();
        const shield = shieldCards(cards, cards.body);
        const dirty = shield.text.replace('Here are three lamps worth a look.', 'Here you go. (tool call: universe_show_cards) Look.');
        const restored = shield.restore(run(processor(), dirty));
        expect(restored.text).not.toContain('tool call');
        expect(restored.pending?.body).toBe(restored.text);
        expect(restored.pending?.blocks.segments.map((segment) => segment.text).join('')).toBe(restored.text);
        expect(cardsForReply(restored.pending ?? undefined, restored.text).cards).toBeDefined();
    });

    it('two replies with the same words around different cards do not look like a repeat', async () => {
        const first = await make();
        const other = (
            await runShowCards(
                pieces({
                    kind: 'shortlist',
                    title: 'Two other books',
                    items: [
                        { title: 'Moby Dick', link: 'https://books.example/moby' },
                        { title: 'Emma', link: 'https://books.example/emma' },
                    ],
                })
            )
        ).cards!;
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
        const make2 = async (compare: boolean, glued: boolean) => {
            const card = {
                kind: 'shortlist',
                title: 'Same books',
                compare,
                items: [
                    { title: 'Emma', link: 'https://books.example/emma' },
                    { title: 'Dune', link: 'https://books.example/dune' },
                ],
            };
            const pending = (
                await runShowCards({
                    pieces: [{ text: 'Here are the books.' }, { card }],
                })
            ).cards!;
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

    it('moves the items to look pictures up for with their card when the checks take words away before it', async () => {
        const two = {
            pieces: [
                { text: 'Intro first. (tool call: universe_show_cards) Look.' },
                {
                    card: {
                        kind: 'shortlist',
                        title: 'One',
                        items: [
                            { title: 'Alpha', link: 'https://a.example/a' },
                            { title: 'Alpha 2', link: 'https://a.example/b' },
                        ],
                    },
                },
                {
                    card: {
                        kind: 'shortlist',
                        title: 'Two',
                        items: [
                            { title: 'Beta', link: 'https://b.example/b' },
                            { title: 'Beta 2', link: 'https://b.example/c' },
                        ],
                    },
                },
            ],
        };
        const cards = (await runShowCards(two)).cards!;
        expect(cards.wanted.map((entry) => entry.segment)).toEqual([1, 1, 3, 3]);
        const shield = shieldCards(cards, cards.body);
        // the check takes the whole opening line away: the first card now opens the reply
        const checked = shield.text.replace(/^[^\uE000]*/, '');
        const restored = shield.restore(checked);
        const segments = restored.pending!.blocks.segments;
        expect(restored.pending!.wanted.map((entry) => segments[entry.segment].card?.kind)).toEqual(['shortlist', 'shortlist', 'shortlist', 'shortlist']);
        // each lookup still belongs to its own card: the first card's items are on the first card
        const titles = restored.pending!.wanted.map((entry) => (segments[entry.segment].card as { title?: string }).title);
        expect(titles).toEqual(['One', 'One', 'Two', 'Two']);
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

describe('the pictures event (addPictures)', () => {
    const sentReply = async () => {
        const cards = (await runShowCards(pieces())).cards!;
        return { cards, sent: { body: cards.body, blocks: cards.blocks } };
    };
    const picturesOf = (blocks: { segments: { card?: unknown }[] }) =>
        (
            blocks.segments.find((segment) => segment.card)?.card as {
                items: { picture?: { source: string; media: string } }[];
            }
        ).items.map((item) => item.picture?.media);

    it('looks for no picture where the decoder cannot run safely: no site is asked, nothing is stored, the tiles stay', async () => {
        const { decoderSetup } = await import('../../services/ImageThumbnail');
        const { decoderPolicy } = await import('../../services/decoderPolicy');
        const { cards, sent } = await sentReply();
        decoderPolicy.sameAccountAllowed = false;
        const cannotDrop = vi.spyOn(decoderSetup, 'canDrop').mockResolvedValue(false);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const finder = finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]);
        const store = vi.fn(async () => 'mxc://matrix.test/one');
        try {
            const outcome = await addPictures(sent, cards.wanted, { finder, store });
            expect(outcome.pictures).toBeUndefined();
            expect(outcome.report.misses).toEqual({ decoder_unavailable: cards.wanted.length });
            expect(finder.findEach).not.toHaveBeenCalled();
            expect(store).not.toHaveBeenCalled();
        } finally {
            decoderPolicy.sameAccountAllowed = true;
            cannotDrop.mockRestore();
            log.mockRestore();
        }
    });

    it('does not wait past its budget for the try of the account change: no site is asked, the miss is the budget', async () => {
        const { decoderSetup, canDropRights, resetDropProbe } = await import('../../services/ImageThumbnail');
        if (!canDropRights()) return;
        const { decoderPolicy } = await import('../../services/decoderPolicy');
        const { cards, sent } = await sentReply();
        decoderPolicy.sameAccountAllowed = false;
        resetDropProbe();
        // A try that never answers (its own child is not killed here: the test ends it)
        let end: (works: boolean) => void = () => undefined;
        const hangs = vi.spyOn(decoderSetup, 'tryDrop').mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    end = resolve;
                })
        );
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const finder = finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]);
        const store = vi.fn(async () => 'mxc://matrix.test/one');
        try {
            const outcome = await addPictures(sent, cards.wanted, { finder, store, budgetMs: 60 });
            expect(outcome.pictures).toBeUndefined();
            expect(outcome.report.misses).toEqual({ budget: cards.wanted.length });
            expect(finder.findEach).not.toHaveBeenCalled();
            expect(store).not.toHaveBeenCalled();
        } finally {
            decoderPolicy.sameAccountAllowed = true;
            end(true);
            hangs.mockRestore();
            log.mockRestore();
            resetDropProbe();
        }
    });

    it('adds the pictures that were found and stored to the items that had none, and changes nothing else', async () => {
        const { cards, sent } = await sentReply();
        const stored: string[] = [];
        const outcome = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { miss: 'not_product_page' }]),
            store: async (picture) => {
                stored.push(`${picture.segment}.${picture.item}`);
                return 'mxc://matrix.test/one';
            },
        });
        expect(stored).toEqual(['1.0']);
        // One entry for the item that got a picture, and nothing else: no word of the reply is in what is sent
        expect(outcome.pictures).toEqual([{ segment: 1, item: 0, picture: { source: 'page', media: 'mxc://matrix.test/one' } }]);
        expect(JSON.stringify(outcome.pictures)).not.toContain(sent.body.slice(0, 12));
        expect(outcome.report).toMatchObject({
            wanted: 2,
            found: 1,
            stored: 1,
            misses: { not_product_page: 1 },
        });
        // The sent field was not touched
        expect(picturesOf(sent.blocks)).toEqual([undefined, undefined, undefined]);
    });

    it('sends nothing when a stored reference would not pass the rule the game applies (checked before sending, not left to the game)', async () => {
        const { cards, sent } = await sentReply();
        for (const bad of ['http://evil.example/p.png', 'data:image/png;base64,AAAA', 'mxc://matrix.test/../x']) {
            const outcome = await addPictures(sent, cards.wanted, {
                finder: finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]),
                store: async () => bad,
            });
            expect(outcome.pictures).toBeUndefined();
            expect(outcome.report.misses).toMatchObject({ reference: 1 });
        }
    });

    it('sends nothing when no picture was found or none could be stored: the tiles stay', async () => {
        const { cards, sent } = await sentReply();
        const none = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ miss: 'no_image' }, { miss: 'no_image' }]),
            store: async () => 'mxc://matrix.test/x',
        });
        expect(none.pictures).toBeUndefined();
        const failing = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]),
            store: async () => null,
        });
        expect(failing.pictures).toBeUndefined();
        expect(failing.report).toMatchObject({
            found: 2,
            stored: 0,
            misses: { not_stored: 2 },
        });
        const throwing = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }]),
            store: async () => Promise.reject(new Error('down')),
        });
        expect(throwing.pictures).toBeUndefined();
    });

    it('never replaces a picture an item already has', async () => {
        const { cards, sent } = await sentReply();
        const dressed = JSON.parse(JSON.stringify(sent.blocks)) as typeof sent.blocks;
        (dressed.segments[1].card as { items: { picture?: unknown }[] }).items[0].picture = { source: 'page', media: 'mxc://matrix.test/old' };
        const outcome = await addPictures({ body: sent.body, blocks: dressed }, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]),
            store: async (picture) => `mxc://matrix.test/new-${picture.item}`,
        });
        // Only the item that had none gets an entry: the picture that was there is never replaced
        expect(outcome.pictures).toEqual([{ segment: 1, item: 1, picture: { source: 'page', media: 'mxc://matrix.test/new-1' } }]);
    });

    it('is over at the budget when a picture never comes: nothing is left running and the tiles stay', async () => {
        const { cards, sent } = await sentReply();
        let askedToStop = false;
        const never = {
            findEach: vi.fn(async (_items: unknown[], _budget: number, _onResult: unknown, signal?: AbortSignal) => {
                await new Promise<void>((resolve) => signal?.addEventListener('abort', () => ((askedToStop = true), resolve())));
            }),
        } as unknown as CardPictureFinder;
        const started = Date.now();
        const outcome = await addPictures(sent, cards.wanted, {
            finder: never,
            store: async () => 'mxc://matrix.test/x',
            budgetMs: 150,
        });
        expect(Date.now() - started).toBeLessThan(1_000);
        expect(outcome.pictures).toBeUndefined();
        expect(askedToStop).toBe(true);
    });

    it('tells a store that never answers to stop at the budget, and sends nothing for it', async () => {
        const { cards, sent } = await sentReply();
        let storeSignal: AbortSignal | undefined;
        const outcome = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { miss: 'no_image' }]),
            store: (_picture, signal) => ((storeSignal = signal), new Promise(() => undefined)),
            budgetMs: 1_200,
        });
        expect(outcome.pictures).toBeUndefined();
        expect(storeSignal?.aborted).toBe(true);
    });

    it('does nothing for a reply with nothing to look up', async () => {
        const { sent } = await sentReply();
        const finder = finderAnswering([]);
        const outcome = await addPictures(sent, [], {
            finder,
            store: async () => 'mxc://matrix.test/x',
        });
        expect(outcome.pictures).toBeUndefined();
        expect(finder.findEach).not.toHaveBeenCalled();
    });

    it('never puts a word, an address or a picture in its report line', async () => {
        const { cards, sent } = await sentReply();
        const outcome = await addPictures(sent, cards.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { miss: 'title_mismatch' }]),
            store: async () => 'mxc://matrix.test/one',
        });
        const line = pictureReportLine(outcome.report);
        expect(line).toMatch(/^\[ReplyCards\] pictures wanted=2 found=1 stored=1 picture_refused:title_mismatch=1 latency=<\d/);
        for (const secret of ['Lumo', 'lamp', 'example', 'https', 'mxc']) expect(line.toLowerCase()).not.toContain(secret.toLowerCase());
    });
});

describe('the other cards (compare, steps, facts, colours)', () => {
    const compare = {
        kind: 'compare',
        title: 'Compare 2 lamps',
        columns: [
            { title: 'Lumo Fold', source: 'Lumo Store', link: 'https://lumo-store.example/fold' },
            { title: 'Mush Mini', link: 'https://atelier-home.example/mush' },
        ],
        rows: [{ label: 'Size', values: ['Folds flat', 'Small'] }],
        best: { column: 0, reason: 'It folds flat' },
    };
    const goal = (steps: { text: string; state: 'todo' | 'doing' | 'done' }[], over: Record<string, unknown> = {}) =>
        ({ id: 'g1', kind: 'goal', words: 'Renew my passport', cadence: { type: 'none' }, timeZone: 'Asia/Kuwait', nextDueAt: null, state: 'on', setBy: 'you', lastRunAt: null, steps, ...over } as BrickItemView);
    const passport = [
        { text: 'Book the appointment', state: 'done' as const },
        { text: 'Get 2 photos', state: 'todo' as const },
        { text: 'Go to the office', state: 'todo' as const },
    ];
    const stepsOf = (items: BrickItemView[]) => (id: string) => stepsCardOf(items, id);

    it('looks up a picture for each compare column whose link was shown', async () => {
        const out = await runShowCards({ pieces: [{ card: compare }] }, new Set([linkKey('https://lumo-store.example/fold')!]));
        expect(out.result.success).toBe(true);
        expect(out.cards?.wanted.map((entry) => [entry.item, entry.title])).toEqual([[0, 'Lumo Fold']]);
        expect(out.report).toMatchObject({ cards: 1, items: 2, misses: { link_not_seen: 1 } });
    });

    it('gives the found pictures to the columns, by the rule the game applies', async () => {
        const out = await runShowCards({ pieces: [{ card: compare }] });
        const added = await addPictures(out.cards!, out.cards!.wanted, {
            finder: finderAnswering([{ thumbnail: thumb }, { thumbnail: thumb }]),
            store: async (picture) => `mxc://matrix.test/${picture.item}`,
        });
        expect(added.pictures?.map((entry) => entry.picture.media).sort()).toEqual(['mxc://matrix.test/0', 'mxc://matrix.test/1']);
    });

    it('reads a steps card from the goal itself: the first step still to do is the next one', async () => {
        const out = await runShowCardsWith({ pieces: [{ card: { kind: 'steps', goal: 'g1' } }] }, undefined, stepsOf([goal(passport)]));
        expect(out.cards?.body).toBe('Renew my passport\n\n- ✓ Book the appointment\n- → Get 2 photos\n- ○ Go to the office');
    });

    it('takes a step being worked on as the next one', () => {
        const card = stepsCardOf([goal([{ text: 'One', state: 'todo' }, { text: 'Two', state: 'doing' }])], 'g1');
        expect('steps' in card && card.steps.map((step) => step.state)).toEqual(['todo', 'next']);
    });

    it.each([
        ['the model writes its own steps', { kind: 'steps', steps: [{ label: 'Made up', state: 'done' }] }, [goal(passport)]],
        ['the model adds a title', { kind: 'steps', goal: 'g1', title: 'Mine' }, [goal(passport)]],
        ['the goal is not theirs or not there', { kind: 'steps', goal: 'other' }, [goal(passport)]],
        ['the goal is deleted', { kind: 'steps', goal: 'g1' }, [goal(passport, { state: 'deleted' })]],
        ['it is not a goal', { kind: 'steps', goal: 'g1' }, [goal(passport, { kind: 'reminder' })]],
        ['the goal has no steps', { kind: 'steps', goal: 'g1' }, [goal([])]],
        ['the goal has more steps than a card holds', { kind: 'steps', goal: 'g1' }, [goal(Array.from({ length: 9 }, () => passport[0]))]],
    ])('makes no steps card when %s', async (_name, card, items) => {
        const out = await runShowCardsWith({ pieces: [{ card }] }, undefined, stepsOf(items as BrickItemView[]));
        expect(out.cards).toBeUndefined();
        expect(out.result.success).toBe(false);
    });

    it('makes no steps card when the goals could not be read', async () => {
        const out = await runShowCards({ pieces: [{ card: { kind: 'steps', goal: 'g1' } }] });
        expect(out.cards).toBeUndefined();
    });

    it('asks for goals only when a steps card names one', () => {
        expect(goalIdsAsked({ pieces: [{ text: 'x' }, { card: compare }] })).toEqual([]);
        expect(goalIdsAsked({ pieces: [{ card: { kind: 'steps', goal: 'g1' } }, null] })).toEqual(['g1']);
    });

    it('builds facts and colours cards from checked fields', async () => {
        const out = await runShowCards({
            pieces: [
                { card: { kind: 'facts', title: 'Flight booked', facts: [{ label: 'Seat', value: '23A' }] } },
                { card: { kind: 'colours', colours: [{ name: 'Violet', hex: '#8629fc' }] } },
            ],
        });
        expect(out.cards?.body).toBe('Flight booked\n\n- Seat: 23A\n\n- Violet · #8629fc');
    });

    it('keeps the links a card looked up, newest last, up to the cap', () => {
        const links = new Set<string>(['a']);
        rememberCardLinks(links, ['b', undefined, 'a']);
        expect([...links]).toEqual(['b', 'a']);
        rememberCardLinks(links, Array.from({ length: SEEN_LINKS_MAX }, (_, index) => `n${index}`));
        expect(links.size).toBe(SEEN_LINKS_MAX);
        expect(links.has('b')).toBe(false);
    });
});
