/**
 * What Orbit says of a long review (file reading, step 8), read strictly: a record that is not exactly this shape is not believed. The numbers are told apart on purpose:
 * `found` (files in it), `readHere` (the ones the chat can read), `reviewed` (the ones really gone through).
 */
export const UNREADABLE_REASONS = ['locked', 'old_format', 'too_big', 'damaged', 'other'] as const;
export type UnreadableReason = (typeof UNREADABLE_REASONS)[number];
export const STOP_REASONS = ['you_stopped', 'allowance', 'connection', 'no_progress', 'unfinished', 'file_changed'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** One problem found in a file, and where it is when the Brick knows: a page of a PDF or a tab of a spreadsheet, counted from 1. */
export interface ReviewProblem {
    text: string;
    page: number | null;
    tab: number | null;
    onComputer: boolean;
}

export interface ReviewItemView {
    name: string;
    state: 'pending' | 'reviewed' | 'unreadable';
    reason: UnreadableReason | null;
    note: string | null;
    findings: number;
    /** Empty from an Orbit that keeps none. */
    problems: ReviewProblem[];
}

export interface ReviewView {
    id: string;
    title: string;
    file: { ref: string; name: string; bytes: number };
    status: 'running' | 'finished' | 'stopped';
    stopReason: StopReason | null;
    found: number;
    readHere: number;
    reviewed: number;
    notYet: string[];
    cantRead: Array<{ name: string; reason: UnreadableReason }>;
    findings: number;
    items: ReviewItemView[];
}

/** Orbit's answer to a call about a review: the review, or a reason in one word (`unavailable` when Orbit could not be asked: nothing is known). */
export type ReviewAnswer = { ok: true; review: ReviewView; resumed?: boolean; skippedAlreadyReviewed?: number; file?: 'same' | 'changed' } | { ok: false; reason: string };

/** The longest note kept for one file: what `keep_review_note` takes and what a review read back holds (the same number, so a note is never cut on the way back). */
export const NOTE_MAX = 4800;
/** The most problems kept for one file, and the longest one (Orbit's bounds: a Discord embed's 25 fields, a Slack header's 150 characters). */
export const PROBLEMS_PER_FILE = 25;
export const PROBLEM_CHARS = 150;

const isString = (value: unknown, max = 1024): value is string => typeof value === 'string' && value.length <= max;
const placeOf = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000 ? value : null);

function problemsOf(value: unknown): ReviewProblem[] {
    if (!Array.isArray(value)) return [];
    return value.slice(0, PROBLEMS_PER_FILE).flatMap((raw: unknown) => {
        const row = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
        if (!row || !isString(row.text, 600) || !row.text) return [];
        return [{ text: row.text, page: placeOf(row.page), tab: placeOf(row.tab), onComputer: row.onComputer === true }];
    });
}
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000;

export function reviewViewOf(raw: unknown): ReviewView | null {
    if (!raw || typeof raw !== 'object') return null;
    const row = raw as Record<string, unknown>;
    const file = row.file as Record<string, unknown> | undefined;
    if (!isString(row.id, 64) || !isString(row.title, 200) || !file || !isString(file.ref, 16) || !isString(file.name, 300) || !(typeof file.bytes === 'number' && Number.isInteger(file.bytes) && file.bytes >= 0 && file.bytes <= 2_147_483_647)) return null;
    if (row.status !== 'running' && row.status !== 'finished' && row.status !== 'stopped') return null;
    if (!isCount(row.found) || !isCount(row.readHere) || !isCount(row.reviewed) || !isCount(row.findings)) return null;
    if (!Array.isArray(row.items) || row.items.length > 1000) return null;
    const items: ReviewItemView[] = [];
    for (const entry of row.items) {
        if (!entry || typeof entry !== 'object') return null;
        const item = entry as Record<string, unknown>;
        if (!isString(item.name, 300) || (item.state !== 'pending' && item.state !== 'reviewed' && item.state !== 'unreadable') || !isCount(item.findings)) return null;
        const reason = (UNREADABLE_REASONS as readonly string[]).includes(String(item.reason)) ? (item.reason as UnreadableReason) : null;
        items.push({ name: item.name, state: item.state, reason: item.state === 'unreadable' ? (reason ?? 'other') : null, note: typeof item.note === 'string' ? item.note.slice(0, NOTE_MAX) : null, findings: item.findings, problems: problemsOf(item.problems) });
    }
    const names = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => isString(v, 300)) ? (value as string[]) : null);
    const notYet = names(row.notYet);
    if (!notYet) return null;
    const cantRead = Array.isArray(row.cantRead) ? row.cantRead.flatMap((c: unknown) => (c && typeof c === 'object' && isString((c as Record<string, unknown>).name, 300) ? [{ name: (c as { name: string }).name, reason: ((UNREADABLE_REASONS as readonly string[]).includes(String((c as Record<string, unknown>).reason)) ? (c as { reason: UnreadableReason }).reason : 'other') as UnreadableReason }] : [])) : [];
    return {
        id: row.id,
        title: row.title,
        file: { ref: file.ref, name: file.name, bytes: file.bytes },
        status: row.status,
        stopReason: (STOP_REASONS as readonly string[]).includes(String(row.stopReason)) ? (row.stopReason as StopReason) : null,
        found: row.found,
        readHere: row.readHere,
        reviewed: row.reviewed,
        notYet,
        cantRead,
        findings: row.findings,
        items,
    };
}

/** Orbit's JSON, as an answer: a review, or `{ ok: false, reason }`. Anything else (an Orbit that is down or older) is "unavailable": nothing about the review is known. */
export function reviewAnswerOf(status: number, data: unknown): ReviewAnswer {
    if (!data || typeof data !== 'object') return { ok: false, reason: 'unavailable' };
    const row = data as Record<string, unknown>;
    if (row.ok === true) {
        const review = reviewViewOf(row.review);
        if (!review) return { ok: false, reason: 'unavailable' };
        return {
            ok: true,
            review,
            ...(typeof row.resumed === 'boolean' ? { resumed: row.resumed } : {}),
            ...(isCount(row.skippedAlreadyReviewed) ? { skippedAlreadyReviewed: row.skippedAlreadyReviewed } : {}),
            ...(row.file === 'same' || row.file === 'changed' ? { file: row.file } : {}),
        };
    }
    if (row.ok === false && typeof row.reason === 'string' && /^[a-z_]{1,24}$/.test(row.reason) && status >= 400 && status < 500) return { ok: false, reason: row.reason };
    // The route's own refusal of a body it does not take
    if (status === 400 && typeof row.error === 'string') return { ok: false, reason: 'bad_input' };
    return { ok: false, reason: 'unavailable' };
}
