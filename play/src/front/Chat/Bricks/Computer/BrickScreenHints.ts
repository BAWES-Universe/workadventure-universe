// The first-time hints under the computer screen on a phone are shown once on a device (watching and being in control each have their own).
const KEY = "universe.brickScreenHint.";

export type HintKind = "watch" | "control";

export function seenHint(kind: HintKind): boolean {
    try {
        return window.localStorage.getItem(KEY + kind) === "1";
    } catch {
        // Storage that is off or full: the hint is shown again next time, which costs nothing
        return false;
    }
}

export function rememberHint(kind: HintKind): void {
    try {
        window.localStorage.setItem(KEY + kind, "1");
    } catch {
        // as above
    }
}
