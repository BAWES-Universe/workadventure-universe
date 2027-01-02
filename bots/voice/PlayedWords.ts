/**
 * The words the bot has had said lately and about how far each got, from what the worker reports it played. The worker
 * does not know where each word falls, so a position is worked out from the share of the audio sent, and read generously.
 * Used to tell the bot's own voice heard back from what a person says, and to say the rest of a reply that was stopped.
 * Held in memory only, and only the last few.
 */
import { plainWords } from './UnsureAnswer';

const KEPT = 8;
/** Characters a voice says in a millisecond, while the length of the whole audio is not known: a slow and a usual one. */
const SLOW_PER_MS = 0.01;
const USUAL_PER_MS = 0.015;
/** What was played this long before the position counts as just heard. */
const ECHO_BACK_MS = 3000;
/** How far the position may be off either way: reports come every half second. */
const ECHO_SLACK_MS = 1500;
/** A line heard back begins while its reply is playing, or this soon after its audio is over. */
const ECHO_AFTER_MS = 500;
const ECHO_MIN_WORDS = 4;
/** The share of the heard words that have to be there, in order. */
const ECHO_SHARE = 0.8;
/** "Keep going" counts this long after the reply was stopped. */
export const KEEP_MS = 2 * 60_000;
const QUESTION = /[?؟]['"”’)\]_*]*\s*$/u;
/** A new phrase begins after one of these. */
const PHRASE_END = /[.!?؟…:;,،؛\n]+["'”’)\]]*\s+/gu;

interface Played {
    spaceName: string;
    segmentId: string;
    text: string;
    saidAt: number;
    playedMs: number;
    /** The length of the whole audio, once the provider is done. */
    totalMs?: number;
    overAt?: number;
    /** Stopped part-way, and when. */
    stoppedAt?: number;
    /** Heard to its end. */
    completed?: boolean;
}

export class PlayedWords {
    private readonly segments = new Map<string, Played>();

    constructor(private readonly now: () => number = () => Date.now()) {}

    said(spaceName: string, segmentId: string, text: string): void {
        this.segments.set(segmentId, { spaceName, segmentId, text, saidAt: this.now(), playedMs: 0 });
        for (const oldest of this.segments.keys()) {
            if (this.segments.size <= KEPT) break;
            this.segments.delete(oldest);
        }
    }

    progress(segmentId: string, playedMs: number, totalMs: number | undefined, finished: boolean, reason?: string): void {
        const segment = this.segments.get(segmentId);
        if (!segment) return;
        segment.playedMs = playedMs;
        // The total of a reply cut short is only what had been made by then, so it is taken while it plays, or at its end
        if (totalMs && (!finished || reason === 'completed')) segment.totalMs = totalMs;
        if (!finished) return;
        segment.overAt = this.now();
        if (playedMs > 0 && reason === 'completed') segment.completed = true;
        if (playedMs > 0 && (reason === 'barge_in' || reason === 'retract')) segment.stoppedAt = segment.overAt;
    }

    /** Whether the reply being said, or said last, ends in a question. */
    asks(spaceName: string): boolean {
        const last = [...this.segments.values()].filter((s) => s.spaceName === spaceName).at(-1);
        return !!last && QUESTION.test(last.text);
    }

    /**
     * Whether a heard line is the bot's own voice from just now: four words or more, closely as they were played, begun
     * (`beganAt`, Date time) while that reply played or just after. Never a reply that ends in a question: a choice is
     * answered with the bot's own words. With no known start, a line is not taken as an echo.
     */
    echo(spaceName: string, line: string, beganAt: number | undefined): boolean {
        const heard = plainWords(line);
        if (heard.length < ECHO_MIN_WORDS || beganAt === undefined) return false;
        return [...this.segments.values()].some((segment) => {
            if (segment.spaceName !== spaceName || segment.playedMs <= 0) return false;
            if (QUESTION.test(segment.text) || beganAt < segment.saidAt) return false;
            if (segment.overAt !== undefined && beganAt - segment.overAt > ECHO_AFTER_MS) return false;
            const { text, playedMs, totalMs } = segment;
            const perMs = totalMs ? text.length / totalMs : undefined;
            const from = Math.max(0, Math.floor((playedMs - ECHO_BACK_MS - ECHO_SLACK_MS) * (perMs ?? SLOW_PER_MS)));
            const to = Math.ceil((playedMs + ECHO_SLACK_MS) * (perMs ?? USUAL_PER_MS));
            // Whole words only, at both ends of the window
            const start = text.lastIndexOf(' ', from) + 1;
            const end = text.indexOf(' ', to);
            return closelyWithin(heard, plainWords(text.slice(start, end < 0 ? text.length : end)));
        });
    }

    /**
     * The rest of the reply that was stopped last, from the start of the phrase it had got to: only for KEEP_MS, and only
     * when it was begun after the last thing sent to the bot (`sentAt`). Not once something said after it was heard to its
     * end: the rest itself, or a later reply.
     */
    rest(spaceName: string, sentAt: number): { segmentId: string; rest: string } | undefined {
        const last = [...this.segments.values()].filter((s) => s.spaceName === spaceName && (s.stoppedAt !== undefined || s.completed)).at(-1);
        if (last?.stoppedAt === undefined || this.now() - last.stoppedAt > KEEP_MS || last.saidAt < sentAt) return undefined;
        const { text, playedMs, totalMs, segmentId } = last;
        // Read short of the position, so nothing is skipped: a phrase said twice is better than one lost
        const position = Math.floor(playedMs * (totalMs ? text.length / totalMs : SLOW_PER_MS));
        let from = 0;
        for (const end of text.matchAll(PHRASE_END)) {
            if (end.index + end[0].length >= position) break;
            from = end.index + end[0].length;
        }
        const rest = text.slice(from).trim();
        return rest ? { segmentId, rest } : undefined;
    }

    /** What is kept of a space the bot left. */
    forget(spaceName?: string): void {
        for (const [id, segment] of this.segments) if (spaceName === undefined || segment.spaceName === spaceName) this.segments.delete(id);
    }
}

/** Whether most of `heard` is in `played`, in the same order and close together. */
function closelyWithin(heard: readonly string[], played: readonly string[]): boolean {
    const needed = Math.ceil(heard.length * ECHO_SHARE);
    const span = Math.ceil(heard.length * 1.3);
    for (let start = 0; start + needed <= played.length; start++) {
        if (inOrder(heard, played.slice(start, start + span)) >= needed) return true;
    }
    return false;
}

/** The most words the two have in the same order. */
function inOrder(a: readonly string[], b: readonly string[]): number {
    const row = new Array<number>(b.length + 1).fill(0);
    for (const word of a) {
        let diagonal = 0;
        for (let i = 1; i <= b.length; i++) {
            const above = row[i];
            row[i] = word === b[i - 1] ? diagonal + 1 : Math.max(row[i], row[i - 1]);
            diagonal = above;
        }
    }
    return row[b.length];
}
