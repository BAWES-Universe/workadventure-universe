/**
 * How many web page files run in the chat at once. On a phone or tablet, two: each one shares the game's memory and
 * battery, and a row of heavy pages can get the whole game closed. One that is out of view gives its place up first;
 * otherwise a new one waits for a tap, or for a place to come free.
 */
const TOUCH_MAX = 2;

export interface PageSlot {
    inView(): boolean;
    /** Takes the page out of its frame. It must call the release it was given. */
    evict(): void;
}

const running: PageSlot[] = [];
const waiting = new Set<() => void>();

function max(): number {
    return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? TOUCH_MAX : Infinity;
}

/** A place for a page, as the function that gives it back; nothing when all are taken. A tap takes one anyway. */
export function takePageSlot(page: PageSlot, tapped: boolean): (() => void) | undefined {
    let giveUp: PageSlot | undefined;
    if (running.length >= max()) {
        const away = page.inView() ? running.find((other) => !other.inView()) : undefined;
        giveUp = away ?? (tapped ? running[0] : undefined);
        if (!giveUp) return undefined;
    }
    // Counted before the other one goes, so its place is not announced to a waiting page as free.
    running.push(page);
    giveUp?.evict();
    return () => {
        const at = running.indexOf(page);
        if (at < 0) return;
        running.splice(at, 1);
        if (running.length < max()) waiting.forEach((retry) => retry());
    };
}

/** Calls back each time a place comes free, until the function it returns is called. */
export function onPageSlotFree(retry: () => void): () => void {
    waiting.add(retry);
    return () => waiting.delete(retry);
}
