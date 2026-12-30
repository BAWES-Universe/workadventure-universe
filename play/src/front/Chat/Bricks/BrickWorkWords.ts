import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { brickWorkReason, brickWorkState, type BrickJob, type BrickWorkReason, type BrickWorkState } from "./BrickWork";

/** The game's words for where a job stands. */
export function brickWorkStateWord(state: BrickWorkState, words: TranslationFunctions): string {
    const work = words.chat.brick.work;
    switch (state) {
        case "working":
            return work.stateWorking();
        case "needsYou":
            return work.stateNeedsYou();
        case "done":
            return work.stateDone();
        case "stopped":
            return work.stateStopped();
        case "noAnswer":
            return work.stateNoAnswer();
        case "notStarted":
            return work.stateNotStarted();
        default:
            return work.stateFailed();
    }
}

function reasonWord(reason: BrickWorkReason, words: TranslationFunctions): string {
    const work = words.chat.brick.work;
    switch (reason) {
        case "no_answer":
        case "dead_run":
            return work.lineNoAnswer();
        case "provider_down":
            return work.reasonProviderDown();
        case "usage":
            return work.reasonUsage();
        case "access":
            return work.reasonAccess();
        case "second_hop":
            return work.reasonSecondHop();
        case "scope":
            return work.reasonScope();
        case "open_pair":
            return work.reasonOpenPair();
        case "loop":
            return work.reasonLoop();
        case "declined":
            return work.reasonDeclined();
        case "failed":
            return work.reasonAppFailed();
        case "uncertain":
            return work.appStepMaybe();
    }
}

/** The line under the helper's name: what it is doing, or why it ended. */
export function brickWorkLine(
    job: Pick<BrickJob, "status" | "reason"> & Partial<Pick<BrickJob, "replies" | "appStep" | "ownKey">>,
    words: TranslationFunctions
): string {
    const work = words.chat.brick.work;
    if (brickWorkState(job) === "notStarted") return work.lineNotStarted();
    const reason = brickWorkReason(job);
    if (reason === "provider_down" && job.ownKey) return work.reasonOwnKeyDown();
    if (reason) return reasonWord(reason, words);
    switch (brickWorkState(job)) {
        case "working":
            return work.lineWorking();
        case "needsYou":
            return work.lineNeedsYou();
        case "done":
            return work.lineDone();
        case "stopped":
            return work.lineStopped();
        case "noAnswer":
            return work.lineNoAnswer();
        default:
            return work.lineFailed();
    }
}
