/**
 * Picture cards in a Brick's direct-message reply (game "reply cards", step 2): the `show_cards` tool.
 *
 * The model writes its reply as ordered pieces: its own words and cards (a shortlist, say). The server checks every card
 * with the one shared parser, writes the body and the `universe.blocks` field from the same pieces (so they cannot
 * disagree), finds each item's picture itself (the model never gives a picture), and the reply goes out as ONE event. The
 * tool ends the turn like a question card does: its words are the whole reply, so there is no second model call, and the
 * words wait for the pictures no longer than `CARD_WORDS_BUDGET_MS` (four seconds, finding and storing together).
 *
 * Off until BOT_REPLY_CARDS_ENABLED=true: a Brick then answers in words, as it always did. The game draws the cards only
 * when its own switch is on too; a game with it off (or an older game) shows the body, which says everything.
 */
import {
    MAX_CARDS_PER_REPLY,
    parseReplyBlocks,
    MAX_PICTURES_PER_REPLY,
    buildReplyBlocks,
    validateCard,
    CardRejected,
    type ReplyBlocks,
    type ReplyCard,
    type ReplyPiece,
} from '../../libs/shared-utils/src/ReplyCards';
import { CardPictureFinder, type PictureMiss } from '../services/CardPictures';
import type { Thumbnail } from '../services/ImageThumbnail';

export const SHOW_CARDS_TOOL = 'show_cards';

export function replyCardsEnabled(env: Record<string, string | undefined> = process.env): boolean {
    return env.BOT_REPLY_CARDS_ENABLED === 'true';
}

export function isShowCardsTool(name: string): boolean {
    return name === SHOW_CARDS_TOOL;
}

/** The kinds the game can draw today. A kind is offered here only once the game draws it. */
export const OFFERED_CARD_KINDS: readonly string[] = ['shortlist'];

/** A picture found for an item of a card, waiting to be stored in the chat. `segment` and `item` say where it goes. */
export interface CardPicture {
    segment: number;
    item: number;
    thumbnail: Thumbnail;
}

/**
 * The longest the words wait for the pictures, all of it: finding them on their pages AND storing them in the chat. The words go
 * when this is spent, picture or not: four seconds of waiting for pictures, never more. Finding the pictures gets all of it but
 * the last `STORE_RESERVE_MS`, which is kept for storing what was found. What the reply does in between (its answer checks, the link to
 * its room) is not waiting for pictures and is not counted: storing gets what finding left of the four seconds, counted from the send.
 */
export const CARD_WORDS_BUDGET_MS = 4_000;
export const STORE_RESERVE_MS = 1_000;
export const PICTURE_LOOKUP_BUDGET_MS = CARD_WORDS_BUDGET_MS - STORE_RESERVE_MS;

/** How long storing the pictures may take: what finding them (`lookupMs`) left of the one budget. Nothing left means nothing is stored. */
export function storeBudgetMs(lookupMs: number): number {
    return Math.max(0, CARD_WORDS_BUDGET_MS - Math.max(0, lookupMs));
}

/**
 * Runs the store and gives its answer, or null when it takes longer than `ms`, fails, or answers with no reference. When time runs out the
 * store is told to stop (its signal is aborted), so a request that is no longer wanted does not go on in the chat's media store. No timer is left behind.
 */
export async function storeWithin(store: (signal: AbortSignal) => Promise<unknown>, ms: number): Promise<string | null> {
    if (ms <= 0) return null;
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
        const answer = await Promise.race([
            store(stop.signal),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => {
                    stop.abort();
                    resolve(null);
                }, ms);
            }),
        ]);
        return typeof answer === 'string' && answer ? answer : null;
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** What a turn that used `show_cards` keeps until its reply is sent. Runtime only: never saved. */
export interface PendingCards {
    /** How long finding the pictures took (ms): what it left of the budget is the time for storing them. */
    lookupMs: number;
    body: string;
    blocks: ReplyBlocks;
    pictures: CardPicture[];
}

