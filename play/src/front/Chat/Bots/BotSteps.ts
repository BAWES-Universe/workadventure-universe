import type { ArtifactKind } from "../../Artifacts/artifactCard";
import { botIdFromChatId } from "./BotChatStatus";

/**
 * The steps line of a bot's reply (#1545): one notice per reply that the bot server updates while the bot uses its
 * tools, carried in its `universe.steps` field. Drawn as a quiet line, not a bubble.
 */
/** unknown: the call went out and no answer came back, so it may have run (#1692). waiting: a card waits for the person's OK (#2061). */
export type BotStepState = "running" | "done" | "failed" | "unknown" | "waiting";

/** One labelled line of what a step sent or got back (#2061). */
export interface BotStepLine {
    label?: string;
    text: string;
}

export interface BotStep {
    /** While it runs, e.g. "Reading workadventu.re". */
    doing: string;
    /** Once it ran, e.g. "Read a page". */
    done: string;
    /** What it is about: a prompt, search, link or title. */
    detail?: string;
    state: BotStepState;
    /** The same call about the same thing ran earlier in this reply. */
    again: boolean;
    /** Why it didn't work. */
    note?: string;
    /** What it is about, for the working emoji beside the bot's Woka (#1667). */
    kind?: BotStepKind;
    /** How long it took, in seconds (#2061). */
    secs?: number;
    /** What it sent and got back, only in a direct message (#2061). */
    shows?: BotStepLine[];
}

export type BotStepKind = "read" | "search" | "write";
const STEP_KINDS = ["read", "search", "write"];

export interface BotSteps {
    /** working: steps run. done: the answer came. stopped: the reply failed part-way. */
    state: "working" | "done" | "stopped";
    /** What runs now while working, the summary once done. */
    line: string;
    /** When the first step started (the bot server's clock), for the clock while working. */
    startedAt: number;
    /** Once the reply is over: how long the steps took in all, in seconds (#2061). */
    took?: number;
    steps: BotStep[];
    /** While working: the model is thinking, or has said nothing for a while (#2346). `since` is the bot server's clock. */
    now?: { what: "thinking" | "working"; since: number };
    /** A file written in parts, and how far it has got. */
    build?: BotBuild;
    /** An artifact is being made or changed in one piece right now. */
    making?: "new" | "change";
    /** How long the model thought in this reply, in seconds. */
    thought?: number;
    /** The person who asked stopped the reply. */
    byPerson?: boolean;
    /** Whose reply it is: their room user id in a bubble, their chat id in a direct message. */
    askedBy?: number | string;
    /** The reply this line belongs to: Stop names it. */
    replyId?: string;
}

export interface BotBuild {
    /** The same for every reply that works on this file, so a newer card takes an older one's place. */
    id: string;
    title: string;
    kind?: ArtifactKind;
    done: number;
    total: number;
    /** done: saved, and its own card follows. */
    state: "building" | "unfinished" | "done";
}

const STATES = ["working", "done", "stopped"];
const WAITS = ["thinking", "working"];
const BUILD_STATES = ["building", "unfinished", "done"];
const ARTIFACT_KINDS = ["app", "page", "markdown", "svg"];
/** A file has at most this many parts; a larger number is not one the bot server writes. */
const PARTS_MAX = 1000;
const STEP_STATES = ["running", "done", "failed", "unknown", "waiting"];
/** A step opens to at most this many lines. */
const SHOWS_MAX = 8;
/** Each text is one short line from the bot server; a longer one is cut so it can't stretch the chat. */
const TEXT_MAX = 200;

/** The steps a bot's notice carries, or undefined when it is anything else, or not sent by a bot. */
export function readBotSteps(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): BotSteps | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseBotSteps(content["universe.steps"]);
}

export function parseBotSteps(value: unknown): BotSteps | undefined {
    if (!value || typeof value !== "object") return undefined;
    const field = value as Record<string, unknown>;
    if (field.v !== 1 || !STATES.includes(field.state as string) || !Array.isArray(field.steps)) return undefined;
    const line = text(field.line);
    if (line === undefined) return undefined;
    const steps: BotStep[] = [];
    for (const raw of field.steps) {
        if (!raw || typeof raw !== "object") continue;
        const step = raw as Record<string, unknown>;
        const doing = text(step.doing);
        const done = text(step.done);
        if (!doing || !done || !STEP_STATES.includes(step.state as string)) continue;
        steps.push({
            doing,
            done,
            detail: text(step.detail) || undefined,
            state: step.state as BotStepState,
            again: step.again === true,
            note: text(step.note) || undefined,
            kind: STEP_KINDS.includes(step.kind as string) ? (step.kind as BotStepKind) : undefined,
            secs: fromMs(step.ms) ?? seconds(step.secs),
            shows: lines(step.shows),
        });
    }
    return {
        state: field.state as BotSteps["state"],
        line,
        startedAt: typeof field.startedAt === "number" && Number.isFinite(field.startedAt) ? field.startedAt : 0,
        took: fromMs(field.tookMs) ?? seconds(field.took),
        steps,
        now: waitOf(field.now),
        build: buildOf(field.build),
        making: field.making === "new" || field.making === "change" ? field.making : undefined,
        thought: fromMs(field.thoughtMs),
        byPerson: field.byPerson === true || undefined,
        askedBy: typeof field.askedBy === "number" || typeof field.askedBy === "string" ? field.askedBy : undefined,
        replyId: typeof field.replyId === "string" && /^[\w-]{1,64}$/.test(field.replyId) ? field.replyId : undefined,
    };
}

function waitOf(value: unknown): BotSteps["now"] {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    if (!WAITS.includes(raw.what as string) || typeof raw.since !== "number" || !Number.isFinite(raw.since))
        return undefined;
    return { what: raw.what as "thinking" | "working", since: raw.since };
}

