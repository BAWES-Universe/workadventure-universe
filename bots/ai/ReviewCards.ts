/**
 * The cards of a long review (file reading, step 8; mock "File handoff", approved 6 Dec 2026, and its redraw approved 25 Dec 2026), made from
 * Orbit's record of the review and from nothing else. `libs/shared-utils/src/ReviewCard` is the shape both the bot server and the game read.
 *
 * In one reply the person gets: how far it is (at once when a review begins or carries on; updated in place, with Stop), and, after the Brick's
 * words, the finished card with the notes file, which takes that card's place. A review that did not finish keeps the
 * question card it already had ("Continue review" / "Report so far"); when a reply ends with no such card, the progress card offers the two itself.
 *
 * A tap on "Stop" ends the review in Orbit at once (`server/index.ts`) and is marked here, so the reply that is still running does not go on with it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import {
    REVIEW_CANT_READ_MAX,
    REVIEW_CARD_BYTES_MAX,
    REVIEW_CARD_VERSION,
    REVIEW_NOT_YET_MAX,
    REVIEW_PATH_MAX,
    REVIEW_PROBLEMS_MAX,
    reviewLine,
    type ReviewCard,
    type ReviewCardKind,
    type ReviewProblemLine,
} from '../../libs/shared-utils/src/ReviewCard';
import { hideSecrets } from '../server/hideSecretsInChat';
import type { ReviewView } from './FileReviewTypes';

/** What a review tool told the reply loop about a review: the record as Orbit keeps it now. */
export interface ReviewNews {
    /** `start`: begun or carried on. `note`: one file gone through. `end`: finished or stopped. */
    kind: 'start' | 'note' | 'end';
    review: ReviewView;
    /** Carried on from before: nothing already reviewed is read again. */
    resumed?: boolean;
    /** The Brick has a computer. */
    computer?: boolean;
    /** The "not finished" question card was shown. */
    asked?: boolean;
}

/** The news travels from a tool to the reply loop on the tool's result, under a key the model is never shown. */
const NEWS = Symbol('reviewNews');

export function withReviewNews<T extends object>(result: T, news: ReviewNews[]): T {
    if (news.length) (result as T & { [NEWS]?: ReviewNews[] })[NEWS] = news;
    return result;
}

export function reviewNewsOf(result: unknown): ReviewNews[] {
    return (result && typeof result === 'object' ? (result as { [NEWS]?: ReviewNews[] })[NEWS] : undefined) ?? [];
}

const ARCHIVE = /\.(zip|7z|rar|tar|tgz|gz|bz2|xz)$/i;

/** The last part of a path, as a name. */
const leaf = (name: string): string => path.posix.basename(name.replace(/\\/g, '/')) || name;

/** How many of its files a review has gone through, one way or the other. */
const gone = (review: ReviewView): number => review.reviewed + review.cantRead.length;

/** A name or a line from the person's file, as a card may show it: one plain line with no password or key in it. */
const safe = (value: string, max?: number): string => reviewLine(hideSecrets(value), max);
const safeName = (value: string): string => safe(leaf(value)) || '…';

/**
 * Problems counted for a file that have no line of their own (an Orbit that keeps no lines, or a model that gave a number): they are still
 * said, on the card and in the notes, so a file with problems never looks clean.
 */
const unlisted = (item: ReviewView['items'][number]): number => Math.max(0, item.findings - item.problems.filter((problem) => safe(problem.text)).length);

/*
 * Which message each file came in, by the Brick's short id for it, so the card's links open that very message's file and not a later
 * one with the same name. Held in memory: after a restart the game goes by name and size, and opens nothing when two files share them.
 */
const SOURCES_KEPT = 2_000;
const sources = new Map<string, string>();

export function rememberReviewSource(botId: string, ref: string, eventId: string): void {
    sources.set(`${botId}|${ref}`, eventId);
    if (sources.size > SOURCES_KEPT) sources.delete(sources.keys().next().value!);
}

export const reviewSourceOf = (botId: string, ref: string): string | undefined => sources.get(`${botId}|${ref}`);

