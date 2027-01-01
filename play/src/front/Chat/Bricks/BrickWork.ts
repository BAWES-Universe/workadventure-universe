import { botIdFromChatId } from "../Bots/BotChatStatus";

/**
 * One of a person's Bricks asking another for help (game #2277). Orbit keeps the job; the game only reads it and offers
 * Stop. Nothing in here talks to a server or reads a store, so every rule can be unit tested.
 */

/**
 * What the bot server puts on two of the asking Brick's messages: "start" on its reply that made the job (the job card
 * is drawn there), "end" on the answer or end message (a "Worked with" link is drawn under it). The message's own words
 * stay as they are, for chat apps that draw neither.
 */
export const BRICK_WORK_KEY = "universe.brick_work";

export interface BrickWorkNote {
    id: string;
    at: "start" | "end";
}

const ID = /^[0-9a-zA-Z_-]{1,64}$/;

export function readBrickWorkNote(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): BrickWorkNote | undefined {
    if (!content || !botIdFromChatId(sender)) return undefined;
    if (content.msgtype !== "m.text" && content.msgtype !== "m.notice") return undefined;
    const field = content[BRICK_WORK_KEY];
    if (!field || typeof field !== "object") return undefined;
    const { v, id, at } = field as Record<string, unknown>;
    if (v !== 1 || typeof id !== "string" || !ID.test(id) || (at !== "start" && at !== "end")) return undefined;
    return { id, at };
}

/** Orbit's words for where a job is. "waiting" is a job whose App step waits for the owner's OK. */
export type BrickWorkStatus = "queued" | "claimed" | "waiting" | "answered" | "stopped" | "ended";
const STATUSES: readonly BrickWorkStatus[] = ["queued", "claimed", "waiting", "answered", "stopped", "ended"];

export interface BrickJob {
    id: string;
    /** The Brick the person asked, and the one it asked for help. */
    fromId: string;
    toId: string;
    /** The helper's name when it was asked. */
    toName: string;
    ask: string;
    status: BrickWorkStatus;
    /** Why a job ended without an answer: Orbit's short code, never a model's words. */
    reason: string | null;
    answer: string | null;
    /** An approved App step that already ran, or may have: Stop does not undo it, and the card says so. */
    appStep: "ran" | "maybe" | undefined;
    /** The replies the job has used from the person's allowance, and whether its last try ran on their own AI key. */
    replies: number;
    ownKey: boolean;
    /** Orbit says no try was ever let in, so nothing was done. False also when it does not say. */
    neverStarted: boolean;
    /** For a job stopped for want of replies, while there is still no room: what is used up. */
    usedUp: BrickWorkUsedUp | undefined;
    createdAt: string;
    endedAt: string | null;
}

export interface BrickWorkUsedUp {
    /** "tasks": only the share for goals and tasks, so they can still chat. "replies": all of them. */
    limit: "tasks" | "replies";
    /** When they are back; null when nothing says so (their number of replies is none). */
    resumesAt: string | null;
    /** Asking for more can help, and whether they already have. */
    canAsk: boolean;
    asked: boolean;
}

/** What the screens say about a job. */
export type BrickWorkState = "working" | "needsYou" | "done" | "stopped" | "noAnswer" | "failed" | "notStarted";

type Standing = Pick<BrickJob, "status" | "reason"> & Partial<Pick<BrickJob, "neverStarted">>;

export function brickWorkState(job: Standing): BrickWorkState {
    switch (job.status) {
        case "queued":
        case "claimed":
            return "working";
        case "waiting":
            return "needsYou";
        case "answered":
            return "done";
        case "stopped":
            return "stopped";
        default:
            if (job.reason === "no_answer" || job.reason === "dead_run") return "noAnswer";
            // Out of replies before the helper was let in at all. No replies counted does not show that
            return job.reason === "usage" && job.neverStarted ? "notStarted" : "failed";
    }
}

