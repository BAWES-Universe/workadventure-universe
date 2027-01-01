/**
 * What kind of device a Brick's screen is opened on (item 53), and which of its hints that device has seen. A device whose main
 * pointer is a finger gets zoom, touch and the keyboard row; one with a mouse keeps the screen as it was.
 */

export function isHandheld(): boolean {
    return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

export type ScreenHint = "watch" | "control";

const key = (hint: ScreenHint): string => `brickScreenHint:${hint}`;

export function seenHint(hint: ScreenHint): boolean {
    try {
        return window.localStorage.getItem(key(hint)) === "1";
    } catch {
        // Storage can be refused (private browsing): the hint is shown again, which does no harm
        return false;
    }
}

export function markHintSeen(hint: ScreenHint): void {
    try {
        window.localStorage.setItem(key(hint), "1");
    } catch {
        // as above
    }
}
