import { get, writable } from "svelte/store";

export interface HomeToast {
    text: string;
    /** What can be done about it, at its end. */
    action?: { label: string; run: () => void };
}

const SHOWN_FOR_MS = 3600;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What happens once the line is gone and nothing was done about it. */
let whenGone: (() => void) | undefined;

const toast = writable<HomeToast | undefined>(undefined);

function goAway(): void {
    clearTimeout(timer);
    toast.set(undefined);
    const done = whenGone;
    whenGone = undefined;
    done?.();
}

/** A short line over the bottom of the screen that goes by itself (HomeToast.svelte): what just happened. */
export const homeToastStore = {
    subscribe: toast.subscribe,
    show(text: string, action?: HomeToast["action"], onGone?: () => void): void {
        // The one before is over, whether its time was up or not.
        goAway();
        whenGone = onGone;
        toast.set({ text, action });
        timer = setTimeout(goAway, SHOWN_FOR_MS);
    },
    /** Its button was pressed. */
    act(): void {
        const action = get(toast)?.action;
        whenGone = undefined;
        goAway();
        action?.run();
    },
    /** The page is left (HomeToast.svelte): that is not undoing. */
    leave: goAway,
};
