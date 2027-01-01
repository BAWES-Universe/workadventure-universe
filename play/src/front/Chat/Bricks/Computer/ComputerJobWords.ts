import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import type { JobRowWords } from "../../../../i18n/brickJobs";
import type { JobRefusal } from "./BrickComputerStore";
import { jobRowState, type BrickComputerView, type ComputerJob, type WaitingFor } from "./BrickComputer";

/**
 * The words for a Brick's computer jobs, the same on the bar, the job rows, Activity and the Watch screen (steering mock, approved
 * 23 Nov). Never a number of minutes, a share of the month or a price.
 */

export const jobTitle = (texts: JobRowWords, job: ComputerJob): string =>
    job.title || texts.chat.brick.computer.untitledJob();

export function waitingWhat(texts: JobRowWords, waitingFor: WaitingFor | null): string {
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

/** Where a working job is: its step and "step 2 of 5" when Orbit knows them, "getting it ready" until it does. */
export function stepLine(texts: JobRowWords, job: ComputerJob): string {
    const words = texts.chat.brick.computer;
    // A job started with a chat file says so between what it is doing and where it is ("Open Budget 2019.doc · with 1 file · step 2 of 4"), so the person sees at a glance what the computer has of theirs
    const withFiles = job.files && job.files.length > 0 ? words.withFiles({ count: job.files.length }) : null;
    const of = job.stepTotal ? words.stepOf({ done: job.stepDone, total: job.stepTotal }) : null;
    const label = job.stepLabel ?? (of === null ? words.gettingReady() : null);
    return [label, withFiles, of].filter((part): part is string => part !== null && part !== "").join(" · ");
}

/** The line under a job's title in its row. */
export function rowLine(texts: JobRowWords, view: BrickComputerView, job: ComputerJob): string {
    const words = texts.chat.brick.computer;
    switch (jobRowState(view, job)) {
        case "browsing":
            return texts.chat.brick.browser.rowUsing();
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

/**
 * The line under a job's title in its Activity. A paused job says the computer time it used so far (steering mock, picture 22), counted
 * as its receipt counts it: whole minutes, at least one, with the hours said apart from an hour on. Without a recorded time it is the row's line.
 */
export function activityLine(texts: TranslationFunctions, view: BrickComputerView, job: ComputerJob): string {
    const line = rowLine(texts, view, job);
    const seconds = job.pausedSeconds;
    if (!seconds || jobRowState(view, job) !== "paused") return line;
    const words = texts.chat.brick.computer;
    const minutes = Math.max(1, Math.round(seconds / 60));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const time =
        hours === 0
            ? words.activityMinutes({ count: minutes })
            : rest === 0
            ? words.activityHours({ count: hours })
            : words.activityHoursMinutes({
                  hours: words.activityHours({ count: hours }),
                  minutes: words.activityMinutes({ count: rest }),
              });
    // The person's own pause needs no reason; a month or a limit keeps its reason in front of the time
    return job.pausedWhy === "allowance" || job.pausedWhy === "rule"
        ? words.activityTimeAfter({ line, time })
        : words.activityPausedFor({ time });
}

/** Why "Open browser" could not open, in words. A spending limit the person set is said in Orbit's own words for it. */
export function browserRefusalWords(
    texts: TranslationFunctions,
    refused: { reason: string; words: string },
    name: string
): string {
    const words = texts.chat.brick.browser;
    switch (refused.reason) {
        case "busy":
            return words.busy({ name });
        case "allowance":
            return words.allowance();
        case "pool":
            return words.pool();
        case "paused":
            return words.paused();
        case "not_open":
            return words.notOpen();
        case "not_secured":
            return words.notReady();
        case "rule":
            return refused.words || words.failed();
        default:
            return words.failed();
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