function buildOf(value: unknown): BotBuild | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    const id = text(raw.id);
    const title = text(raw.title);
    const done = parts(raw.done);
    const total = parts(raw.total);
    if (!id || !title || done === undefined || total === undefined || !BUILD_STATES.includes(raw.state as string))
        return undefined;
    return {
        id,
        title,
        kind: ARTIFACT_KINDS.includes(raw.kind as string) ? (raw.kind as ArtifactKind) : undefined,
        done: Math.min(done, total),
        total,
        state: raw.state as BotBuild["state"],
    };
}

function parts(value: unknown): number | undefined {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= PARTS_MAX ? value : undefined;
}

/**
 * What the bot is busy with while its steps line works, for the emoji beside its Woka (#1667): the newest step that
 * still runs, else writing the answer. Nothing once the line is done or stopped.
 */
export function workKindOf(steps: BotSteps): BotStepKind | undefined {
    // Thinking is not writing: the Woka shows nothing for it
    if (steps.state !== "working" || steps.now?.what === "thinking") return undefined;
    return currentStep(steps)?.kind ?? "write";
}

/**
 * What a steps line says about how this reply went, for the Brick's tile (Living Bricks): a failed or unknown step, or a
 * reply that stopped part-way, is `failed`. A step waiting for the person's OK is `waiting`. `allOk` needs the line to be
 * done, with at least one step, every step done and none of the rest, so a reply with no steps never counts as a success.
 */
export interface StepSignals {
    hadWork: boolean;
    failed: boolean;
    waiting: boolean;
    allOk: boolean;
}

export function stepSignals(steps: BotSteps): StepSignals {
    const list = steps.steps;
    // A reply the person stopped themselves did not fail
    const failed =
        (steps.state === "stopped" && !steps.byPerson) ||
        list.some((step) => step.state === "failed" || step.state === "unknown");
    const waiting = list.some((step) => step.state === "waiting");
    const allOk = !failed && steps.state === "done" && list.length > 0 && list.every((step) => step.state === "done");
    return { hadWork: list.length > 0, failed, waiting, allOk };
}

/** What a step shows under its words: why it didn't work or may have run, else what it was about. */
export function stepMore(step: BotStep): string | undefined {
    if ((step.state === "failed" || step.state === "unknown" || step.state === "waiting") && step.note)
        return step.note;
    return step.detail;
}

/**
 * The step the line names while it works: the newest that still runs. Once every call has finished there is none (the
 * line says the answer is being written, and the finished calls are listed under it), so no finished call's detail
 * is shown under it (#1723).
 */
export function currentStep(steps: BotSteps): BotStep | undefined {
    return [...steps.steps].reverse().find((step) => step.state === "running");
}

/**
 * A line still "working" this long after it started is not working any more: the longest single step is 10 minutes, so an hour
 * means the bot server never said how it ended (a stale copy kept in the chat's cache, or a reply cut off). It shows as stopped.
 */
export const STEPS_STALE_AFTER_MS = 60 * 60 * 1000;

/**
 * The line as it should be drawn at `nowMs`: a working line that began over an hour ago reads as stopped, with a summary of
 * what finished, so no clock counts on and nothing spins. `stale` says it was changed, so the game shows it quietly (grey, not red).
 */
export function stoppedIfStale(steps: BotSteps, nowMs: number): { steps: BotSteps; stale: boolean } {
    if (steps.state !== "working" || steps.startedAt <= 0 || nowMs - steps.startedAt <= STEPS_STALE_AFTER_MS) {
        return { steps, stale: false };
    }
    const finished = [...new Set(steps.steps.filter((step) => step.state === "done").map((step) => step.done))];
    const build: BotBuild | undefined =
        steps.build?.state === "building" ? { ...steps.build, state: "unfinished" } : steps.build;
    return {
        steps: {
            ...steps,
            state: "stopped",
            line: finished.join(" · "),
            now: undefined,
            making: undefined,
            build,
        },
        stale: true,
    };
}

/** How long until a working line goes stale (for a timer that clears what it drives), or undefined when it is not working or has no start. */
export function msUntilStale(steps: BotSteps, nowMs: number): number | undefined {
    if (steps.state !== "working" || steps.startedAt <= 0) return undefined;
    return Math.max(0, steps.startedAt + STEPS_STALE_AFTER_MS - nowMs) + 1;
}

/** "1:05" for 65 seconds, "12:03" for longer; the clock beside a working line. */
export function stepsClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "1.3s" under ten seconds, "42s" under a minute, "1m 5s" beyond (#2061). */
export function tookWords(secs: number): string {
    if (secs < 10) return `${Math.round(secs * 10) / 10}s`;
    const whole = Math.round(secs);
    return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

/**
 * Seconds from the whole milliseconds the bot server sends (`ms`, `tookMs`). Matrix refuses a number with a fraction in an
 * event, so the bot server never sends seconds with tenths; lines sent before that carry `secs` and `took`, read as before.
 */
function fromMs(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? seconds(value / 1000) : undefined;
}

function seconds(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 86_400 ? value : undefined;
}

function lines(value: unknown): BotStepLine[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const out: BotStepLine[] = [];
    for (const raw of value.slice(0, SHOWS_MAX)) {
        if (!raw || typeof raw !== "object") continue;
        const shown = text((raw as Record<string, unknown>).text);
        if (!shown) continue;
        const label = text((raw as Record<string, unknown>).label);
        out.push(label ? { label, text: shown } : { text: shown });
    }
    return out.length ? out : undefined;
}

function text(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    return value.trim().slice(0, TEXT_MAX);
}