export function showCardsDefinition(): { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } } {
    const item = {
        type: 'object',
        properties: {
            title: { type: 'string', description: 'The name of the thing, one line, 150 characters at most.' },
            source: { type: 'string', description: 'The shop or site that sells or shows it, 72 characters at most.' },
            price: { type: 'string', description: 'With its currency, as written on the page ("KWD 14.500"). Leave out when the page has none.' },
            rating: { type: 'number', description: 'From 0 to 5, only when the page really shows one.' },
            caption: { type: 'string', description: 'One short line about it, 72 characters at most.' },
            link: { type: 'string', description: 'The page of this exact thing, starting with https://. Leave out when you have none.' },
        },
        required: ['title'],
        additionalProperties: false,
    };
    return {
        type: 'function',
        function: {
            name: SHOW_CARDS_TOOL,
            description:
                'Answer with your words and a card in this chat. Use it only for a short list to choose from: two to ten real things, each with its own page. ' +
                'Give the pieces in the order they are read: your own words as {"text": ...} and the card as {"card": ...}. ' +
                'The card repeats nothing you need to say: your words must be complete without it. ' +
                'Never use it for small talk or for one plain answer. Call it alone, as your last step: it is your whole reply, so write nothing after it.',
            parameters: {
                type: 'object',
                properties: {
                    pieces: {
                        type: 'array',
                        minItems: 1,
                        maxItems: MAX_CARDS_PER_REPLY * 2 + 1,
                        description: 'Your reply in order: words, a card, words.',
                        items: {
                            type: 'object',
                            properties: {
                                text: { type: 'string', description: 'Your words, in the person\'s language.' },
                                card: {
                                    type: 'object',
                                    properties: {
                                        kind: { type: 'string', enum: [...OFFERED_CARD_KINDS] },
                                        title: { type: 'string', description: 'One line above the list, e.g. "3 desk lamps".' },
                                        items: { type: 'array', minItems: 1, maxItems: 10, items: item },
                                        compare: { type: 'boolean', description: 'True to offer "Ask Brick to compare" under the list.' },
                                    },
                                    required: ['kind', 'items'],
                                    additionalProperties: false,
                                },
                            },
                            additionalProperties: false,
                        },
                    },
                },
                required: ['pieces'],
            },
        },
    };
}

type Failure = { ok: false; error: string; /** A reason code for the one log line (never a word). */ reason?: string };

/** The pieces the model gave, or why they are not usable (said to the model, so it answers in words instead). */
export function readPieces(args: Record<string, unknown>): { ok: true; pieces: ReplyPiece[] } | Failure {
    const raw = args.pieces;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CARDS_PER_REPLY * 2 + 1) {
        return { ok: false, error: 'Give your reply as a list of pieces: words and cards, in order.' };
    }
    const pieces: ReplyPiece[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, error: 'Each piece is either {"text": ...} or {"card": ...}.' };
        const keys = Object.keys(entry);
        if (keys.length !== 1) return { ok: false, error: 'Each piece is either {"text": ...} or {"card": ...}, not both.' };
        const piece = entry as Record<string, unknown>;
        if (keys[0] === 'text' && typeof piece.text === 'string') pieces.push({ text: piece.text });
        else if (keys[0] === 'card' && piece.card && typeof piece.card === 'object' && !Array.isArray(piece.card)) {
            const card = piece.card as Record<string, unknown>;
            if (typeof card.kind !== 'string' || !OFFERED_CARD_KINDS.includes(card.kind)) {
                return { ok: false, error: `A card is one of: ${OFFERED_CARD_KINDS.join(', ')}.` };
            }
            if (JSON.stringify(card).includes('"picture"')) {
                return { ok: false, error: 'Never give a picture: the right one is added for you, or none.' };
            }
            // The shared validator reads the card before anything is written from it (`items: null` and the like are refused here, in a sentence)
            try {
                pieces.push({ card: validateCard(card) });
            } catch (error) {
                return {
                    ok: false,
                    error: 'A card could not be read. Answer in words instead, with every link in your words.',
                    reason: `card_dropped:${error instanceof CardRejected ? error.reason : 'bad_card'}`,
                };
            }
        } else return { ok: false, error: 'Each piece is either {"text": ...} or {"card": ...}.' };
    }
    return { ok: true, pieces };
}

export interface ShowCardsOutcome {
    /** What the model is told. `sharedLine` is the reply itself: said as it is, with no model call after it. */
    result: Record<string, unknown>;
    cards?: PendingCards;
    /** Counts and reason codes for the one log line: never a word, an address or a picture. */
    report: { cards: number; items: number; pictures: number; misses: Record<string, number>; ms: number };
}

/**
 * Checks and builds the reply, then finds the pictures. Never throws. A reply that cannot be built is not sent as cards: the
 * model is told, in one plain sentence, and answers in words.
 */
