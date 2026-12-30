/**
 * Picture cards in a Brick's direct-message reply (game "reply cards", step 2): the `show_cards` tool.
 *
 * The model writes its reply as ordered pieces: its own words and cards (a shortlist, say). The server checks every card
 * with the one shared parser, writes the body and the `universe.blocks` field from the same pieces (so they cannot
 * disagree), and the reply goes out at once as ONE event, with a letter tile for each shortlist item and compare column. A steps card is not
 * the model's words at all: it names a goal, and the server reads that goal's steps from Orbit. The model never gives a picture:
 * once the words are sent, the server looks for each item's own picture in the background and sends what it found as ONE event of its
 * own that points at the words and carries no word (`addPictures`, agreed rules D5). The words never wait for a picture. The tool ends the turn like a
 * question card does: its words are the whole reply, so there is no second model call.
 *
 * There is no switch: a Brick offers the tool in its direct messages. A game that does not draw cards yet (an older app) shows the
 * body, which says everything.
 */
import {
    MAX_CARDS_PER_REPLY,
    MAX_ITEMS_PER_CARD,
    MIN_SHORTLIST_ITEMS,
    parseReplyBlocks,
    MAX_PICTURES_PER_REPLY,
    buildReplyBlocks,
    CARD_PICTURES_VERSION,
    applyCardPictures,
    pictureSlots,
    validateCard,
    CardRejected,
    type CardPictureEntry,
    type ReplyBlocks,
    type ReplyCard,
    type ReplyPiece,
    type StepsCard,
} from '../../libs/shared-utils/src/ReplyCards';
import type { BrickItemView } from '../server/AdminApiService';
import { CardPictureFinder, linkKey, type PictureMiss, type PictureResult } from '../services/CardPictures';
import { decoderReady, logDecoderModeOnce, type Thumbnail } from '../services/ImageThumbnail';

/**
 * The built-in tool's name. It is namespaced (`universe_`) on purpose: an App's own tool called `show_cards` is a different tool and stays
 * reachable beside it, so the two can never be mistaken for each other (agreed rules D11, step 4).
 */
export const SHOW_CARDS_TOOL = 'universe_show_cards';

export function isShowCardsTool(name: string): boolean {
    return name === SHOW_CARDS_TOOL;
}

/** The kinds the game can draw today. A kind is offered here only once the game draws it. */
export const OFFERED_CARD_KINDS: readonly string[] = ['shortlist', 'compare', 'steps', 'facts', 'colours'];

/** A picture found for an item of a card, waiting to be stored in the chat. `segment` and `item` say where it goes. */
export interface CardPicture {
    segment: number;
    item: number;
    thumbnail: Thumbnail;
}

export { linkKey };

/** Most addresses kept per turn, and most text read of one answer (a search answer is far smaller): the work is bounded whatever a page holds. */
export const SEEN_LINKS_MAX = 500;
const SEEN_TEXT_MAX = 400_000;

/** The address without the sentence punctuation after it: one scan back from the end (a regex for it is scanned again from every start of a long run of dots). */
function withoutTrailingPunctuation(address: string): string {
    let end = address.length;
    while (end > 0 && '.,;:!?'.includes(address[end - 1])) end--;
    return address.slice(0, end);
}

/** Keeps the addresses a card was allowed to look up, newest last, up to the same cap. */
export function rememberCardLinks(into: Set<string>, keys: (string | undefined)[]): void {
    for (const key of keys) {
        if (!key) continue;
        into.delete(key);
        into.add(key);
    }
    for (const oldest of into) {
        if (into.size <= SEEN_LINKS_MAX) return;
        into.delete(oldest);
    }
}

