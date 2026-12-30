/**
 * The cards of a long review of one chat file (file reading, step 8; mock "File handoff", approved 6 Dec 2026, and its redraw approved
 * 25 Dec 2026): how far it got (with Stop), and the finished review with how many files are fine, how many need a look and each one's place.
 *
 * They sit beside the reply cards (`ReplyCards`) and follow the same rules: written by the bot server only, one version, read strictly, every
 * field one line of plain text, anything odd shows as the message's plain words instead. Unlike a reply card, which is fixed when sent, a review
 * card is a notice the bot server updates in place while it works, as the steps line is (`universe.steps`). Every number and name in it comes from
 * Orbit's record of the review, never from the model's words.
 */

/** The field of a bot's notice that carries a review card. */
export const REVIEW_CARD_FIELD = "universe.review";
/** The event a tap on "Stop" sends: the review and the card it was tapped on, never any words. */
export const REVIEW_STOP_EVENT = "universe.review.stop";
/** Marks the notes file of a finished review: it is part of the same answer, so it rings nobody on its own. */
export const REVIEW_NOTES_FIELD = "universe.review.notes";
export const REVIEW_CARD_VERSION = 1;

/** `progress`: how far the review is (gone from view once it is finished). `finished`: what it found. */
export type ReviewCardKind = "progress" | "finished";
export type ReviewCardState = "running" | "finished" | "stopped";
export type ReviewCantReadReason = "locked" | "old_format" | "too_big" | "damaged" | "other";
export type ReviewStopReason =
    | "you_stopped"
    | "allowance"
    | "connection"
    | "no_progress"
    | "unfinished"
    | "file_changed";

/*
 * Bounds, so a card always fits one chat event (Matrix: 65,536 bytes).
 */
/** Problems listed on the finished card: 25, the number of fields a Discord embed takes. The rest are in the notes file. */
export const REVIEW_PROBLEMS_MAX = 25;
/** Files named in "Not checked" / "Can't read here": 8, one carousel's worth (OpenAI Apps SDK UI guidelines: 3 to 8 items). */
export const REVIEW_CANT_READ_MAX = 8;
/** Files named in "Not yet": 4, then "and N more", as the mock shortens its list. */
export const REVIEW_NOT_YET_MAX = 4;
/** A file name, and a problem in words: 150 characters (Slack header). */
export const REVIEW_TEXT_MAX = 150;
/** A file's path inside an archive: 255, the longest name the review record keeps. */
export const REVIEW_PATH_MAX = 255;
/**
 * The most bytes a card and its plain words may take as written into an event: Matrix's 65,536 less room for the event's own envelope.
 * The limits above are in characters, so long names in a script of three bytes a character can pass it: listed problems are then left to the notes file.
 */
export const REVIEW_CARD_BYTES_MAX = 56_000;

export interface ReviewProblemLine {
    /** The file's name as it is shown (no folders). */
    file: string;
    /** The file's name as the review lists it, to open it inside the archive. */
    path: string;
    text: string;
    /** A page of a PDF, counted from 1. */
    page?: number;
    /** A tab of a spreadsheet, counted from 1. */
    tab?: number;
    /** Read on the Brick's computer. */
    onComputer?: true;
}

export interface ReviewCard {
    v: typeof REVIEW_CARD_VERSION;
    card: ReviewCardKind;
    review: string;
    /** The file being reviewed, as the person sent it. `archive`: the files are inside it. */
    file: { name: string; bytes: number; archive: boolean; eventId?: string };
    state: ReviewCardState;
    found: number;
    readHere: number;
    reviewed: number;
    /** The file the review is on now. */
    now?: string;
    cantRead: { name: string; reason: ReviewCantReadReason }[];
    cantReadMore: number;
    /** Files gone through that have at least one problem: the others gone through are fine. */
    flagged: number;
    /** Problems found so far. */
    toLook: number;
    notYet: string[];
    notYetMore: number;
    problems: ReviewProblemLine[];
    problemsMore: number;
    /** Problems the review only counted: no words were kept, so they are in neither the list nor the notes. */
    problemsCounted?: number;
    stopReason?: ReviewStopReason;
    /** The card itself offers "Continue review" and "Report so far" (no question card was shown for it). */
    ask?: true;
    /** The Brick has a computer, so an old format can be tried there. */
    computer?: true;
    /** No words of the Brick's come with this card, so the app tells the person about it as it would about a message. */
    alone?: true;
    /** When the bot server wrote this card (ms). */
    at?: number;
}

const KINDS: readonly string[] = ["progress", "finished"];
const STATES: readonly string[] = ["running", "finished", "stopped"];
const REASONS: readonly string[] = ["locked", "old_format", "too_big", "damaged", "other"];
const STOPS: readonly string[] = [
    "you_stopped",
    "allowance",
    "connection",
    "no_progress",
    "unfinished",
    "file_changed",
];

// Controls, line breaks, bidirectional marks, zero width space, soft hyphen, word joiner block, byte order mark and the tag block
/* eslint-disable no-control-regex */
const HIDDEN =
    /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu;
/* eslint-enable no-control-regex */

/** One line of plain text, cut at a whole character. */
export function reviewLine(value: string, max: number = REVIEW_TEXT_MAX): string {
    const line = value.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
    const characters = Array.from(line);
    return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : line;
}

type Rec = Record<string, unknown>;

