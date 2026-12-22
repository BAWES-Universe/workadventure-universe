import { get, writable, type Readable } from "svelte/store";
import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { ITEM_KINDS, sayNext, type ItemKind } from "./BrickGoals";

/**
 * "Everything Brick did" (game #2002, mock t-5-closed): every run a Brick made by itself for its owner, newest first,
 * failed runs and quiet checks included, with each result a tap away. Orbit
 * keeps the runs and pages them; this reads a page at a time and puts each run into words.
 */

export type RunState = "claimed" | "done" | "failed" | "dropped";
export type RunOutcome = "quiet" | "spoke" | "waiting";

export interface DidRun {
    runId: string;
    itemId: string;
    /** Only a chosen title may head a row. Older runs have no title. */
    title: string | null;
    /** Full instructions are only shown in the expanded row. */
    words: string;
    kind: ItemKind;
    /** When it ran: the end of the run, or when it was due while it has not ended. */
    at: number;
    state: RunState;
    outcome: RunOutcome | null;
    /** The report or failure reason may span several paragraphs. */
    result: string | null;
    /** What the run's message was, in a few words ("Sent you today's plan"), when it was kept. */
    headline: string | null;
    /** Run now: the person asked for this run; the clock did not set it off. */
    manual: boolean;
    /** It ran after it was due (after an outage), and when it was due. */
    late: boolean;
    dueAt: number | null;
    /** The message in the Brick's chat this run sent, or the one that told the person it failed. */
    eventId: string | null;
    /** The person was told in their chat that it failed. */
    told: boolean;
}

const STATES: readonly RunState[] = ["claimed", "done", "failed", "dropped"];
const OUTCOMES: readonly RunOutcome[] = ["quiet", "spoke", "waiting"];

const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const time = (value: unknown): number | null => {
    if (typeof value !== "string") return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
};

function readRun(value: unknown): DidRun | null {
    if (typeof value !== "object" || value === null) return null;
    const one = value as Record<string, unknown>;
    const runId = text(one.runId);
    const state = STATES.find((known) => known === one.state);
    const at = time(one.finishedAt) ?? time(one.dueAt);
    if (!runId || !state || at === null) return null;
    const kind = ITEM_KINDS.find((known) => known === one.kind) ?? "reminder";
    const outcome = OUTCOMES.find((known) => known === one.outcome) ?? null;
    // A failed run says why in `error`; the others say what came of it in `result`
    const result = state === "failed" ? text(one.error) ?? text(one.result) : text(one.result);
    return {
        runId,
        itemId: text(one.itemId) ?? "",
        title: text(one.title),
        words: text(one.words) ?? "",
        kind,
        at,
        state,
        outcome,
        result,
        headline: text(one.headline),
        manual: one.manual === true,
        late: one.late === true,
        dueAt: time(one.dueAt),
        eventId: text(one.eventId),
        told: one.told === true,
    };
}

/** One page as Orbit sends it: the runs it can read, and the cursor for the next page (null at the end). */
export function parseDidPage(value: unknown): { runs: DidRun[]; next: string | null } {
    const page = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    const runs = Array.isArray(page.runs) ? page.runs.flatMap((one) => readRun(one) ?? []) : [];
    return { runs, next: text(page.next) };
}

const clockOf = (ms: number, locale?: string): string =>
    new Date(ms).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });

/** A reason short enough to stand in a row's line; a longer one is read in the report. */
const SHORT_WHY = 80;

/** The day a row sits under: "Today", "Yesterday", or "Tue 10 Nov". */
export function sayRunDay(run: DidRun, now: number, ll: TranslationFunctions, locale?: string): string {
    const g = ll.chat.brick.goals;
    const day = (ms: number) => {
        const date = new Date(ms);
        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    };
    const ago = Math.round((day(now) - day(run.at)) / 86_400_000);
    if (ago === 0) return g.didToday();
    if (ago === 1) return g.didYesterday();
    const date = new Date(run.at);
    const weekday = date.toLocaleDateString(locale, { weekday: "short" });
    const rest = date.toLocaleDateString(locale?.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "short",
        ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
    });
    return `${weekday} ${rest}`;
}

