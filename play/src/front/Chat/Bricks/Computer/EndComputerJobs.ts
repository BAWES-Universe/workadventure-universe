import { get } from "svelte/store";
import LL from "../../../../i18n/i18n-svelte";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { warningMessageStore } from "../../../Stores/ErrorStore";
import { brickComputerJobAction, brickComputerOf, brickComputerStop, loadBrickComputer } from "./BrickComputerStore";
import { jobsStopEnds, type BrickComputerView } from "./BrickComputer";
import type { BrickRef } from "./BrickScreenStore";
import { noteStopped, rememberStopJobs, stoppedByPerson } from "./StoppedJobs";
import { refusalWords } from "./ComputerJobWords";

/**
 * What a Stop came to (#2252):
 * - stopped: none of the jobs the person saw is on the computer any more (Orbit said so, or the computer was read again and they are gone).
 * - going: Orbit did not accept the Stop and the computer, read again, still has one of them.
 * - unknown: Orbit did not accept it and the computer could not be read either, so nobody can say. The person is told so, never "stopped".
 */
export type StopResult = "stopped" | "going" | "unknown";

/** Whether the jobs the person saw are still on a computer that was read. */
const judge = (view: BrickComputerView, shown: string[]): "stopped" | "going" => {
    const ids = new Set(shown);
    return jobsStopEnds(view).some((job) => ids.has(job.id)) ? "going" : "stopped";
};

/** Of `jobIds`, the ones Orbit says the person's Stop ended. One that cannot be asked about is not claimed. */
async function endedByStop(brickId: string, jobIds: string[]): Promise<string[]> {
    const ended = await Promise.all(
        jobIds.map(async (id) => {
            try {
                return stoppedByPerson(await botApiService.getBrickComputerJobActivity(brickId, id));
            } catch (error) {
                console.warn("Could not read how a computer job ended", error);
                return false;
            }
        })
    );
    return jobIds.filter((_, index) => ended[index]);
}

/**
 * Judges a read of the computer and keeps what was stopped, so it can be named until dismissed. A job that is no longer on
 * the computer may have finished by itself: each one is asked about before it is called stopped.
 */
async function judgeAndName(brickId: string, view: BrickComputerView, shown: string[]): Promise<"stopped" | "going"> {
    const live = new Set(jobsStopEnds(view).map((job) => job.id));
    const gone = shown.filter((id) => !live.has(id));
    noteStopped(brickId, shown, await endedByStop(brickId, gone));
    return judge(view, shown);
}

/** Whether the jobs the person saw are still there, from a fresh read of the computer. */
export async function checkStopped(brickId: string, shown: string[]): Promise<StopResult> {
    const view = await loadBrickComputer(brickId);
    return view ? judgeAndName(brickId, view, shown) : "unknown";
}

/**
 * The Stop on its way for each Brick and set of jobs: one more tap for the same jobs (another button, a sheet opened again) joins it, so a Stop is never
 * sent twice for one wish. A Stop for other jobs (one started since) is its own request: it never inherits the answer of a Stop that did not name them.
 */
const stopsOnTheWay = new Map<string, Promise<StopResult>>();
const stopKey = (brickId: string, shown: string[]): string =>
    `${brickId}\u0000${[...new Set(shown)].sort().join("\u0000")}`;

/**
 * Stops the jobs the person saw, once. A request Orbit does not accept is not the end of the story: the computer is read (the read that follows a refusal,
 * or one more when there was none or it failed), because the Stop may have landed even when its answer did not (a slow line), or the job may have ended by
 * itself meanwhile. Only a computer that still shows the job is "going"; one that cannot be read is "unknown".
 */
export function stopJobs(brickId: string, shown: string[]): Promise<StopResult> {
    const key = stopKey(brickId, shown);
    const running = stopsOnTheWay.get(key);
    if (running) return running;
    rememberStopJobs(brickComputerOf(brickId));
    const call = (async (): Promise<StopResult> => {
        const { ok, read, stopped } = await brickComputerStop(brickId, shown);
        if (ok) {
            // An answer that names no jobs says nothing about which ones this Stop ended: each is asked about
            noteStopped(brickId, shown, stopped ?? (await endedByStop(brickId, shown)));
            return "stopped";
        }
        // The read that followed the refusal already says what the computer looks like: it is judged, not asked for again. Only a refusal that made no read (null)
        // or a read that failed (undefined) is read once more
        return read ? judgeAndName(brickId, read, shown) : await checkStopped(brickId, shown);
    })();
    stopsOnTheWay.set(key, call);
    const forget = () => {
        if (stopsOnTheWay.get(key) === call) stopsOnTheWay.delete(key);
    };
    call.then(forget, forget);
    return call;
}

/** The words for a Stop that did not end the jobs, as a notice when no dialog holds them. */
export const stopTroubleWords = (texts: TranslationFunctions, result: "going" | "unknown"): string =>
    result === "going" ? texts.chat.brick.computer.stopGoingTitle() : texts.chat.brick.computer.stopUnsureTitle();

/**
 * Stops what the panel shows at the tap, without a question. "nothing" when there was nothing on screen to stop (nothing is sent; the page is read again).
 */
export async function stopAtOnce(brick: BrickRef): Promise<StopResult | "nothing"> {
    // The job (or jobs) the panel shows at the tap go with the Stop: Orbit ends those, never one that began since (GPT's seventh note D2)
    const shown = jobsStopEnds(brickComputerOf(brick.id)).map((job) => job.id);
    if (shown.length === 0) {
        // Nothing on screen to stop: nothing is sent (a bare Stop would end whatever is live when it lands), and the page is read again
        await loadBrickComputer(brick.id);
        return "nothing";
    }
    return stopJobs(brick.id, shown);
}

/**
 * Ends what was tapped without a question, and says so when it did not end. True when it ended. "started": a Cancel of a job that was shown as never started
 * found it started by the time Orbit looked, so nothing was cancelled and the person is to be asked first.
 */
export async function endAtOnce(
    brick: BrickRef,
    what: { stop: true } | { cancel: string }
): Promise<boolean | "started"> {
    const texts = get(LL);
    if ("stop" in what) {
        const result = await stopAtOnce(brick);
        // Nothing was on screen to stop: nothing ended, and nothing failed either
        if (result === "nothing") return false;
        if (result === "going" || result === "unknown") {
            warningMessageStore.addWarningMessage(stopTroubleWords(texts, result));
            return false;
        }
        return true;
    }
    const answer = await brickComputerJobAction(brick.id, what.cancel, "cancel", { expected: "not_started" });
    if (answer.ok) return true;
    if (answer.why === "started") return "started";
    const words = refusalWords(texts, answer.why);
    if (words) warningMessageStore.addWarningMessage(words);
    return false;
}