/** Adds the web addresses in `text` (what a tool answered) to `into`, by `linkKey`. One pass, no backtracking. */
export function linksIn(text: string, into: Set<string>): void {
    const sample = text.length > SEEN_TEXT_MAX ? text.slice(0, SEEN_TEXT_MAX) : text;
    for (const match of sample.matchAll(/https?:\/\/[^\s"'<>\\)\]}]+/g)) {
        if (into.size >= SEEN_LINKS_MAX) return;
        const key = linkKey(withoutTrailingPunctuation(match[0]));
        if (key) into.add(key);
    }
}

/** An item whose own page is looked at for its picture, after the words are sent. */
export interface WantedPicture {
    segment: number;
    item: number;
    title: string;
    link: string;
    /** The addresses the Brick was shown this turn (by `linkKey`): the page's redirects may only go within its own site or to one of these. */
    seen?: ReadonlySet<string>;
}

/**
 * The most time the pictures get, all of it, finding and storing together, counted from the moment the words were sent. This is a limit on
 * background work, not a wait anyone sees: the words went out before it started. Everything still running when it is spent is cancelled, and
 * what was not ready stays a letter tile. PROVISIONAL: the agreed rule is the measured p95 of fetch plus redraw from the release test (D12),
 * which is recorded in the pull request and replaces this number.
 */
export const CARD_PICTURES_BUDGET_MS = 4_000;
export const STORE_RESERVE_MS = 1_000;
export const PICTURE_LOOKUP_BUDGET_MS = CARD_PICTURES_BUDGET_MS - STORE_RESERVE_MS;
/** Kept out of what finding and storing may use: the last look at who is in the chat, made right before the pictures event goes out, is part of the same budget. */
export const FINAL_CHECK_RESERVE_MS = 500;

/** How long storing the pictures may take: what finding them (`lookupMs`) left of the one budget. Nothing left means nothing is stored. */
export function storeBudgetMs(lookupMs: number): number {
    return Math.max(0, CARD_PICTURES_BUDGET_MS - Math.max(0, lookupMs));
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

/** What a turn that used the cards tool keeps until its reply is sent. Runtime only: never saved. */
export interface PendingCards {
    body: string;
    blocks: ReplyBlocks;
    /** The items to look up a picture for once the words are sent (at most `MAX_PICTURES_PER_REPLY`). */
    wanted: WantedPicture[];
    /** Items with no page of their own: counted in the report, nothing to look up. */
    withoutLink: number;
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
                'Answer with your words and a card in this chat, only when a card is clearly easier to read than words. The kinds: ' +
                `"shortlist": ${MIN_SHORTLIST_ITEMS} to ${MAX_ITEMS_PER_CARD} real things to choose from, each with its own page (for an open question offer about three well-chosen ones, each with a reason tied to what the person asked: ${MAX_ITEMS_PER_CARD} is a ceiling, not a target). ` +
                `"compare": 2 or 3 of those things side by side, the same facts for each, and which one you would pick and why. ` +
                '"steps": where one of their goals stands; give only the goal\'s id from my_tasks, its steps are read for you. ' +
                '"facts": a booking, an order or one thing, as labels and values you read this turn or were told, never from memory or a guess. ' +
                '"colours": named colours with their codes. ' +
                'Give the pieces in the order they are read: your own words as {"text": ...} and the card as {"card": ...}. ' +
                'A card has only the fields of its kind. The card repeats nothing you need to say: your words must be complete without it. ' +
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
                                        title: { type: 'string', description: 'shortlist, compare, facts, colours: one line above the card, e.g. "3 desk lamps".' },
                                        items: { type: 'array', minItems: MIN_SHORTLIST_ITEMS, maxItems: MAX_ITEMS_PER_CARD, items: item, description: 'shortlist only.' },
                                        compare: { type: 'boolean', description: 'shortlist only: true to offer a button under the list that asks you to compare these items.' },
                                        columns: {
                                            type: 'array',
                                            minItems: 2,
                                            maxItems: MAX_ITEMS_PER_CARD,
                                            description: 'compare only: the things compared, in order.',
                                            items: { type: 'object', properties: { title: item.properties.title, source: item.properties.source, link: item.properties.link }, required: ['title'], additionalProperties: false },
                                        },
                                        rows: {
                                            type: 'array',
                                            minItems: 1,
                                            maxItems: MAX_ITEMS_PER_CARD,
                                            description: 'compare only: one row per fact ("Size", "Rating"), with one short value for each column.',
                                            items: {
                                                type: 'object',
                                                properties: { label: { type: 'string' }, values: { type: 'array', items: { type: 'string' }, description: 'One for each column, in the columns\' order.' } },
                                                required: ['label', 'values'],
                                                additionalProperties: false,
                                            },
                                        },
                                        best: {
                                            type: 'object',
                                            description: 'compare only: the one you would pick. Leave out when none is better.',
                                            properties: { column: { type: 'integer', description: 'Its place in columns, counted from 0.' }, reason: { type: 'string', description: 'Why, in words, in one line.' } },
                                            required: ['column', 'reason'],
                                            additionalProperties: false,
                                        },
                                        goal: { type: 'string', description: 'steps only: the goal\'s id from my_tasks.' },
                                        facts: {
                                            type: 'array',
                                            minItems: 1,
                                            maxItems: MAX_ITEMS_PER_CARD,
                                            description: 'facts only.',
                                            items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'], additionalProperties: false },
                                        },
                                        link: { type: 'string', description: 'facts only: the page of this booking or thing, starting with https://. Leave out when you have none.' },
                                        colours: {
                                            type: 'array',
                                            minItems: 1,
                                            maxItems: MAX_ITEMS_PER_CARD,
                                            description: 'colours only.',
                                            items: { type: 'object', properties: { name: { type: 'string' }, hex: { type: 'string', description: '#RRGGBB' } }, required: ['name', 'hex'], additionalProperties: false },
                                        },
                                    },
                                    required: ['kind'],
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

/** True when the card, or anything inside it, has a property named `picture`. Only names count: the word as a title or a value is just words. */
function hasPictureKey(value: unknown, depth = 0): boolean {
    if (depth > 8 || !value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some((entry) => hasPictureKey(entry, depth + 1));
    return Object.entries(value).some(([key, inner]) => key === 'picture' || hasPictureKey(inner, depth + 1));
}

/** The goal of a steps card: its id as the model gave it, or why the card cannot be made. */
export type StepsOfGoal = (goal: string) => StepsCard | Failure;

const NO_STEPS_CARD: Failure = { ok: false, error: 'That goal has no card. Say where it stands in words instead.', reason: 'card_dropped:no_goal' };

/** The ids a reply's steps cards name, so the goals are only read when a card needs them. */
export function goalIdsAsked(args: Record<string, unknown>): string[] {
    if (!Array.isArray(args.pieces)) return [];
    return args.pieces.slice(0, MAX_CARDS_PER_REPLY * 2 + 1).flatMap((entry) => {
        const card = (entry as { card?: { kind?: unknown; goal?: unknown } } | null)?.card;
        return card?.kind === 'steps' && typeof card.goal === 'string' ? [card.goal] : [];
    });
}

/**
 * The steps card of one kept goal, read from Orbit's own record: its words as the title, its steps as they are. A step being worked on is the
 * next one; when none is, the first still to do is. A goal with more steps, or a longer step, than a card holds gets no card: nothing is cut.
 */
export function stepsCardOf(items: readonly BrickItemView[], goal: string): StepsCard | Failure {
    const item = items.find((entry) => entry.id === goal && entry.kind === 'goal' && entry.state !== 'deleted');
    const steps = item?.steps ?? [];
    if (!item || steps.length === 0) return NO_STEPS_CARD;
    const next = steps.some((step) => step.state === 'doing') ? -1 : steps.findIndex((step) => step.state === 'todo');
    try {
        return validateCard({
            kind: 'steps',
            title: item.words,
            steps: steps.map((step, index) => ({ label: step.text, state: step.state === 'done' ? 'done' : step.state === 'doing' || index === next ? 'next' : 'todo' })),
        }) as StepsCard;
    } catch (error) {
        return { ok: false, error: 'That goal is too long for a card. Say where it stands in words instead.', reason: `card_dropped:${error instanceof CardRejected ? error.reason : 'bad_card'}` };
    }
}

/** The pieces the model gave, or why they are not usable (said to the model, so it answers in words instead). */
export function readPieces(args: Record<string, unknown>, stepsOf?: StepsOfGoal): { ok: true; pieces: ReplyPiece[] } | Failure {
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
            if (hasPictureKey(card)) {
                return { ok: false, error: 'Never give a picture: the right one is added for you, or none.' };
            }
            // Steps are never the model's own: it names the goal and nothing else, and the card is read from the goal
            if (card.kind === 'steps') {
                if (typeof card.goal !== 'string' || Object.keys(card).some((key) => key !== 'kind' && key !== 'goal')) {
                    return { ok: false, error: 'A steps card is {"kind": "steps", "goal": "<its id from my_tasks>"} and nothing else.' };
                }
                const read = stepsOf?.(card.goal) ?? NO_STEPS_CARD;
                if ('ok' in read) return read;
                pieces.push({ card: read });
                continue;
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
 * Checks and builds the reply. Never throws, and never waits for a picture: it only says which items to look up later. A reply that
 * cannot be built is not sent as cards: the model is told, in one plain sentence, and answers in words.
 */
export async function runShowCards(args: Record<string, unknown>, seen?: ReadonlySet<string>, stepsOf?: StepsOfGoal): Promise<ShowCardsOutcome> {
    const started = Date.now();
    const empty = { cards: 0, items: 0, pictures: 0, misses: {} as Record<string, number>, ms: 0 };
    const pieces = readPieces(args, stepsOf);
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
    // Every item with a page, in order, up to the most pictures a reply may carry. The lookup happens AFTER the words are sent (`addPictures`),
    // never here: this only says what to look for. An item with no page has no picture to look for and takes no place (it is counted on its own)
    const wanted: WantedPicture[] = [];
    const shown: ReadonlySet<string> | undefined = seen instanceof Set ? new Set(seen) : seen;
    let withoutLink = 0;
    // Items whose link the Brick was not shown this turn by its own web lookup: they stay links to open, and nothing is opened for them
    let notSeen = 0;
    // Every item and column of the reply, whether or not a picture is looked for it (the lookup list stops at the most pictures a reply may carry)
    let itemCount = 0;
    blocks.segments.forEach((segment, index) => {
        const slots = segment.card ? pictureSlots(segment.card) : undefined;
        slots?.forEach((entry, item) => {
            itemCount++;
            if (!entry.link) withoutLink++;
            else if (wanted.length < MAX_PICTURES_PER_REPLY) {
                // A picture is looked for only at an address the Brick's own search or page reading brought: a model-chosen address (made up, or from a
                // person's mail or message) could be one made for somebody, and opening it would be an action by the Brick, not the person
                const key = linkKey(entry.link);
                if (key && seen?.has(key)) wanted.push({ segment: index, item, title: entry.title, link: entry.link, seen: shown });
                else notSeen++;
            }
        });
    });
    return {
        result: { success: true, sharedLine: body },
        cards: { body, blocks, wanted, withoutLink },
        report: {
            cards: blocks.segments.filter((segment) => segment.card).length,
            items: itemCount,
            pictures: 0,
            misses: notSeen > 0 ? { link_not_seen: notSeen } : {},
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

/** The whole reply as the person reads it: the words and the cards' words in their places, which is what the prompt-leak cleanup would see without the shield. */
export function wholeReplyOf(pending: PendingCards): string {
    return pending.blocks.segments.map((segment) => segment.text).join('');
}

/** The words of each card alone (its title and items, one line each): what a card carries to the person without passing the answer checks as free text. */
export function cardTextsOf(pending: PendingCards): string[] {
    return pending.blocks.segments.filter((segment) => segment.card).map((segment) => segment.text);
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
                const wanted = pending.wanted.flatMap((entry) => {
                    const n = cardAt.indexOf(entry.segment);
                    return n >= 0 ? [{ ...entry, segment: restoredAt[n] }] : [];
                });
                return { text, pending: { ...pending, body: text, blocks: { v: 1 as const, segments }, wanted } };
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
    /** The field, with the words after the cards when the reply grew past the body. */
    blocks: ReplyBlocks;
    /** The items to look up a picture for after the words are sent. */
    wanted: WantedPicture[];
}

/**
 * The cards that go with the words that are really sent. The words of a reply can grow after the tool ran (a computer job's status line is added
 * at the end); anything but the body followed by more words, or a body that no longer reads back as cards, and the reply goes as words alone.
 */
export function cardsForReply(pending: PendingCards | undefined, sentText: string): { cards?: ReplyCardsToSend; reason?: string } {
    if (!pending) return {};
    let blocks = pending.blocks;
    if (sentText !== pending.body) {
        if (!sentText.startsWith(pending.body)) return { reason: 'text_changed' };
        blocks = { v: 1, segments: [...pending.blocks.segments, { text: sentText.slice(pending.body.length) }] };
    }
    const read = parseReplyBlocks(sentText, blocks);
    if (!read.hasCards || read.dropped.length > 0) return { reason: read.dropped[0] ?? 'no_cards' };
    return { cards: { blocks, wanted: pending.wanted } };
}


/** What the pictures event did, as counts and reason codes only (never a word, an address or a picture). */
export interface PictureUpdateReport {
    wanted: number;
    found: number;
    stored: number;
    misses: Record<string, number>;
    ms: number;
}

export function pictureReportLine(report: PictureUpdateReport): string {
    const misses = Object.entries(report.misses)
        .map(([reason, count]) => `picture_refused:${reason}=${count}`)
        .join(' ');
    return `[ReplyCards] pictures wanted=${report.wanted} found=${report.found} stored=${report.stored}${misses ? ` ${misses}` : ''} latency=${latencyBucket(report.ms)}`;
}

/**
 * The pictures of a reply whose words are already sent (agreed rules D5): looks for each wanted item's own picture, stores what was found in
 * the chat, and gives back the picture entries to send (the pictures event, no words), or nothing to send. ONE budget covers it all (finding,
 * redrawing and storing run in parallel, a page shared by two items is fetched once, and everything still running when the budget is spent
 * is cancelled). The entries it gives back are read with the rule the game applies before it accepts the event (`applyCardPictures`: only
 * pictures added to shortlist items that had none); if they do not pass, nothing is sent and the tiles stay. Never throws.
 *
 * `store` puts a thumbnail in the chat and returns its media reference (`mxc://...`), or nothing when it could not; it is told to stop when
 * the budget is spent.
 */
export async function addPictures(
    sent: { body: string; blocks: ReplyBlocks },
    wanted: WantedPicture[],
    deps: {
        finder?: CardPictureFinder;
        store: (picture: CardPicture, signal: AbortSignal) => Promise<string | null | undefined>;
        budgetMs?: number;
    }
): Promise<{ pictures?: CardPictureEntry[]; report: PictureUpdateReport }> {
    const started = Date.now();
    const budget = deps.budgetMs ?? CARD_PICTURES_BUDGET_MS;
    const report: PictureUpdateReport = { wanted: wanted.length, found: 0, stored: 0, misses: {}, ms: 0 };
    const miss = (reason: string) => {
        report.misses[reason] = (report.misses[reason] ?? 0) + 1;
    };
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), budget);
    try {
        if (wanted.length === 0) return { report };
        // A server that cannot decode a picture safely looks for none: no outside site is asked for a picture that could only stay a tile
        if (!(await decoderReady(stop.signal))) {
            logDecoderModeOnce();
            report.misses[stop.signal.aborted ? 'budget' : 'decoder_unavailable'] = wanted.length;
            return { report };
        }
        const finder = deps.finder ?? new CardPictureFinder();
        // Finding gets all the budget but the share kept for storing; a picture found is stored while the others are still being looked for
        const deadline = started + budget;
        const stored: { segment: number; item: number; mxc: string }[] = [];
        // What each handler does with its answer (storing the picture) is waited for here, under this run's own deadline: the lookup does not wait for it
        const handlers: Promise<void>[] = [];
        const handle = async (index: number, answer: PictureResult) => {
            if (!('thumbnail' in answer)) {
                miss(answer.miss);
                return;
            }
            report.found++;
            const left = deadline - Date.now();
            if (left <= 0 || stop.signal.aborted) {
                miss('not_stored');
                return;
            }
            const picture: CardPicture = { segment: wanted[index].segment, item: wanted[index].item, thumbnail: answer.thumbnail };
            const mxc = await storeWithin((signal) => {
                return deps.store(picture, anyOf(signal, stop.signal));
            }, left);
            if (mxc) stored.push({ segment: picture.segment, item: picture.item, mxc });
            else miss('not_stored');
        };
        const stopped = new Promise<void>((resolve) => stop.signal.addEventListener('abort', () => resolve(), { once: true }));
        const lookups = finder.findEach(
            wanted,
            Math.max(0, budget - STORE_RESERVE_MS),
            (index, answer) => {
                const work = handle(index, answer);
                handlers.push(work.catch(() => undefined));
                return work;
            },
            stop.signal
        );
        // The lookup is done once every answer was handed over; the stores that answers started are waited for after that, and the whole run ends with its budget
        await Promise.race([lookups.then(() => Promise.all(handlers)), stopped]);
        report.stored = stored.length;
        if (stored.length === 0) return { report };
        // One entry for each item that was given a picture, and only for an item that had none
        const pictures: CardPictureEntry[] = [];
        for (const entry of stored) {
            const card = sent.blocks.segments[entry.segment]?.card;
            const item = card ? pictureSlots(card)?.[entry.item] : undefined;
            if (item && !item.picture) pictures.push({ segment: entry.segment, item: entry.item, picture: { source: 'page', media: entry.mxc } });
        }
        // Read back with the game's own rule: the pictures must be exactly pictures added to items of the reply that went out, or nothing is sent
        if (pictures.length === 0 || !applyCardPictures(sent.body, sent.blocks, { v: CARD_PICTURES_VERSION, pictures })) {
            miss('reference');
            return { report };
        }
        return { pictures, report };
    } catch {
        miss('build_failed');
        return { report };
    } finally {
        clearTimeout(timer);
        stop.abort();
        report.ms = Date.now() - started;
    }
}

/** A signal that is aborted when any of the given ones is. */
function anyOf(...signals: AbortSignal[]): AbortSignal {
    const any = (AbortSignal as unknown as { any?: (list: AbortSignal[]) => AbortSignal }).any;
    if (any) return any(signals);
    const controller = new AbortController();
    for (const signal of signals) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller.signal;
}