/** True while the job can still change and can be stopped. */
export function isOpenBrickJob(job: Pick<BrickJob, "status">): boolean {
    return job.status === "queued" || job.status === "claimed" || job.status === "waiting";
}

/**
 * Why a job ended without an answer, as a key of the game's own words (the table in bots/docs/brick-work-dev.md). A code
 * the game does not know has no sentence: the card then says only that it couldn't finish.
 */
export const BRICK_WORK_REASONS = [
    "no_answer",
    "dead_run",
    "provider_down",
    "usage",
    "access",
    "second_hop",
    "scope",
    "open_pair",
    "loop",
    "declined",
    "failed",
    "uncertain",
] as const;
export type BrickWorkReason = (typeof BRICK_WORK_REASONS)[number];

export function brickWorkReason(job: Pick<BrickJob, "status" | "reason">): BrickWorkReason | undefined {
    if (job.status !== "ended") return undefined;
    return (BRICK_WORK_REASONS as readonly string[]).includes(job.reason ?? "")
        ? (job.reason as BrickWorkReason)
        : undefined;
}

const TITLE_MAX = 120;
const TEXT_MAX = 20_000;

/** A card's title: the first line of what was asked, cut to fit two lines of a phone. */
export function brickWorkTitle(ask: string): string {
    const line = ask.trim().split("\n")[0].trim();
    const chars = Array.from(line);
    return chars.length > TITLE_MAX
        ? `${chars
              .slice(0, TITLE_MAX - 1)
              .join("")
              .trimEnd()}…`
        : line;
}

const text = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.slice(0, TEXT_MAX) : undefined;

function usedUpOf(value: unknown): BrickWorkUsedUp | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { limit, resumesAt, canAsk, asked } = value as Record<string, unknown>;
    if (limit !== "tasks" && limit !== "replies") return undefined;
    return {
        limit,
        resumesAt: typeof resumesAt === "string" && !Number.isNaN(Date.parse(resumesAt)) ? resumesAt : null,
        canAsk: canAsk === true,
        asked: asked === true,
    };
}

function appStepOf(effects: unknown): BrickJob["appStep"] {
    if (!Array.isArray(effects)) return undefined;
    if (effects.includes("done")) return "ran";
    return effects.includes("uncertain") ? "maybe" : undefined;
}

export function parseBrickJob(value: unknown): BrickJob | undefined {
    if (!value || typeof value !== "object") return undefined;
    const o = value as Record<string, unknown>;
    const { id, fromId, toId, status } = o;
    if (typeof id !== "string" || !ID.test(id) || typeof fromId !== "string" || typeof toId !== "string") {
        return undefined;
    }
    const toName = text(o.toName);
    const ask = text(o.ask);
    if (!toName || !ask || !STATUSES.includes(status as BrickWorkStatus)) return undefined;
    return {
        id,
        fromId,
        toId,
        toName,
        ask,
        status: status as BrickWorkStatus,
        reason: typeof o.reason === "string" ? o.reason : null,
        answer: text(o.answer) ?? null,
        appStep: appStepOf(o.effects),
        replies: typeof o.replies === "number" && o.replies > 0 ? Math.floor(o.replies) : 0,
        ownKey: o.ownKey === true,
        neverStarted: o.started === false,
        usedUp: usedUpOf(o.usedUp),
        createdAt: typeof o.createdAt === "string" ? o.createdAt : "",
        endedAt: typeof o.endedAt === "string" ? o.endedAt : null,
    };
}

/** Orbit's `{ cards }`, or undefined when it is not one (the list then stays as it was). */
export function parseOpenBrickJobs(value: unknown): BrickJob[] | undefined {
    const list = (value as { cards?: unknown } | null | undefined)?.cards;
    if (!Array.isArray(list)) return undefined;
    return list.map(parseBrickJob).filter((job): job is BrickJob => job !== undefined && isOpenBrickJob(job));
}