export function reviewCardOf(review: ReviewView, card: ReviewCardKind, extra: { computer?: boolean; ask?: boolean; source?: string } = {}): ReviewCard {
    const notYet = review.notYet.map(safeName);
    const cantRead = review.cantRead.map((entry) => ({ name: safeName(entry.name), reason: entry.reason }));
    const problems: ReviewProblemLine[] = [];
    let listed = 0;
    let counted = 0;
    let flagged = 0;
    let toLook = 0;
    for (const item of review.items) {
        if (item.state !== 'reviewed') continue;
        counted += unlisted(item);
        const found = Math.max(item.findings, item.problems.length);
        toLook += found;
        if (found > 0) flagged += 1;
        for (const problem of item.problems) {
            const text = safe(problem.text);
            if (!text) continue;
            listed += 1;
            if (problems.length >= REVIEW_PROBLEMS_MAX) continue;
            problems.push({
                file: safeName(item.name),
                path: safe(item.name, REVIEW_PATH_MAX),
                text,
                ...(problem.page ? { page: problem.page } : {}),
                ...(problem.tab ? { tab: problem.tab } : {}),
                ...(problem.onComputer ? { onComputer: true as const } : {}),
            });
        }
    }
    const running = review.status === 'running';
    const made: ReviewCard = {
        v: REVIEW_CARD_VERSION,
        card,
        review: review.id,
        file: { name: safeName(review.file.name), bytes: review.file.bytes, archive: ARCHIVE.test(review.file.name), ...(extra.source ? { eventId: extra.source } : {}) },
        state: review.status,
        found: review.found,
        readHere: review.readHere,
        reviewed: review.reviewed,
        ...(running && notYet.length ? { now: notYet[0] } : {}),
        // When this was written: a card still "running" long after it is one the bot server never got to end
        at: Date.now(),
        cantRead: cantRead.slice(0, REVIEW_CANT_READ_MAX),
        cantReadMore: Math.max(0, cantRead.length - REVIEW_CANT_READ_MAX),
        flagged,
        toLook,
        notYet: notYet.slice(0, REVIEW_NOT_YET_MAX),
        notYetMore: Math.max(0, notYet.length - REVIEW_NOT_YET_MAX),
        // Only the finished card lists them: a card updated after every file stays small
        problems: card === 'finished' ? problems : [],
        problemsMore: card === 'finished' ? Math.max(0, listed - problems.length) : 0,
        ...(card === 'finished' && counted ? { problemsCounted: counted } : {}),
        ...(review.stopReason ? { stopReason: review.stopReason } : {}),
        ...(extra.ask ? { ask: true as const } : {}),
        ...(extra.computer ? { computer: true as const } : {}),
    };
    return fitted(made);
}

/** The bytes of a card as an edit of an earlier one carries it: the card once, its plain words twice. */
const cardBytes = (card: ReviewCard): number => Buffer.byteLength(JSON.stringify(card)) + 2 * Buffer.byteLength(JSON.stringify(reviewCardBody(card)));

/** A card too big for one chat event lists fewer problems: the rest are counted as "more", and are all in the notes file. */
function fitted(card: ReviewCard): ReviewCard {
    let out = card;
    while (out.problems.length && cardBytes(out) > REVIEW_CARD_BYTES_MAX) {
        out = { ...out, problems: out.problems.slice(0, -1), problemsMore: out.problemsMore + 1 };
    }
    return out;
}

