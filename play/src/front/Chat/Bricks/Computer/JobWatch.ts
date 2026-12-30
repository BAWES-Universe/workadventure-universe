/**
 * Keeps the person's own Bricks' computers read wherever they are in Universe, for the status pill and the line under a
 * Brick's name, and notices when a job that ran is over. Reading is all it does: it never wakes a computer.
 */
import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../../Stores/MenuStore";
import { loadMyBricks, myBricksStore } from "../MyBricksStore";
import { allJobs, type BrickComputerView, type ComputerJob } from "./BrickComputer";
import { brickComputerOf, brickComputers, followBrickComputer, loadBrickComputer } from "./BrickComputerStore";
import { endingOf, type JobEnd } from "./JobPill";
import { stoppedHere } from "./StoppedJobs";

/** How long "Done" or "Didn't work" stays: the longest a Material Design snackbar stays (4 to 10 seconds). */
export const END_SHOWN_MS = 10_000;
/** How often a job that left the list is asked about while the read fails: the AWS SDKs' standard retry mode tries 3 times. */
const END_READ_TRIES = 3;
/** A computer that is off can only be turned on by its person; on another device that is noticed within this time. */
export const OFF_RECHECK_MS = 5 * 60_000;

const ended = writable<JobEnd | undefined>(undefined);
export const jobEndedStore: Readable<JobEnd | undefined> = { subscribe: ended.subscribe };

const endingHeld = writable(false);
/** True while the ending can't be seen (a Brick that needs its person is on the pill, say): its time stops meanwhile. */
export function holdEnding(held: boolean): void {
    endingHeld.set(held);
}

/** Starts watching; returns the function that stops. One watcher is enough: the pill's host owns it. */
export function watchMyBrickJobs(): () => void {
    let endTimer: ReturnType<typeof setTimeout> | undefined;
    /** The ending on the pill, how much of its time is left, and whether that time is stopped. */
    let saying: JobEnd | undefined;
    let left = 0;
    let since = 0;
    let held = false;
    let connected = false;
    let stopped = false;
    /** The Bricks whose computer is on: followed while the page is in view. */
    const following = new Map<string, () => void>();
    /** The Bricks read at least once. */
    const known = new Set<string>();
    /** Each Brick's computer as last looked at. */
    const looked = new Map<string, BrickComputerView>();
    /** The jobs each Brick's computer listed then, running or in line. */
    const listed = new Map<string, ComputerJob[]>();
    /**
     * Jobs that left the list and whose end is not known yet. Orbit lists one running job: one running beside it is not in
     * the list, so it is asked about after each read of its computer until it is over.
     */
    const unlisted = new Map<string, { brickId: string; job: ComputerJob; reading: boolean; failures: number }>();
    /** The endings still to be shown, after the one that shows now. */
    const toSay: JobEnd[] = [];

    const mine = (): string[] => (connected ? (get(myBricksStore) ?? []).map((brick) => brick.id) : []);

    function follow(): void {
        const ids = new Set(mine());
        const visible = document.visibilityState !== "hidden";
        for (const [id, release] of following) {
            if (ids.has(id) && visible && brickComputerOf(id)?.on) continue;
            following.delete(id);
            release();
        }
        for (const id of ids) {
            if (!known.has(id)) {
                known.add(id);
                void loadBrickComputer(id);
            }
            if (visible && !following.has(id) && brickComputerOf(id)?.on) {
                following.set(id, () => {});
                following.set(id, followBrickComputer(id, { background: true }));
            }
        }
    }

    /** Shows each ending in turn: one that comes while another is on the pill waits for it. */
    function sayNext(): void {
        endTimer = undefined;
        saying = toSay.shift();
        left = END_SHOWN_MS;
        ended.set(saying);
        count();
    }

    function count(): void {
        if (!saying || held || endTimer) return;
        since = Date.now();
        endTimer = setTimeout(sayNext, left);
    }

    function hold(value: boolean): void {
        held = value;
        if (held && endTimer) {
            clearTimeout(endTimer);
            endTimer = undefined;
            left = Math.max(0, left - (Date.now() - since));
        }
        count();
    }

    function askHowItEnded(jobId: string): void {
        const entry = unlisted.get(jobId);
        if (!entry || entry.reading) return;
        const { brickId, job } = entry;
        entry.reading = true;
        botApiService
            .getBrickComputerJobActivity(brickId, jobId)
            .then((answer) => {
                entry.reading = false;
                entry.failures = 0;
                // Listed again meanwhile, or not readable as this person's now: asked again after a later read
                if (stopped || !connected || unlisted.get(jobId) !== entry) return;
                const status = (answer as { job?: { status?: unknown } } | null)?.job?.status;
                if (status === "running" || status === "waiting" || status === "queued") return;
                unlisted.delete(jobId);
                if (stoppedHere(brickId, jobId)) return;
                const how = endingOf(answer, looked.get(brickId)?.notice?.jobId === jobId);
                if (!how) return;
                toSay.push({ brickId, jobId, title: job.title, how });
                if (!saying) sayNext();
            })
            .catch((error) => {
                console.warn("Could not read how a computer job ended", error);
                entry.reading = false;
                entry.failures += 1;
                if (entry.failures >= END_READ_TRIES) unlisted.delete(jobId);
            });
    }

    function look(views: ReadonlyMap<string, BrickComputerView>): void {
        for (const brickId of mine()) {
            const view = views.get(brickId);
            if (!view || looked.get(brickId) === view) continue;
            looked.set(brickId, view);
            const now = allJobs(view);
            const before = listed.get(brickId) ?? [];
            listed.set(brickId, now);
            for (const job of before) {
                if (!now.some((each) => each.id === job.id)) {
                    unlisted.set(job.id, { brickId, job, reading: false, failures: 0 });
                }
            }
            for (const [jobId, entry] of unlisted) {
                if (entry.brickId !== brickId) continue;
                // Back on the list, or carried on under a new job: it is not over
                if (now.some((job) => job.id === jobId || job.continuesJobId === jobId)) unlisted.delete(jobId);
                else askHowItEnded(jobId);
            }
        }
        follow();
    }

    const unsubscribers = [
        // Also false for a moment each time a room is joined: nothing is forgotten, only the reading stops meanwhile
        userIsConnected.subscribe((value) => {
            connected = value;
            if (value) loadMyBricks().catch((error) => console.error(error));
            follow();
        }),
        // A computer can be read (by a bar, say) before the list of Bricks is here: it is looked at once the list comes
        myBricksStore.subscribe(() => look(get(brickComputers))),
        brickComputers.subscribe((views) => look(views)),
        endingHeld.subscribe(hold),
    ];
    const onVisibility = () => follow();
    document.addEventListener("visibilitychange", onVisibility);
    const recheck = setInterval(() => {
        if (document.visibilityState === "hidden") return;
        for (const id of mine()) if (!following.has(id)) void loadBrickComputer(id);
    }, OFF_RECHECK_MS);

    return () => {
        stopped = true;
        unsubscribers.forEach((unsubscribe) => unsubscribe());
        document.removeEventListener("visibilitychange", onVisibility);
        clearInterval(recheck);
        following.forEach((release) => release());
        following.clear();
        if (endTimer) clearTimeout(endTimer);
        toSay.length = 0;
        ended.set(undefined);
        endingHeld.set(false);
    };
}
