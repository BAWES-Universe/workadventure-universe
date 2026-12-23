/**
 * Keeps the person's own Bricks' computers read wherever they are in Universe, for the status pill and the line under a
 * Brick's name, and notices when a job that ran is over. Reading is all it does: it never wakes a computer.
 */
import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../../Stores/MenuStore";
import { loadMyBricks, myBricksStore } from "../MyBricksStore";
import { allJobs, holdsComputer, type BrickComputerView } from "./BrickComputer";
import { brickComputerOf, brickComputers, followBrickComputer, loadBrickComputer } from "./BrickComputerStore";
import { endingOf, type JobEnd } from "./JobPill";
import { stoppedHere } from "./StoppedJobs";

/** How long "Done" or "Didn't work" stays: the longest a Material Design snackbar stays (4 to 10 seconds). */
export const END_SHOWN_MS = 10_000;
/** A computer that is off can only be turned on by its person; on another device that is noticed within this time. */
export const OFF_RECHECK_MS = 5 * 60_000;

const ended = writable<JobEnd | undefined>(undefined);
export const jobEndedStore: Readable<JobEnd | undefined> = { subscribe: ended.subscribe };

/** Starts watching; returns the function that stops. One watcher is enough: the pill's host owns it. */
export function watchMyBrickJobs(): () => void {
    let endTimer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    let stopped = false;
    /** The Bricks whose computer is on: followed while the page is in view. */
    const following = new Map<string, () => void>();
    /** The Bricks read at least once. */
    const known = new Set<string>();
    /** The job that had each Brick's computer at the last read. */
    const held = new Map<string, { id: string; title: string }>();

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
                following.set(id, followBrickComputer(id));
            }
        }
    }

    function over(brickId: string, job: { id: string; title: string }, view: BrickComputerView): void {
        botApiService
            .getBrickComputerJobActivity(brickId, job.id)
            .then((answer) => {
                if (stopped || !connected || stoppedHere(brickId, job.id)) return;
                const how = endingOf(answer, view.notice?.jobId === job.id);
                if (!how) return;
                ended.set({ brickId, jobId: job.id, title: job.title, how });
                if (endTimer) clearTimeout(endTimer);
                endTimer = setTimeout(() => ended.set(undefined), END_SHOWN_MS);
            })
            .catch((error) => console.warn("Could not read how a computer job ended", error));
    }

    function look(views: ReadonlyMap<string, BrickComputerView>): void {
        for (const brickId of mine()) {
            const view = views.get(brickId);
            if (!view) continue;
            const before = held.get(brickId);
            if (holdsComputer(view.job)) held.set(brickId, { id: view.job.id, title: view.job.title });
            else held.delete(brickId);
            if (!before) continue;
            // Still on the computer (running, paused or put back in line), or carried on under a new job: it is not over
            const live = allJobs(view);
            if (live.some((job) => job.id === before.id || job.continuesJobId === before.id)) continue;
            over(brickId, before, view);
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
        ended.set(undefined);
    };
}
