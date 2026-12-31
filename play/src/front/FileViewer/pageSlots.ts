import { writable } from "svelte/store";

/**
 * How many web page files run in the chat at once. On a phone or tablet, two: each one shares the game's memory and
 * battery, and a row of heavy pages can get the whole game closed. Only a page the person never touched gives its
 * place up on its own; one they have used is closed only if they say so.
 */
const TOUCH_MAX = 2;

/** Changes whenever which page would close may have changed, so a waiting card can name it. */
export const pageChanges = writable(0);
export const pagesChanged = () => pageChanges.update((count) => count + 1);

export interface PageSlot {
    inView(): boolean;
    /** When the person last did something in the page (a tap, a key); undefined if they never have. */
    usedAt(): number | undefined;
    /** What to call the page when asking about it. */
    name(): string;
    /** Takes the page out of its frame. It must call the release it was given. */
    evict(): void;
}

const running: PageSlot[] = [];
const waiting = new Set<() => void>();

function max(): number {
    return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? TOUCH_MAX : Infinity;
}

/** The page never touched that gives its place up to this one without a word, if there is one. */
function untouchedFor(page: PageSlot, tapped: boolean): PageSlot | undefined {
    const untouched = running.filter((other) => other.usedAt() === undefined);
    const away = page.inView() ? untouched.find((other) => !other.inView()) : undefined;
    return away ?? (tapped ? untouched[0] : undefined);
}

/** A place for a page, as the function that gives it back; nothing when none can be had without asking. */
export function takePageSlot(page: PageSlot, tapped: boolean): (() => void) | undefined {
    let giveUp: PageSlot | undefined;
    if (running.length >= max()) {
        giveUp = untouchedFor(page, tapped);
        if (!giveUp) return undefined;
    }
    // Counted before the other one goes, so its place is not announced to a waiting page as free.
    running.push(page);
    giveUp?.evict();
    pagesChanged();
    return () => {
        const at = running.indexOf(page);
        if (at < 0) return;
        running.splice(at, 1);
        pagesChanged();
        if (running.length < max()) waiting.forEach((retry) => retry());
    };
}

/** When every place holds a page the person has used, the one used longest ago: the one to ask about. */
export function pageToAskAbout(): PageSlot | undefined {
    if (running.length < max() || running.some((page) => page.usedAt() === undefined)) return undefined;
    return [...running].sort((one, other) => (one.usedAt() ?? 0) - (other.usedAt() ?? 0))[0];
}

/** The page that a tap on this one's Run would close, or ask about. */
export function pageToClose(page: PageSlot): PageSlot | undefined {
    if (running.length < max()) return undefined;
    return untouchedFor(page, true) ?? pageToAskAbout();
}

/** The person agreed to close it. Nothing happens to a page that has stopped since it was asked about. */
export function closePage(page: PageSlot): void {
    if (running.includes(page)) page.evict();
}

/** Calls back each time a place comes free, until the function it returns is called. */
export function onPageSlotFree(retry: () => void): () => void {
    waiting.add(retry);
    return () => waiting.delete(retry);
}