/** The message's plain words, for an app that does not draw the card: names, numbers and marks only, so they read the same in every language. */
export function reviewCardBody(card: ReviewCard): string {
    const mark = card.state === 'finished' ? '✓ ' : card.state === 'stopped' ? '⏸ ' : '';
    const of = card.card === 'finished' ? card.found : card.readHere;
    const head = `${mark}${card.file.name} · ${card.reviewed} / ${of}`;
    if (card.card !== 'finished') return head;
    return [head, ...card.problems.map((p) => `• ${p.file} · ${p.text}${p.page ? ` · p. ${p.page}` : p.tab ? ` · #${p.tab}` : ''}`), ...(card.problemsMore || card.problemsCounted ? [`… +${card.problemsMore + (card.problemsCounted ?? 0)}`] : [])].join('\n');
}

export const REVIEW_NOTES_FILE = 'review-notes.md';

/** The notes of a finished review as a file: the notes and problems as they were kept, under each file's name. No words of its own (see `reviewCardBody`). */
export function reviewNotesFile(review: ReviewView): string {
    const lines = [`# ${safe(review.file.name)}`, '', `✓ ${review.reviewed} / ${review.found}`];
    for (const item of review.items) {
        if (item.state !== 'reviewed') continue;
        lines.push('', `## ${safe(item.name, REVIEW_PATH_MAX)}`);
        if (item.note) lines.push('', hideSecrets(item.note));
        const rest = unlisted(item);
        if (item.problems.length || rest) {
            lines.push('');
            for (const problem of item.problems) lines.push(`- ${safe(problem.text)}${problem.page ? ` (p. ${problem.page})` : problem.tab ? ` (#${problem.tab})` : ''}`);
            if (rest) lines.push(`- … +${rest}`);
        }
    }
    for (const entry of review.cantRead) lines.push('', `## ✗ ${safe(entry.name, REVIEW_PATH_MAX)}`);
    return `${lines.join('\n')}\n`;
}

/** A card to show, or to update when it is already in the chat (by its review and its kind). */
export interface ReviewCardUpdate {
    card: ReviewCard;
    body: string;
}

/** What goes into the chat once the Brick's words are there. */
export interface ReviewDone {
    cards: ReviewCardUpdate[];
    /** The notes of each finished review, a file each. */
    notes?: string[];
}

interface Tracked {
    review: ReviewView;
    computer: boolean;
    progress: boolean;
    asked: boolean;
}

/** The review cards of ONE reply: which to show, and when. */
export class ReplyReviews {
    private reviews = new Map<string, Tracked>();

    /** `tappedStop`: whether the person tapped "Stop" on this review while the reply was going. */
    constructor(
        private readonly tappedStop: (review: ReviewView) => boolean = () => false,
        private readonly sourceOf: (review: ReviewView) => string | undefined = () => undefined,
    ) {}

    /** A review tool answered: the cards to send or update now. */
    heard(news: ReviewNews): ReviewCardUpdate[] {
        const { review } = news;
        let tracked = this.reviews.get(review.id);
        if (!tracked) {
            tracked = { review, computer: false, progress: false, asked: false };
            this.reviews.set(review.id, tracked);
        }
        // Two notes kept side by side can answer out of order: the one that has seen fewer files is the older one
        const stale = news.kind === 'note' && review.status === 'running' && tracked.review.status === 'running' && gone(review) < gone(tracked.review);
        if (!stale) tracked.review = review;
        tracked.computer = tracked.computer || news.computer === true;
        tracked.asked = tracked.asked || news.asked === true;
        // Tapped "Stop": the card already says so, and a note still on its way must not set it running again
        if (review.status === 'running' && this.tappedStop(review)) return [];
        // One card while it works, from the start: how far it is, with Stop
        if (news.kind === 'start' || news.kind === 'note') {
            if (tracked.review.status !== 'running') return [];
            tracked.progress = true;
            return [this.update(tracked.review, 'progress', tracked.computer)];
        }
        return [];
    }

    /**
     * Reviews with nothing left to read that were never ended (the model did not call finish): the record is closed before the cards are. A "Stop"
     * tapped after the last file changes nothing about that: Orbit holds the review as finished, and asking it again answers so. A review that read
     * no file at all is left as it was: there is nothing to call finished.
     */
    allRead(): string[] {
        return [...this.reviews.values()]
            .filter(({ review }) => review.status === 'running' && review.notYet.length === 0 && review.reviewed > 0)
            .map(({ review }) => review.id);
    }

    /**
     * The reply is over (or failed): `updates` leaves no card saying it is still working; `done` is what comes after the Brick's words, the card of a
     * finished review with its notes.
     */
    end(failed = false): { updates: ReviewCardUpdate[]; done?: ReviewDone } {
        const updates: ReviewCardUpdate[] = [];
        const cards: ReviewCardUpdate[] = [];
        const notes: string[] = [];
        for (const tracked of this.reviews.values()) {
            const why = this.tappedStop(tracked.review) ? 'you_stopped' : failed ? 'connection' : 'unfinished';
            const review: ReviewView = tracked.review.status === 'running' ? { ...tracked.review, status: 'stopped', stopReason: why } : tracked.review;
            // With no question card, a review that did not finish offers "Continue review" and "Report so far" itself
            // Nothing to continue or report when no file was read and none is left (every one of them can't be read)
            const more = review.notYet.length > 0 || review.reviewed > 0;
            if (tracked.progress) updates.push(this.update(review, 'progress', tracked.computer, review.status === 'stopped' && !tracked.asked && more));
            // A review Orbit holds as finished is shown as such even when the Brick's last words failed: the findings are not lost with them
            if (review.status === 'finished') {
                cards.push(this.update(review, 'finished', tracked.computer));
                notes.push(reviewNotesFile(review));
            }
        }
        this.reviews.clear();
        return { updates, ...(cards.length ? { done: { cards, ...(notes.length ? { notes } : {}) } } : {}) };
    }

    private update(review: ReviewView, kind: ReviewCardKind, computer = false, ask = false): ReviewCardUpdate {
        const card = reviewCardOf(review, kind, { computer, ask, source: this.sourceOf(review) });
        return { card, body: reviewCardBody(card) };
    }
}

/*
 * The taps on "Stop". The review is ended in Orbit as the tap arrives; a reply that may still be running learns it here, so it stops at its next
 * file and cannot begin the same review again. A mark holds for every request that came in BEFORE the tap, however long that reply runs and
 * whichever way it was started, and for none that came in after it: "Continue review" works at once, with nothing to clear.
 */
const STOP_MARK_MS = 60 * 60_000;
const stops = new Map<string, { moment: number; at: number }>();
const stopKey = (botId: string, userId: string, what: string): string => `${botId}|${userId}|${what}`;

let moments = 0;
/** A place in the order things came in (messages and taps), for telling which was first. */
export const reviewMoment = (): number => ++moments;

/** When the request that is being answered came in: read by the review tools and cards of that reply alone. */
const request = new AsyncLocalStorage<number>();
export const asReviewRequest = <T>(asked: number, run: () => T): T => request.run(asked, run);
/** Where the request being answered came in (0 outside a request). */
export const reviewAsked = (): number => request.getStore() ?? 0;

/** `what` is a review's id or its file's short id (`f12`). `moment`: when the tap came in. */
export function markReviewStopped(botId: string, userId: string, what: string[], moment = reviewMoment(), now = Date.now()): void {
    for (const [key, mark] of stops) if (now - mark.at > STOP_MARK_MS) stops.delete(key);
    for (const one of what) {
        const key = stopKey(botId, userId, one);
        // An older tap whose Orbit answer came late must not undo a newer one
        if ((stops.get(key)?.moment ?? 0) < moment) stops.set(key, { moment, at: now });
    }
}

/** Whether "Stop" was tapped after the request being answered came in (outside a request: whether it was tapped at all). */
export function reviewStopped(botId: string, userId: string, what: string, asked = request.getStore() ?? 0, now = Date.now()): boolean {
    const mark = stops.get(stopKey(botId, userId, what));
    return mark !== undefined && now - mark.at <= STOP_MARK_MS && mark.moment > asked;
}

/** Whether the person tapped a "Stop" in this Brick's chat between two places in the order: words from before it and words from after it are answered apart. */
export function reviewStoppedBetween(botId: string, userId: string, after: number, before: number): boolean {
    const prefix = stopKey(botId, userId, '');
    // Either way round: a message kept or read back late can be older than the one already waiting
    const [from, to] = after < before ? [after, before] : [before, after];
    for (const [key, mark] of stops) if (key.startsWith(prefix) && mark.moment > from && mark.moment < to) return true;
    return false;
}

export function clearReviewStops(botId: string, userId: string): void {
    const prefix = stopKey(botId, userId, '');
    for (const key of [...stops.keys()]) if (key.startsWith(prefix)) stops.delete(key);
}