export async function runShowCards(args: Record<string, unknown>, finder: CardPictureFinder = new CardPictureFinder()): Promise<ShowCardsOutcome> {
    const started = Date.now();
    const empty = { cards: 0, items: 0, pictures: 0, misses: {} as Record<string, number>, ms: 0 };
    const pieces = readPieces(args);
    if (!pieces.ok) {
        const failure = pieces as Failure;
        return {
            result: { success: false, error: failure.error },
            report: { ...empty, misses: failure.reason ? { [failure.reason]: 1 } : {}, ms: Date.now() - started },
        };
    }
    let built: ReturnType<typeof buildReplyBlocks>;
    try {
        built = buildReplyBlocks(pieces.pieces);
    } catch {
        built = { ok: false, reasons: ['card_dropped:build_failed'] };
    }
    if (!built.ok) {
        const misses: Record<string, number> = {};
        for (const reason of (built as { reasons: string[] }).reasons) misses[reason] = (misses[reason] ?? 0) + 1;
        return {
            result: { success: false, error: 'The cards could not be shown. Nothing was sent. Answer in words instead, with every link in your words.' },
            report: { ...empty, misses, ms: Date.now() - started },
        };
    }
    const { body, blocks } = (built as { reply: { body: string; blocks: ReplyBlocks } }).reply;
    // Every item with a page, in order, up to the most pictures a reply may carry: the lookup is bounded as a whole. An item with no
    // page has no picture to look for and takes no place (it is counted on its own)
    const wanted: { segment: number; item: number; title: string; link?: string }[] = [];
    let withoutLink = 0;
    blocks.segments.forEach((segment, index) => {
        if (segment.card?.kind === 'shortlist') {
            segment.card.items.forEach((entry, item) => {
                if (!entry.link) withoutLink++;
                else if (wanted.length < MAX_PICTURES_PER_REPLY) wanted.push({ segment: index, item, title: entry.title, link: entry.link });
            });
        }
    });
    const found = await finder.findAll(wanted, PICTURE_LOOKUP_BUDGET_MS);
    const pictures: CardPicture[] = [];
    const misses: Record<string, number> = {};
    found.forEach((answer, index) => {
        if ('thumbnail' in answer) pictures.push({ segment: wanted[index].segment, item: wanted[index].item, thumbnail: answer.thumbnail });
        else misses[answer.miss] = (misses[answer.miss] ?? 0) + 1;
    });
    if (withoutLink > 0) misses.no_link = (misses.no_link ?? 0) + withoutLink;
    const items = wanted.length + withoutLink;
    return {
        result: { success: true, sharedLine: body },
        cards: { lookupMs: Date.now() - started, body, blocks, pictures },
        report: {
            cards: blocks.segments.filter((segment) => segment.card).length,
            items,
            pictures: pictures.length,
            misses,
            ms: Date.now() - started,
        },
    };
}

/** A latency in the buckets the log uses: never an exact time. */
export function latencyBucket(ms: number): string {
    return ms < 500 ? '<0.5s' : ms < 1000 ? '<1s' : ms < 2000 ? '<2s' : ms < 4000 ? '<4s' : '>=4s';
}

/** The one line a reply's cards log: reason codes and counts only. */
export function reportLine(report: ShowCardsOutcome['report']): string {
    const misses = Object.entries(report.misses)
        .map(([reason, count]) => `${reason.startsWith('card_dropped:') ? reason : `picture_refused:${reason}`}=${count}`)
        .join(' ');
    return `[ReplyCards] cards=${report.cards} items=${report.items} pictures=${report.pictures}${misses ? ` ${misses}` : ''} latency=${latencyBucket(report.ms)}`;
}

export type { PictureMiss };

/** Marks where a card stands while the words around it are checked: private-use characters nobody writes. */
const CARD_OPEN = '\uE000';
const CARD_CLOSE = '\uE001';

/**
 * The reply goes through the answer checks (the clean-up of leaked prompt text, repeat detection) before it is sent. Those checks are
 * for the model's own words: a card's lines are built by the server from checked fields, and a check that cuts a multi-line reply to its
 * first line because a title says "RULES" would cut the cards away with it. So while they run, each card is a marker, and the cards
 * go back in afterwards, unchanged, with whatever the checks did to the words around them.
 */
export interface CardShield {
    /** What goes through the checks: the words, and a marker where each card stands. */
    text: string;
    /** Puts the cards back into what came out. `pending` is the cards' record to keep (undefined: none go with this reply, or leave it as it is). */
    restore(checked: string): { text: string; pending?: PendingCards | null };
}

