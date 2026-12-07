/**
 * Picture cards in a Brick's direct-message reply (game "reply cards", step 2): the `show_cards` tool.
 *
 * The model writes its reply as ordered pieces: its own words and cards (a shortlist, say). The server checks every card
 * with the one shared parser, writes the body and the `universe.blocks` field from the same pieces (so they cannot
 * disagree), finds each item's picture itself (the model never gives a picture), and the reply goes out as ONE event. The
 * tool ends the turn like a question card does: its words are the whole reply, so there is no second model call, and the
 * words wait for the pictures no longer than `PICTURES_BUDGET_MS`.
 *
 * Off until BOT_REPLY_CARDS_ENABLED=true: a Brick then answers in words, as it always did. The game draws the cards only
 * when its own switch is on too; a game with it off (or an older game) shows the body, which says everything.
 */
import {
    MAX_CARDS_PER_REPLY,
    parseReplyBlocks,
    MAX_PICTURES_PER_REPLY,
    buildReplyBlocks,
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
 * when this is spent from the tool call, picture or not. (Storing always gets at least `MIN_STORE_MS`.)
 */
export const CARD_WORDS_BUDGET_MS = 5_000;
export const MIN_STORE_MS = 500;

/** How long storing the pictures may take: what is left of the one budget since the tool call started, never less than `MIN_STORE_MS`. */
export function storeBudgetMs(startedAt: number, now: number = Date.now()): number {
    return Math.max(MIN_STORE_MS, startedAt + CARD_WORDS_BUDGET_MS - now);
}

/** Runs the store and gives its answer, or null when it takes longer than `ms`, fails, or answers with no reference. No timer is left behind. */
export async function storeWithin(store: () => Promise<unknown>, ms: number): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
        const answer = await Promise.race([
            store(),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), ms);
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
    /** When the tool call started (ms): the words' wait for pictures is counted from here. */
    startedAt: number;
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

type Failure = { ok: false; error: string };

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
            pieces.push({ card: card as unknown as ReplyCard });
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
    if (!pieces.ok) return { result: { success: false, error: (pieces as Failure).error }, report: { ...empty, ms: Date.now() - started } };
    const built = buildReplyBlocks(pieces.pieces);
    if (!built.ok) {
        const misses: Record<string, number> = {};
        for (const reason of (built as { reasons: string[] }).reasons) misses[reason] = (misses[reason] ?? 0) + 1;
        return {
            result: { success: false, error: 'The cards could not be shown. Nothing was sent. Answer in words instead, with every link in your words.' },
            report: { ...empty, misses, ms: Date.now() - started },
        };
    }
    const { body, blocks } = (built as { reply: { body: string; blocks: ReplyBlocks } }).reply;
    // Every item with a page, in order, up to the most pictures a reply may carry: the lookup is bounded as a whole
    const wanted: { segment: number; item: number; title: string; link?: string }[] = [];
    blocks.segments.forEach((segment, index) => {
        if (segment.card?.kind === 'shortlist') {
            segment.card.items.forEach((entry, item) => {
                if (wanted.length < MAX_PICTURES_PER_REPLY) wanted.push({ segment: index, item, title: entry.title, link: entry.link });
            });
        }
    });
    const found = await finder.findAll(wanted);
    const pictures: CardPicture[] = [];
    const misses: Record<string, number> = {};
    found.forEach((answer, index) => {
        if ('thumbnail' in answer) pictures.push({ segment: wanted[index].segment, item: wanted[index].item, thumbnail: answer.thumbnail });
        else misses[answer.miss] = (misses[answer.miss] ?? 0) + 1;
    });
    const items = wanted.length;
    return {
        result: { success: true, sharedLine: body },
        cards: { startedAt: started, body, blocks, pictures },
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

/** A short number made from a card's words: two different cards never share a marker, so repeat detection still tells them apart. */
function fingerprint(text: string): string {
    let hash = 0x811c9dc5;
    for (let at = 0; at < text.length; at++) {
        hash ^= text.charCodeAt(at);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36);
}

export function shieldCards(pending: PendingCards | undefined, text: string): CardShield {
    const plain: CardShield = { text, restore: (checked) => ({ text: checked }) };
    if (!pending || text !== pending.body) return plain;
    const cardAt: number[] = [];
    const markerOf = (n: number, words: string) => `${CARD_OPEN}${n}:${fingerprint(words)}${CARD_CLOSE}`;
    const marked = pending.blocks.segments
        .map((segment, index) => {
            if (!segment.card) return segment.text;
            cardAt.push(index);
            return markerOf(cardAt.length - 1, segment.text);
        })
        .join('');
    if (cardAt.length === 0) return plain;
    const marker = (n: number) => markerOf(n, pending.blocks.segments[cardAt[n]].text);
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
                let rest = checked;
                cardAt.forEach((segmentIndex, n) => {
                    const [before, ...after] = rest.split(marker(n));
                    if (before !== '') segments.push({ text: before });
                    segments.push(pending.blocks.segments[segmentIndex]);
                    rest = after.join(marker(n));
                });
                if (rest !== '') segments.push({ text: rest });
                const text = segments.map((segment) => segment.text).join('');
                return { text, pending: { ...pending, body: text, blocks: { v: 1, segments } } };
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
    /** When the tool call started (ms), for the one budget the words wait for pictures. */
    startedAt: number;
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
    return { cards: { startedAt: pending.startedAt, blocks, pictures: pending.pictures } };
}
