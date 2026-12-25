/**
 * Which web page files run in the chat, so one that froze the game is not run again by itself. A page in a locked
 * frame still shares the game's thread in browsers that do not isolate it: an endless loop then stops everything,
 * and it would happen again each time its chat was opened. The list of running pages is emptied when the game is
 * closed normally; whatever is still in it at the next start waits for a tap, as does a page the person stopped.
 */
const RUNNING = "universe.pages.running";
const HELD = "universe.pages.held";
/** The held list keeps the newest ones: it is only there to stop a page from starting by itself. */
const HELD_MAX = 50;

function read(key: string): string[] {
    try {
        const list: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
    } catch {
        return [];
    }
}

function write(key: string, list: string[]): void {
    try {
        localStorage.setItem(key, JSON.stringify(list.slice(-HELD_MAX)));
    } catch {
        // Storage that is full or switched off: pages run as if none had ever been stopped.
    }
}

let started = false;

function forgetRunning(): void {
    write(RUNNING, []);
}

/** Once per start of the game: what was still running when it last ended is held from now on. */
function start(): void {
    if (started) return;
    started = true;
    const left = read(RUNNING);
    if (left.length > 0) write(HELD, [...read(HELD).filter((key) => !left.includes(key)), ...left]);
    write(RUNNING, []);
    // For as long as the game is open: nothing to take off again.
    // eslint-disable-next-line listeners/no-missing-remove-event-listener
    window.addEventListener("pagehide", forgetRunning);
}

/** Whether this page waits for a tap: it was stopped, or was running when the game ended without closing. */
export function isPageHeld(key: string): boolean {
    start();
    return read(HELD).includes(key);
}

export function holdPage(key: string): void {
    start();
    write(HELD, [...read(HELD).filter((held) => held !== key), key]);
}

export function releasePage(key: string): void {
    start();
    write(
        HELD,
        read(HELD).filter((held) => held !== key)
    );
}

/** Notes that a page runs, until the function it returns is called. */
export function runningPage(key: string): () => void {
    start();
    write(RUNNING, [...read(RUNNING), key]);
    return () => {
        const list = read(RUNNING);
        const at = list.indexOf(key);
        if (at >= 0) write(RUNNING, [...list.slice(0, at), ...list.slice(at + 1)]);
    };
}