/** A row's line, under its day: when it ran, and how it ended. */
export function sayRun(run: DidRun, now: number, ll: TranslationFunctions, locale?: string): string {
    const g = ll.chat.brick.goals;
    let what: string;
    if (run.state === "failed") {
        const why = (run.result ?? "").replace(/[.。]+$/, "");
        what = why && why.length <= SHORT_WHY && !why.includes("\n") ? g.runFailedWhy({ why }) : g.runFailed();
        if (run.told) what = `${what}. ${g.runTold()}`;
    } else if (run.state === "claimed") what = g.runRunning();
    else if (run.state === "dropped") what = g.runSkipped();
    else if (run.outcome === "spoke") what = run.kind === "reminder" ? g.runReminded() : run.headline ?? g.runSpoke();
    else if (run.outcome === "waiting") what = g.runWaiting();
    else what = run.outcome !== "quiet" && run.result ? g.done() : g.runQuiet();
    let late = "";
    if (run.late && run.dueAt !== null) {
        const sameDay = new Date(run.dueAt).toDateString() === new Date(run.at).toDateString();
        late = g.runLate({ when: sameDay ? clockOf(run.dueAt, locale) : sayNext(run.dueAt, now, ll, locale) });
    }
    const time = clockOf(run.at, locale);
    return [time, late, run.manual ? g.runAsked() : "", what].filter((bit) => bit !== "").join(" · ");
}

export type DidState = "loading" | "ready" | "failed";

export interface BrickDidList {
    runs: Readable<DidRun[]>;
    state: Readable<DidState>;
    /** Whether Orbit has older runs than the ones shown. */
    more: Readable<boolean>;
    /** Whether the next page is being read. */
    loadingMore: Readable<boolean>;
    /** Reads the newest page. A list that shows stays while it is read again. */
    load(): Promise<void>;
    /** Reads the page after the last one shown and adds it. A failed read leaves what shows as it is and says so. */
    loadMore(): Promise<boolean>;
}

/** One Brick's runs. A read that fails says so; it never shows a list it did not read. */
export function brickDidList(brickId: string): BrickDidList {
    const runs = writable<DidRun[]>([]);
    const state = writable<DidState>("loading");
    const more = writable(false);
    const loadingMore = writable(false);
    let next: string | null = null;
    const keepNext = (cursor: string | null) => {
        next = cursor;
        more.set(cursor !== null);
    };
    // Only the latest first-page read shows, and a page asked for before it never lands after it
    let reads = 0;
    return {
        runs: { subscribe: runs.subscribe },
        state: { subscribe: state.subscribe },
        more: { subscribe: more.subscribe },
        loadingMore: { subscribe: loadingMore.subscribe },
        async load() {
            const mine = ++reads;
            if (get(state) !== "ready") state.set("loading");
            try {
                const page = parseDidPage(await botApiService.getBrickDid(brickId));
                if (mine !== reads) return;
                runs.set(page.runs);
                keepNext(page.next);
                state.set("ready");
            } catch (error) {
                console.warn("Could not read what a Brick did", error);
                if (mine === reads && get(state) !== "ready") state.set("failed");
            }
        },
        async loadMore() {
            const after = next;
            if (after === null || get(loadingMore)) return true;
            const mine = reads;
            loadingMore.set(true);
            try {
                const page = parseDidPage(await botApiService.getBrickDid(brickId, after));
                if (mine !== reads) return true;
                const seen = new Set(get(runs).map((one) => one.runId));
                runs.update((shown) => [...shown, ...page.runs.filter((one) => !seen.has(one.runId))]);
                keepNext(page.next);
                return true;
            } catch (error) {
                console.warn("Could not read more of what a Brick did", error);
                return false;
            } finally {
                loadingMore.set(false);
            }
        },
    };
}
