import { get, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { userIsConnected } from "../../Stores/MenuStore";
import { parseBrickJob, parseOpenBrickJobs, isOpenBrickJob, type BrickJob } from "./BrickWork";

/**
 * The jobs the person's Bricks have with each other, as Orbit keeps them (game #2277). Orbit sends nothing by itself,
 * so what is on screen is read again every few seconds while it can still change, and no longer once it has ended. One
 * that stopped for want of replies also says what is used up now, so it is read once more when that may have changed.
 */

export const BRICK_WORK_POLL_MS = 4000;
/** The Bricks page while nothing is open: a job started on another device still shows. */
export const BRICK_WORK_IDLE_POLL_MS = 20_000;

/** One job as a card or a link sees it: undefined while it is first read, null when Orbit has none to show. */
export type BrickJobView = BrickJob | null | undefined;

const records = new Map<string, ReturnType<typeof writable<BrickJobView>>>();
const openJobs = writable<BrickJob[]>([]);
export const openBrickJobsStore: Readable<BrickJob[]> = { subscribe: openJobs.subscribe };

/** One read. `latest` says whether its answer is still wanted by the time it arrives. */
type Read = (latest: () => boolean) => Promise<number | undefined>;

interface Loop {
    turn: number;
    holders: number;
    timer?: ReturnType<typeof setTimeout>;
    run: () => Promise<void>;
}
const loops = new Map<string, Loop>();

// Jobs whose record is still to be read: shown as over on the word of a Stop alone, or what is used up may have changed
const unread = new Set<string>();
// Moves on each time what was read is forgotten: an answer to a Stop from before says nothing any more
let era = 0;

function again(loop: Loop, wait: number): void {
    loop.timer = setTimeout(() => void loop.run(), wait);
}

/** An ended job stays ended, but what is used up is worked out each time Orbit reads it. */
function saysWhatIsUsedUp(job: BrickJobView): boolean {
    return job?.status === "ended" && job.reason === "usage";
}

/** Reads such a job once more, while something shows it. */
export function refreshBrickJob(id: string): void {
    const store = records.get(id);
    const loop = loops.get(id);
    if (!store || !loop || !saysWhatIsUsedUp(get(store))) return;
    unread.add(id);
    loop.run().catch((error) => console.error(error));
}

function refreshShown(): void {
    if (document.visibilityState === "hidden") return;
    for (const id of loops.keys()) refreshBrickJob(id);
}

let watching = false;
/**
 * Forgets what was read when the person signs out, or the game moves to another account or Orbit in place, and reads it
 * again for what is still on screen. Set up on the first follow, so a page that follows nothing watches nothing.
 */
function watchAccount(): void {
    if (watching) return;
    watching = true;
    // Announced while the service is still taking the new account in, so the reading waits a turn
    botApiService.onIdentityChange(() => {
        forget();
        readAgain();
    });
    // Coming back to the game: replies may have been given, or be back, meanwhile. Lives as long as the game too
    // eslint-disable-next-line listeners/no-missing-remove-event-listener
    window.addEventListener("focus", refreshShown);
    // eslint-disable-next-line listeners/no-missing-remove-event-listener
    document.addEventListener("visibilitychange", refreshShown);
    let signedIn = get(userIsConnected);
    // Lives as long as the game: never stopped
    // eslint-disable-next-line svelte/no-ignored-unsubscribe
    userIsConnected.subscribe((now) => {
        if (signedIn && !now) forget();
        else if (!signedIn && now) readAgain();
        signedIn = now;
    });
}

/** Stops every loop and drops what it read, the answers still on their way too. Who follows what stays. */
function forget(): void {
    era += 1;
    unread.clear();
    for (const loop of loops.values()) {
        clearTimeout(loop.timer);
        loop.turn += 1;
    }
    // A card or sheet on screen holds its job's store, so that one is emptied, not replaced
    for (const [id, store] of records) {
        if (loops.has(id)) store.set(undefined);
        else records.delete(id);
    }
    openJobs.set([]);
}

function readAgain(): void {
    for (const loop of loops.values()) {
        clearTimeout(loop.timer);
        again(loop, 0);
    }
}

/** One loop per thing read, however many pieces on screen show it. `read` says how long to wait, or nothing to stop. */
function hold(key: string, read: Read): () => void {
    watchAccount();
    let loop = loops.get(key);
    if (!loop) {
        const made: Loop = {
            holders: 0,
            turn: 0,
            run: async () => {
                clearTimeout(made.timer);
                const turn = ++made.turn;
                // Only the newest read of a loop still in use counts: an older answer that arrives late is dropped, or
                // it would put a finished job back to "Working" with nothing left to read it again
                const latest = () => loops.get(key) === made && made.turn === turn;
                const wait = await read(latest);
                if (latest() && wait !== undefined) again(made, wait);
            },
        };
        loop = made;
        loops.set(key, made);
        made.run().catch((error) => console.error(error));
    }
    const own = loop;
    own.holders += 1;
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        own.holders -= 1;
        if (own.holders > 0) return;
        clearTimeout(own.timer);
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

async function readRecord(id: string, latest: () => boolean): Promise<number | undefined> {
    const store = recordStore(id);
    // A job that ended stays as it was read: nothing to ask
    const known = get(store);
    if (known && !isOpenBrickJob(known) && !unread.has(id)) return undefined;
    try {
        const answer = (await botApiService.getBrickWorkRecord(id)) as { record?: unknown } | null;
        if (!latest()) return undefined;
        const job = parseBrickJob(answer?.record);
        unread.delete(id);
        // Not a record this game understands: the message stays a plain message
        if (!job) {
            store.set(null);
            return undefined;
        }
        store.set(job);
        if (isOpenBrickJob(job)) return BRICK_WORK_POLL_MS;
        // The return time has passed here and Orbit still holds it (the clocks differ, say): read until they agree
        const resumesAt = job.usedUp?.resumesAt;
        if (!resumesAt || Date.parse(resumesAt) > Date.now()) return undefined;
        unread.add(id);
        return BRICK_WORK_IDLE_POLL_MS;
    } catch (error) {
        if (!latest()) return undefined;
        if ((error as { status?: number })?.status === 404) {
            unread.delete(id);
            store.set(null);
            return undefined;
        }
        // Orbit did not answer: what was last read stays on screen, and it is asked again
        console.warn("[BrickWork] Could not read a job", (error as { status?: number })?.status ?? "");
        return BRICK_WORK_POLL_MS * 3;
    }
}

/**
 * Follows one job while something shows it. An ended job that was already read is not asked for again, unless it
 * stopped for want of replies: what is used up is as of when it is shown.
 * Returns the store and the function that lets go.
 */
export function followBrickJob(id: string): { job: Readable<BrickJobView>; release: () => void } {
    const store = recordStore(id);
    const shown = loops.has(id);
    if (saysWhatIsUsedUp(get(store))) unread.add(id);
    // Held even for a job that ended: after another account takes over, what is still on screen is read again
    const release = hold(id, (latest) => readRecord(id, latest));
    // A new loop reads by itself
    if (shown) refreshBrickJob(id);
    return { job: { subscribe: store.subscribe }, release };
}

async function readOpen(latest: () => boolean): Promise<number | undefined> {
    try {
        const jobs = parseOpenBrickJobs(await botApiService.getMyBrickWork());
        if (!latest()) return undefined;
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

/** Orbit answered a Stop with how the job stands now. Shown at once, so a failed read after it takes nothing back. */
function showOver(id: string, answer: unknown): void {
    const status = (answer as { status?: unknown } | null)?.status;
    if (status !== "stopped" && status !== "answered" && status !== "ended") return;
    openJobs.update((jobs) => jobs.filter((job) => job.id !== id));
    const store = records.get(id);
    const known = store && get(store);
    if (!store || !known || !isOpenBrickJob(known)) return;
    unread.add(id);
    store.set({ ...known, status });
}

/**
 * Stop on a job. True when Orbit answered that the job is over. What is on screen is read again either way, so it shows
 * how the job really stands.
 */
export async function stopBrickJob(id: string): Promise<boolean> {
    let stopped = false;
    const pressedIn = era;
    try {
        const answer = await botApiService.stopBrickWork(id);
        if (pressedIn === era) showOver(id, answer);
        stopped = true;
    } catch (error) {
        console.warn("[BrickWork] Could not stop a job", (error as { status?: number })?.status ?? "");
    }
    await Promise.all([loops.get(id)?.run(), loops.get("open")?.run()]);
    return stopped;
}

/**
 * "Ask for more" on a job that stopped for want of replies. When Orbit did not record the ask, the job is read again: there
 * may be room by now, or the ask arrived and only its answer was lost. False only when the ask is wanted and not recorded.
 */
export async function askMoreForBrickJob(id: string): Promise<boolean> {
    const askedIn = era;
    try {
        await botApiService.askMoreForBrickWork(id);
    } catch (error) {
        console.warn("[BrickWork] Could not ask for more", (error as { status?: number })?.status ?? "");
        unread.add(id);
        await loops.get(id)?.run();
        const reread = records.get(id);
        const job = reread && get(reread);
        return !!job && (!job.usedUp || job.usedUp.asked);
    }
    const store = records.get(id);
    const known = store && get(store);
    if (askedIn === era && store && known?.usedUp) store.set({ ...known, usedUp: { ...known.usedUp, asked: true } });
    return true;
}
