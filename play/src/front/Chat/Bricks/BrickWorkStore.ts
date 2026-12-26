import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../Stores/MenuStore";
import { parseBrickJob, parseOpenBrickJobs, isOpenBrickJob, type BrickJob } from "./BrickWork";

/**
 * The jobs the person's Bricks have with each other, as Orbit keeps them (game #2277). Orbit sends nothing by itself,
 * so what is on screen is read again every few seconds while it can still change, and no longer once it has ended.
 */

export const BRICK_WORK_POLL_MS = 4000;
/** The Bricks page while nothing is open: a job started on another device still shows. */
export const BRICK_WORK_IDLE_POLL_MS = 20_000;

/** One job as a card or a link sees it: undefined while it is first read, null when Orbit has none to show. */
export type BrickJobView = BrickJob | null | undefined;

const records = new Map<string, ReturnType<typeof writable<BrickJobView>>>();
const openJobs = writable<BrickJob[]>([]);
export const openBrickJobsStore: Readable<BrickJob[]> = { subscribe: openJobs.subscribe };

// Counts sign-outs: what was asked for before one changes nothing after it
let generation = 0;

interface Loop {
    holders: number;
    timer?: ReturnType<typeof setTimeout>;
    run: () => Promise<void>;
}
const loops = new Map<string, Loop>();

/** One loop per thing read, however many pieces on screen show it. `read` says how long to wait, or nothing to stop. */
function hold(key: string, read: () => Promise<number | undefined>): () => void {
    let loop = loops.get(key);
    if (!loop) {
        const made: Loop = {
            holders: 0,
            run: async () => {
                clearTimeout(made.timer);
                const wait = await read();
                clearTimeout(made.timer);
                if (loops.get(key) !== made || wait === undefined) return;
                made.timer = setTimeout(() => void made.run(), wait);
            },
        };
        loop = made;
        loops.set(key, made);
        made.run().catch((error) => console.error(error));
    }
    loop.holders += 1;
    let held = true;
    return () => {
        const current = loops.get(key);
        if (!held || !current) return;
        held = false;
        current.holders -= 1;
        if (current.holders > 0) return;
        clearTimeout(current.timer);
        loops.delete(key);
    };
}

function recordStore(id: string) {
    let store = records.get(id);
    if (!store) {
        store = writable<BrickJobView>(undefined);
        records.set(id, store);
    }
    return store;
}

async function readRecord(id: string): Promise<number | undefined> {
    const asked = generation;
    const store = recordStore(id);
    try {
        const answer = (await botApiService.getBrickWorkRecord(id)) as { record?: unknown } | null;
        if (asked !== generation) return undefined;
        const job = parseBrickJob(answer?.record);
        // Not a record this game understands: the message stays a plain message
        if (!job) {
            store.set(null);
            return undefined;
        }
        store.set(job);
        return isOpenBrickJob(job) ? BRICK_WORK_POLL_MS : undefined;
    } catch (error) {
        if (asked !== generation) return undefined;
        if ((error as { status?: number })?.status === 404) {
            store.set(null);
            return undefined;
        }
        // Orbit did not answer: what was last read stays on screen, and it is asked again
        console.warn("[BrickWork] Could not read a job", (error as { status?: number })?.status ?? "");
        return BRICK_WORK_POLL_MS * 3;
    }
}

/**
 * Follows one job while something shows it. An ended job that was already read is not asked for again.
 * Returns the store and the function that lets go.
 */
export function followBrickJob(id: string): { job: Readable<BrickJobView>; release: () => void } {
    const store = recordStore(id);
    const known = get(store);
    const settled = !!known && !isOpenBrickJob(known);
    return { job: { subscribe: store.subscribe }, release: settled ? () => undefined : hold(id, () => readRecord(id)) };
}

async function readOpen(): Promise<number | undefined> {
    const asked = generation;
    try {
        const jobs = parseOpenBrickJobs(await botApiService.getMyBrickWork());
        if (asked !== generation) return undefined;
        if (jobs) openJobs.set(jobs);
    } catch (error) {
        console.warn("[BrickWork] Could not list the open jobs", (error as { status?: number })?.status ?? "");
    }
    return get(openJobs).length > 0 ? BRICK_WORK_POLL_MS : BRICK_WORK_IDLE_POLL_MS;
}

/** Keeps the list of open jobs fresh while the Bricks page shows it. Returns the function that lets go. */
export function followOpenBrickJobs(): () => void {
    return hold("open", readOpen);
}

/**
 * Stop on a job. True when Orbit answered that the job is over. What is on screen is read again either way, so it shows
 * how the job really stands.
 */
export async function stopBrickJob(id: string): Promise<boolean> {
    let stopped = false;
    try {
        await botApiService.stopBrickWork(id);
        stopped = true;
    } catch (error) {
        console.warn("[BrickWork] Could not stop a job", (error as { status?: number })?.status ?? "");
    }
    await Promise.all([loops.get(id)?.run(), loops.get("open")?.run()]);
    return stopped;
}

// Signing out forgets every job read, for as long as the page is open
// eslint-disable-next-line svelte/no-ignored-unsubscribe
userIsConnected.subscribe((connected) => {
    if (connected) return;
    generation += 1;
    for (const loop of loops.values()) clearTimeout(loop.timer);
    loops.clear();
    records.clear();
    openJobs.set([]);
});
