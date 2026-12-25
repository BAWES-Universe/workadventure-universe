/**
 * The picture card in a Brick's own chat (game, 16 Dec mock "Brick's screen in chat", approved): while the Brick's computer holds a job, a
 * card at the end of the chat shows the step, a view-only picture of the screen, and Stop + Watch. Nothing in here talks to a server or reads
 * a store, so every rule can be unit tested. The card only follows what the bar follows (`brickComputers`); it adds no poll of its own.
 */
import {
    barState,
    canWatch,
    holdsComputer,
    parseJobActivity,
    personHasScreen,
    type BrickComputerView,
    type ComputerJob,
    type JobStatus,
} from "./BrickComputer";

/**
 * Which frame of the approved mock the card is in:
 * - working: the job runs and the screen can be watched; a live picture, Stop and Watch.
 * - waking: the computer is starting; the connecting spinner, Stop.
 * - waiting: the job waits for the person; a live picture, Stop and Take over.
 * "You have the screen" (Hand back) waits for game #2212's words, and "Background work" for the Watch signal of #2170: both are left out here,
 * so the card is simply not shown and the bar stays exactly as today.
 */
export type CardFrame = "working" | "waking" | "waiting";

/** The frame the computer is in now, or null when the bar alone tells it (queued, paused, nothing, no screen to watch, the person has it). */
export function cardFrame(view: BrickComputerView | undefined): CardFrame | null {
    const state = barState(view);
    if (!view || (state !== "working" && state !== "waking" && state !== "waiting")) return null;
    // The computer is being restarted at the person's choice: the bar says so
    if (view.check?.state === "restarting") return null;
    if (state === "waking") return "waking";
    // No screen to show (the computer is not working yet, or is somewhere the screen is not offered): the bar tells it
    if (!canWatch(view)) return null;
    // The person has the screen: a frame of its own (Hand back), after game #2212
    if (state === "waiting" && personHasScreen(view)) return null;
    return state;
}

/** Only these frames have a picture of the screen. */
export const hasPicture = (frame: CardFrame | null): boolean => frame === "working" || frame === "waiting";

export interface StreamInputs {
    frame: CardFrame | null;
    /** The card is at least partly on screen in the chat's scroller. */
    onScreen: boolean;
    /** The Watch view is open: it has the person's one screen connection. */
    watchOpen: boolean;
    /** The tab is out of sight. */
    tabHidden: boolean;
}

/** Whether the card's picture asks for the screen now: one connection per person, only while the card is seen. */
export const shouldStream = (input: StreamInputs): boolean =>
    hasPicture(input.frame) && input.onScreen && !input.watchOpen && !input.tabHidden;

/** The top bar gives way while a card with Stop and Watch is on screen; notices only show when no job holds the computer, so they never meet a card. */
export const barGivesWay = (cardShown: boolean, cardOnScreen: boolean): boolean => cardShown && cardOnScreen;

/**
 * What the card is: nothing; showing a job that holds the computer (`live`, drawn only while `cardFrame` has a frame); reading how the job
 * ended (`ending`); or the one line after a job that ended as done.
 */
export type CardModel =
    | { kind: "none" }
    | { kind: "live"; job: ComputerJob }
    | { kind: "ending"; job: ComputerJob }
    | { kind: "done"; job: ComputerJob; at: string };

export const NO_CARD: CardModel = { kind: "none" };

/**
 * The model after the computer's view changed. A frame makes (or keeps) the card live for that job, and replaces a Done line or a read that was
 * waiting. A job that holds the computer without a frame (the bar alone tells it) keeps what was live for it, and drops anything else. When the job the
 * card showed no longer holds the computer and none took its place, it is ended: its Activity says how. A view not read yet changes nothing.
 */
export function nextCard(model: CardModel, view: BrickComputerView | undefined): CardModel {
    if (!view) return model;
    const holder = holdsComputer(view.job) ? view.job : null;
    if (cardFrame(view) && holder) return { kind: "live", job: holder };
    if (holder) return model.kind === "live" && model.job.id === holder.id ? { kind: "live", job: holder } : NO_CARD;
    return model.kind === "live" ? { kind: "ending", job: model.job } : model;
}

/** How a job ended, read from its Activity: done (the Done line, with the time of its last step) or anything else (the card goes). */
export type JobEnd = { kind: "done"; at: string | null } | { kind: "gone" };

const STATUSES: readonly string[] = ["queued", "running", "waiting", "done", "stopped", "failed"];

/**
 * Orbit's Activity answer (`{ job: { id, title, status }, steps }`) read for the status alone, safely: undefined when it is not one. `parseJobActivity`
 * keeps reading the steps as before.
 */
export function parseJobStatus(value: unknown): JobStatus | undefined {
    const root = value as { job?: unknown } | null;
    const job = root && typeof root === "object" ? (root.job as { status?: unknown } | null | undefined) : undefined;
    return job && typeof job === "object" && typeof job.status === "string" && STATUSES.includes(job.status)
        ? (job.status as JobStatus)
        : undefined;
}

/** `done` only for a job Orbit says is done. Stopped, failed, anything unclear and a failed read (undefined) remove the card: the bar notice and Brick's reply say what happened. */
export function jobEnd(read: unknown): JobEnd {
    if (parseJobStatus(read) !== "done") return { kind: "gone" };
    const steps = parseJobActivity(read) ?? [];
    const at = [...steps].reverse().find((step) => step.at)?.at ?? null;
    return { kind: "done", at };
}

/** The time of a step like Activity shows it (the person's locale, hour and minute); empty when it is not a time. */
export function clockTime(at: string | null, locale?: string): string {
    if (!at) return "";
    const when = new Date(at);
    return Number.isNaN(when.getTime())
        ? ""
        : when.toLocaleTimeString(locale || undefined, { hour: "numeric", minute: "2-digit" });
}

/**
 * Under Reduce motion the picture is a still that changes only at a new step. The step is what the person reads ("Opening the form · 2 of 5"), so a new
 * one is a new label or a new count; other updates of the view leave the still as it is.
 */
export const stepKey = (job: ComputerJob | null | undefined): string =>
    job ? `${job.id}|${job.stepLabel ?? ""}|${job.stepDone}|${job.stepTotal ?? ""}` : "";

/** True when a new still should be taken: the first one, and then each time the step changed. */
export const stillDue = (taken: string | null, key: string): boolean => key !== "" && taken !== key;

/** A still copied from the screen's canvas (the page's own pixels); undefined when the canvas has nothing yet or cannot be read. Never stored: it goes to the `<img>` alone. */
export function stillFrom(canvas: HTMLCanvasElement | null | undefined): string | undefined {
    if (!canvas || canvas.width === 0 || canvas.height === 0) return undefined;
    try {
        return canvas.toDataURL("image/png") || undefined;
    } catch {
        // A tainted canvas refuses; the live canvas stays hidden and the card shows no still
        return undefined;
    }
}
