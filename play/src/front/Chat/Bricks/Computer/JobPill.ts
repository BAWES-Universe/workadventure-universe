/**
 * The pill that says what your Brick is doing wherever you are (decision 36, approved 23 Dec). Nothing in here talks to a
 * server or reads a store, so every rule can be unit tested.
 *
 * It is only for the owner's own Bricks and only while a job runs on a computer, plus a moment after it ends to say "Done" or
 * "Didn't work". A job that waits in line or is paused is not running. It turns amber when the Brick needs its person.
 */
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { barState, holdsComputer, sentenceStart, type BrickComputerView, type ComputerJob } from "./BrickComputer";
import { stepLine } from "./ComputerJobWords";

/** How a job that ran came to an end, when the pill has something to say about it. */
export type JobEndHow = "done" | "failed";

export interface JobEnd {
    brickId: string;
    jobId: string;
    title: string;
    how: JobEndHow;
}

export type PillKind = "working" | "needs-you" | JobEndHow;

export interface Pill {
    kind: PillKind;
    brickId: string;
    /** The job it is about; none only when the computer no longer lists it. */
    job: ComputerJob | null;
    title: string;
}

/**
 * The one pill to show, or none. A Brick that needs its person comes first, then a job that just ended, then one that is
 * working; among equals, the order of the person's Bricks. `saidElsewhere` names the Bricks whose job is already on screen
 * (their chat is open), so it is said once.
 */
export function pillFor(
    brickIds: string[],
    views: ReadonlyMap<string, BrickComputerView>,
    ended: JobEnd | undefined,
    saidElsewhere: ReadonlySet<string> = new Set()
): Pill | undefined {
    const running = brickIds
        .filter((id) => !saidElsewhere.has(id))
        .flatMap((brickId): Pill[] => {
            const view = views.get(brickId);
            const state = barState(view);
            const job = view?.job;
            if (!holdsComputer(job) || (state !== "working" && state !== "waking" && state !== "waiting")) return [];
            return [{ kind: state === "waiting" ? "needs-you" : "working", brickId, job, title: job.title }];
        });
    const needsYou = running.find((pill) => pill.kind === "needs-you");
    if (needsYou) return needsYou;
    if (ended && brickIds.includes(ended.brickId) && !saidElsewhere.has(ended.brickId)) {
        return { kind: ended.how, brickId: ended.brickId, job: null, title: ended.title };
    }
    return running[0];
}

/** The pill's two lines. While the person shares their screen, nothing about what the job is shows: no name, no step's words. */
export function pillWords(
    texts: TranslationFunctions,
    pill: Pill,
    name: string,
    view: BrickComputerView | undefined,
    sharing: boolean
): { head: string; line: string } {
    const words = texts.chat.brickJob;
    const title = sharing ? "" : pill.title;
    const head = title ? words.head({ name, job: title }) : name;
    if (pill.kind === "done") return { head, line: words.done() };
    if (pill.kind === "failed") return { head, line: words.failed() };
    const job = pill.job;
    if (pill.kind === "needs-you") {
        return { head: words.needsYouHead({ name }), line: needsLine(texts, job, sharing) };
    }
    if (barState(view) === "waking") return { head, line: texts.chat.brick.computer.wakingUp() };
    if (!job) return { head, line: words.working() };
    if (!sharing) return { head, line: sentenceStart(stepLine(texts, job)) };
    return { head, line: unnamedStep(texts, job) };
}

/** Where a job is without a word about what it is: "Working · step 2 of 4". For a shared screen. */
export function unnamedStep(texts: TranslationFunctions, job: ComputerJob): string {
    const working = texts.chat.brickJob.working();
    const step = job.stepTotal ? texts.chat.brick.computer.stepOf({ done: job.stepDone, total: job.stepTotal }) : "";
    return step ? `${working} · ${step}` : working;
}

/** What the Brick needs from its person, in a line that names the job (never while the screen is shared). */
function needsLine(texts: TranslationFunctions, job: ComputerJob | null, sharing: boolean): string {
    const words = texts.chat.brickJob;
    const title = job?.title ?? "";
    if (sharing || !title) return words.waitingForYou();
    switch (job?.waitingFor) {
        case "submit":
            return words.needsSubmit({ job: title });
        case "pay":
            return words.needsPay({ job: title });
        case "signin":
            return words.needsSignin({ job: title });
        case "upload":
            return words.needsUpload({ job: title });
        case "details":
            return words.needsDetails({ job: title });
        default:
            return words.needsAnswer({ job: title });
    }
}

/** The line under a Brick's name, in the chat list and at the top of its chat, while a job runs. */
export interface UnderName {
    words: string;
    needsYou: boolean;
}

export function jobUnderName(
    texts: TranslationFunctions,
    view: BrickComputerView | undefined,
    sharing: boolean
): UnderName | undefined {
    const state = barState(view);
    const job = view?.job;
    if (!holdsComputer(job) || (state !== "working" && state !== "waking" && state !== "waiting")) return undefined;
    if (state === "waiting") return { words: texts.chat.brickJob.needsYou(), needsYou: true };
    const title = sharing ? "" : job.title;
    return {
        words: title ? texts.chat.brickJob.workingOn({ job: title }) : texts.chat.brickJob.working(),
        needsYou: false,
    };
}

/**
 * How a job that left the computer ended, from Orbit's answer about it (`{ job: { status, endedBy } }`). Nothing to say for a
 * job the person stopped, or one that ended because the computer was turned off or the Brick deleted: they did that.
 * `toldWhy` is true when the computer also says why it ended (nobody answered in time, or the month's time ran out).
 */
export function endingOf(answer: unknown, toldWhy: boolean): JobEndHow | undefined {
    const job = (answer as { job?: { status?: unknown; endedBy?: unknown } } | null)?.job;
    if (!job) return undefined;
    if (job.status === "done") return "done";
    if (job.status === "failed") return "failed";
    if (job.status !== "stopped") return undefined;
    if (typeof job.endedBy === "string") {
        return job.endedBy === "person" || job.endedBy === "off" || job.endedBy === "deleted" ? undefined : "failed";
    }
    // An Orbit that does not say who ended it: only an ending the computer itself reports is called a failure
    return toldWhy ? "failed" : undefined;
}
