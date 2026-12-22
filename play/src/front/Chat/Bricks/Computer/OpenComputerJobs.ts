import { get } from "svelte/store";
import { openModal } from "svelte-modals";
import LL from "../../../../i18n/i18n-svelte";
import { warningMessageStore } from "../../../Stores/ErrorStore";
import { endQuestion, type ComputerJob } from "./BrickComputer";
import { brickComputerOf } from "./BrickComputerStore";
import type { BrickRef } from "./BrickScreenStore";
import { endAtOnce, stopAtOnce, stopTroubleWords } from "./EndComputerJobs";
import ComputerJobsSheet from "./ComputerJobsSheet.svelte";

/** Every job on a Brick's computer, from the bar's line or a job on the computer page: the rows, or one job's Activity. */
export function openComputerJobs(brick: BrickRef, job?: ComputerJob): void {
    openModal(ComputerJobsSheet, { brick, start: job ? { face: "activity", job } : { face: "list" } });
}

/** How a tap on Stop or Cancel came out: it ended, a question was asked, or it did not end. */
export type EndOutcome = "ended" | "asked" | "not-ended";

/**
 * Stop, or Cancel of one job, from the panel (the approved steering mock). It asks first only when the mock does: Stop that would
 * end several jobs, and Cancel of a job that has run. Stop of a single job and Cancel of a job that never started end at once.
 * `onEnded` hears that something was stopped or cancelled (the Watch screen closes then); keeping the jobs says nothing.
 * `onNotEnded` hears a Stop that could not be confirmed (#2252) and owns what the person is told (a Watch screen keeps a line and a way to check
 * again); without it the person gets a notice, so a Stop from the bar or the page never fails silently.
 * The promise settles when the request that was sent (the one that ends at once) is over, whatever came of it; with a question the sheet that asks it holds the person's next tap, so
 * it settles as the sheet opens. A button that sent it stays off until then, so a second tap never sends a second Stop.
 */
export function askToEnd(
    brick: BrickRef,
    what: { stop: true } | { cancel: string },
    onEnded?: () => void,
    onNotEnded?: (why: "going" | "unknown") => void
): Promise<EndOutcome> {
    if (endQuestion(brickComputerOf(brick.id), what)) {
        openModal(ComputerJobsSheet, { brick, start: { face: "ask", what }, onEnded });
        return Promise.resolve("asked");
    }
    if ("stop" in what) {
        return stopAtOnce(brick)
            .then((result): EndOutcome => {
                // Nothing was on screen to stop (the page was read again): nothing ended, so nothing is reported as ended, and nothing failed to be told either
                if (result === "nothing") return "not-ended";
                if (result === "going" || result === "unknown") {
                    if (onNotEnded) onNotEnded(result);
                    else warningMessageStore.addWarningMessage(stopTroubleWords(get(LL), result));
                    return "not-ended";
                }
                onEnded?.();
                return "ended";
            })
            .catch((error): EndOutcome => {
                console.error(error);
                return "not-ended";
            });
    }
    return endAtOnce(brick, what)
        .then((ended): EndOutcome => {
            // It began while the tap was on its way: nothing was cancelled, and the question is asked as for any job that has run
            if (ended === "started") {
                openModal(ComputerJobsSheet, { brick, start: { face: "ask", what }, onEnded });
                return "asked";
            }
            if (ended) {
                onEnded?.();
                return "ended";
            }
            return "not-ended";
        })
        .catch((error): EndOutcome => {
            console.error(error);
            return "not-ended";
        });
}