const record = (value: unknown): Rec | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;
const count = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : undefined;
const words = (value: unknown, max: number = REVIEW_TEXT_MAX): string | undefined => {
    if (typeof value !== "string" || value.length > max * 4) return undefined;
    return reviewLine(value, max) || undefined;
};
const place = (value: unknown): number | undefined => {
    const n = count(value);
    return n && n >= 1 ? n : undefined;
};

function list<T>(value: unknown, max: number, read: (entry: unknown) => T | undefined): T[] | undefined {
    if (!Array.isArray(value) || value.length > max) return undefined;
    const out: T[] = [];
    for (const entry of value) {
        const item = read(entry);
        if (item === undefined) return undefined;
        out.push(item);
    }
    return out;
}

/** A review card as it came in a message, or undefined when anything about it is not as written above. */
export function parseReviewCard(value: unknown): ReviewCard | undefined {
    const field = record(value);
    const file = record(field?.file);
    if (!field || !file || field.v !== REVIEW_CARD_VERSION) return undefined;
    const name = words(file.name);
    const bytes =
        typeof file.bytes === "number" && Number.isInteger(file.bytes) && file.bytes >= 0 ? file.bytes : undefined;
    const review = typeof field.review === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(field.review) ? field.review : "";
    const found = count(field.found);
    const readHere = count(field.readHere);
    const reviewed = count(field.reviewed);
    const flagged = count(field.flagged);
    const toLook = count(field.toLook);
    const cantReadMore = count(field.cantReadMore);
    const notYetMore = count(field.notYetMore);
    const problemsMore = count(field.problemsMore);
    const problemsCounted = count(field.problemsCounted);
    const cantRead = list(field.cantRead, REVIEW_CANT_READ_MAX, (entry) => {
        const row = record(entry);
        const rowName = words(row?.name);
        return rowName && REASONS.includes(row?.reason as string)
            ? { name: rowName, reason: row?.reason as ReviewCantReadReason }
            : undefined;
    });
    const notYet = list(field.notYet, REVIEW_NOT_YET_MAX, (entry) => words(entry));
    const problems = list(field.problems, REVIEW_PROBLEMS_MAX, (entry): ReviewProblemLine | undefined => {
        const row = record(entry);
        const rowFile = words(row?.file);
        const path = words(row?.path, REVIEW_PATH_MAX);
        const text = words(row?.text);
        if (!row || !rowFile || !path || !text) return undefined;
        const page = place(row.page);
        const tab = place(row.tab);
        return {
            file: rowFile,
            path,
            text,
            ...(page ? { page } : {}),
            ...(tab ? { tab } : {}),
            ...(row.onComputer === true ? { onComputer: true as const } : {}),
        };
    });
    if (
        !name ||
        bytes === undefined ||
        !review ||
        !KINDS.includes(field.card as string) ||
        !STATES.includes(field.state as string) ||
        found === undefined ||
        readHere === undefined ||
        reviewed === undefined ||
        flagged === undefined ||
        toLook === undefined ||
        cantReadMore === undefined ||
        notYetMore === undefined ||
        problemsMore === undefined ||
        !cantRead ||
        !notYet ||
        !problems
    ) {
        return undefined;
    }
    const now = words(field.now);
    return {
        v: REVIEW_CARD_VERSION,
        card: field.card as ReviewCardKind,
        review,
        file: {
            name,
            bytes,
            archive: file.archive === true,
            // A chat message's id, or nothing
            ...(typeof file.eventId === "string" && /^\$[^\s]{1,254}$/.test(file.eventId)
                ? { eventId: file.eventId }
                : {}),
        },
        state: field.state as ReviewCardState,
        found,
        readHere,
        reviewed,
        ...(now ? { now } : {}),
        cantRead,
        cantReadMore,
        flagged,
        toLook,
        notYet,
        notYetMore,
        problems,
        problemsMore,
        ...(problemsCounted ? { problemsCounted } : {}),
        ...(STOPS.includes(field.stopReason as string) ? { stopReason: field.stopReason as ReviewStopReason } : {}),
        ...(field.ask === true ? { ask: true as const } : {}),
        ...(field.computer === true ? { computer: true as const } : {}),
        ...(field.alone === true ? { alone: true as const } : {}),
        ...(typeof field.at === "number" && Number.isFinite(field.at) && field.at > 0 ? { at: field.at } : {}),
    };
}

export interface ReviewStopContent {
    v: typeof REVIEW_CARD_VERSION;
    review: string;
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
}

export function reviewStopContent(review: string, cardEventId: string): ReviewStopContent {
    return { v: REVIEW_CARD_VERSION, review, "m.relates_to": { rel_type: "m.reference", event_id: cardEventId } };
}

/** A Stop tap as the bot server takes it: the review and the card, or undefined. */
export function parseReviewStop(value: unknown): { review: string; cardEventId?: string } | undefined {
    const content = record(value);
    if (!content || content.v !== REVIEW_CARD_VERSION) return undefined;
    const review =
        typeof content.review === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(content.review) ? content.review : "";
    if (!review) return undefined;
    const relation = record(content["m.relates_to"]);
    const cardEventId =
        relation?.rel_type === "m.reference" && typeof relation.event_id === "string" && relation.event_id.length <= 255
            ? relation.event_id
            : undefined;
    return { review, ...(cardEventId ? { cardEventId } : {}) };
}
