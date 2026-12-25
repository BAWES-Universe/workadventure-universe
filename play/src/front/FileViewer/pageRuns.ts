/**
 * Which web page files run in the chat, so one that froze the game is not run again by itself. A page in a locked
 * frame still shares the game's thread in browsers that do not isolate it: an endless loop then stops everything,
 * and it would happen again each time its chat was opened.
 *
 * Each window of the game keeps its own note of what runs in it, with the time, refreshed while it is alive. A window
 * that is hidden or closed takes its note away; one that froze cannot. A note found at a later start that nobody
 * refreshes any more is from a game that did not end normally: its pages wait for a tap, as does a page the person
 * stopped.
 */
const RUNNING = "universe.pages.running.";
const HELD = "universe.pages.held";
/** The held list keeps the newest ones: it is only there to stop a page from starting by itself. */
const HELD_MAX = 50;
const BEAT_MS = 1000;
/** A note older than this is from a window that stopped: five missed beats. */
const STALE_MS = 5000;

const note = RUNNING + Math.random().toString(36).slice(2);
const mine: string[] = [];
let beat: ReturnType<typeof setInterval> | undefined;
let started = false;

function readJson(key: string): unknown {
    try {
        return JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {
        return null;
    }
}

function strings(list: unknown): string[] {
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

function write(key: string, value: unknown): void {
    try {
        if (value === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage that is full or switched off: pages run as if none had ever been stopped.
    }
}

const heldPages = () => strings(readJson(HELD));

function hold(pages: string[]): void {
    write(HELD, [...heldPages().filter((key) => !pages.includes(key)), ...pages].slice(-HELD_MAX));
}

function forgetNote(): void {
    clearInterval(beat);
    beat = undefined;
    write(note, undefined);
}

/** Writes this window's note, or takes it away when there is nothing running or nobody looking. */
function keepNote(): void {
    if (mine.length === 0 || document.visibilityState === "hidden") {
        forgetNote();
        return;
    }
    write(note, { at: Date.now(), pages: mine });
    beat ??= setInterval(keepNote, BEAT_MS);
}

function notesLeft(): string[] {
    try {
        return Object.keys(localStorage).filter((key) => key.startsWith(RUNNING));
    } catch {
        return [];
    }
}

/** Once per start of the game: what a window that stopped was running is held from now on. */
function start(): void {
    if (started) return;
    started = true;
    for (const key of notesLeft()) {
        const left = readJson(key) as { at?: unknown; pages?: unknown } | null;
        // Another window of the game, still alive.
        if (typeof left?.at === "number" && Date.now() - left.at < STALE_MS) continue;
        hold(strings(left?.pages));
        write(key, undefined);
    }
    // For as long as the game is open: nothing to take off again.
    /* eslint-disable listeners/no-missing-remove-event-listener */
    window.addEventListener("pagehide", forgetNote);
    window.addEventListener("pageshow", keepNote);
    document.addEventListener("visibilitychange", keepNote);
    /* eslint-enable listeners/no-missing-remove-event-listener */
}

/** Whether this page waits for a tap: it was stopped, or was running when the game stopped without closing. */
export function isPageHeld(key: string): boolean {
    start();
    return heldPages().includes(key);
}

export function holdPage(key: string): void {
    start();
    hold([key]);
}

export function releasePage(key: string): void {
    start();
    write(
        HELD,
        heldPages().filter((held) => held !== key)
    );
}

/** Notes that a page runs, until the function it returns is called. */
export function runningPage(key: string): () => void {
    start();
    mine.push(key);
    keepNote();
    return () => {
        const at = mine.indexOf(key);
        if (at < 0) return;
        mine.splice(at, 1);
        keepNote();
    };
}
