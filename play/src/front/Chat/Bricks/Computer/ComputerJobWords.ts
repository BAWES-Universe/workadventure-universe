import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import type { JobRefusal } from "./BrickComputerStore";
import { jobRowState, type BrickComputerView, type ComputerJob, type WaitingFor } from "./BrickComputer";

/**
 * The words for a Brick's computer jobs, the same on the bar, the job rows, Activity and the Watch screen (steering mock, approved
 * 23 Nov). Never a number of minutes, a share of the month or a price.
 */

export const jobTitle = (texts: TranslationFunctions, job: ComputerJob): string =>
    job.title || texts.chat.brick.computer.untitledJob();

export function waitingWhat(texts: TranslationFunctions, waitingFor: WaitingFor | null): string {
    const words = texts.chat.brick.computer;
    switch (waitingFor) {
        case "details":
            return words.waitingDetails();
        case "signin":
            return words.waitingSignin();
        case "upload":
            return words.waitingUpload();
        case "pay":
            return words.waitingPay();
        case "submit":
            return words.waitingSubmit();
        default:
            return words.waitingAnswer();
    }
}

/**
 * The words a job's step carries. The Brick names its step in the person's language; where it gives none, the bot server sends one of a
 * few fixed English phrases (bots/ai/hands/BrickHands.ts STEP_WORDS), which are said here in the page's language.
 */
export function stepWords(texts: TranslationFunctions, label: string | null): string | null {
    const words = texts.chat.brick.computer;
    switch (label) {
        case "Running a command":
            return words.stepRun();
        case "Writing a file":
            return words.stepWriteFile();
        case "Measuring the song":
            return words.stepMeasureSong();
        case "Making the page":
            return words.stepMakePage();
        case "Fixing the page":
            return words.stepRepairPage();
        case "Using the browser":
            return words.stepBrowser();
        default:
            return label;
    }
}

/** Where a working job is: its step and "step 2 of 5" when Orbit knows them, "getting it ready" until it does. */
export function stepLine(texts: TranslationFunctions, job: ComputerJob): string {
    const words = texts.chat.brick.computer;
    // A job started with a chat file says so between what it is doing and where it is ("Open Budget 2019.doc · with 1 file · step 2 of 4"), so the person sees at a glance what the computer has of theirs
    const withFiles = job.files && job.files.length > 0 ? words.withFiles({ count: job.files.length }) : null;
    const of = job.stepTotal ? words.stepOf({ done: job.stepDone, total: job.stepTotal }) : null;
    const label = stepWords(texts, job.stepLabel) ?? (of === null ? words.gettingReady() : null);
    return [label, withFiles, of].filter((part): part is string => part !== null && part !== "").join(" · ");
}

/** The line under a job's title in its row. */
export function rowLine(texts: TranslationFunctions, view: BrickComputerView, job: ComputerJob): string {
    const words = texts.chat.brick.computer;
    switch (jobRowState(view, job)) {
        case "waking":
            return words.rowWaking({ step: words.gettingReady() });
        case "working":
            return words.rowWorking({ step: stepLine(texts, job) });
        case "waiting-you":
            return words.barAskYou({ what: waitingWhat(texts, job.waitingFor) });
        case "paused":
            return job.pausedWhy === "allowance"
                ? words.rowPausedMonth()
                : job.pausedWhy === "rule"
                ? words.rowPausedRule()
                : words.rowPaused();
        case "comes-back":
            return words.rowComesBack();
        case "next":
            return words.rowNext();
        case "used-up":
            return words.rowUsedUp();
        case "busy":
            return words.rowBusy();
        default:
            return words.rowInLine();
    }
}

/** What to tell the person when Orbit said no to a tap on one job. Null when the page only had to be read again. */
export function refusalWords(texts: TranslationFunctions, why: JobRefusal): string | null {
    const words = texts.chat.brick.computer;
    switch (why) {
        case "taken-over":
            return words.refusedTakenOver();
        case "ending":
            return words.refusedEnding();
        case "gone":
            return words.refusedGone();
        case "out-of-time":
            return words.refusedOutOfTime();
        case "over-limit":
            return words.refusedOverLimit();
        // "started": it had started, the person is asked first (the panel opens the question), nothing to say here
        case "changed":
        case "started":
            return null;
        default:
            return words.failed();
    }
}