/** A short number made from one word of a card. */
function fingerprint(text: string): string {
    let hash = 0x811c9dc5;
    for (let at = 0; at < text.length; at++) {
        hash ^= text.charCodeAt(at);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
}

/**
 * What stands for a card while the checks run: one private-use token for each word of the WHOLE card (its kind, its title, every
 * item and the `compare` offer, not only the words it is shown with), joined by single spaces, the first one also carrying the
 * card's number. The repeat check counts words, so two different cards weigh as different as their real words do, whatever
 * the words around them are and whether those touch the marker or not; two identical cards are an exact repeat, as the words
 * would be. None of the tokens is a word of ours or of the model's, so no check ever finds "RULES" in a title.
 */
function markerOf(n: number, card: ReplyCard): string {
    const words = JSON.stringify(card).split(/\s+/).filter((word) => word !== '');
    return words.map((word, at) => `${CARD_OPEN}${at === 0 ? `${n}:` : ''}${fingerprint(word)}${CARD_CLOSE}`).join(' ');
}

export function shieldCards(pending: PendingCards | undefined, text: string): CardShield {
    const plain: CardShield = { text, restore: (checked) => ({ text: checked }) };
    if (!pending || text !== pending.body) return plain;
    const cardAt: number[] = [];
    const marked = pending.blocks.segments
        .map((segment, index) => {
            if (!segment.card) return segment.text;
            cardAt.push(index);
            return markerOf(cardAt.length - 1, segment.card);
        })
        .join('');
    if (cardAt.length === 0) return plain;
    const marker = (n: number) => markerOf(n, pending.blocks.segments[cardAt[n]].card as ReplyCard);
    return {
        text: marked,
        restore(checked) {
            const found = cardAt.map((_, n) => checked.split(marker(n)).length - 1);
            // None left: the words were written again (a new attempt has its own cards), so there is nothing to put back
            if (found.every((count) => count === 0)) return { text: checked };
            const everyOnce = found.every((count) => count === 1);
            let ordered = true;
            let last = -1;
            for (let n = 0; n < cardAt.length; n++) {
                const at = checked.indexOf(marker(n));
                if (at < last) ordered = false;
                last = at;
            }
            if (everyOnce && ordered) {
                const segments: ReplyBlocks['segments'] = [];
                // Where each card stands once the words around it were cleaned: its pictures go with it
                const restoredAt: number[] = [];
                let rest = checked;
                cardAt.forEach((segmentIndex, n) => {
                    const [before, ...after] = rest.split(marker(n));
                    if (before !== '') segments.push({ text: before });
                    restoredAt.push(segments.length);
                    segments.push(pending.blocks.segments[segmentIndex]);
                    rest = after.join(marker(n));
                });
                if (rest !== '') segments.push({ text: rest });
                const text = segments.map((segment) => segment.text).join('');
                const pictures = pending.pictures.flatMap((picture) => {
                    const n = cardAt.indexOf(picture.segment);
                    return n >= 0 ? [{ ...picture, segment: restoredAt[n] }] : [];
                });
                return { text, pending: { ...pending, body: text, blocks: { v: 1 as const, segments }, pictures } };
            }
            // A card was lost, doubled or moved by the checks: the cards' own words go back in place, and no card goes with the reply
            let text = checked;
            cardAt.forEach((segmentIndex, n) => {
                text = text.split(marker(n)).join(pending.blocks.segments[segmentIndex].text);
            });
            return { text: text.split(CARD_OPEN).join('').split(CARD_CLOSE).join(''), pending: null };
        },
    };
}

export interface ReplyCardsToSend {
    /** How long finding the pictures took (ms), for the one budget the words wait for pictures. */
    lookupMs: number;
    /** The field, with the words after the cards when the reply grew past the body. */
    blocks: ReplyBlocks;
    pictures: CardPicture[];
}

/**
 * The cards that go with the words that are really sent. The words of a reply can grow after the tool ran (a computer job's status line is added
 * at the end); anything but the body followed by more words, or a body that no longer reads back as cards, and the reply goes as words alone.
 */
export function cardsForReply(pending: PendingCards | undefined, sentText: string): { cards?: ReplyCardsToSend; reason?: string } {
    if (!pending) return {};
    if (!replyCardsEnabled()) return { reason: 'switch_off' };
    let blocks = pending.blocks;
    if (sentText !== pending.body) {
        if (!sentText.startsWith(pending.body)) return { reason: 'text_changed' };
        blocks = { v: 1, segments: [...pending.blocks.segments, { text: sentText.slice(pending.body.length) }] };
    }
    const read = parseReplyBlocks(sentText, blocks);
    if (!read.hasCards || read.dropped.length > 0) return { reason: read.dropped[0] ?? 'no_cards' };
    return { cards: { lookupMs: pending.lookupMs, blocks, pictures: pending.pictures } };
}
