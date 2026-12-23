import type { Readable } from "svelte/store";
import { writable } from "svelte/store";

/**
 * Looking in: the player sees a room live, who is in it, and hears who broadcasts or speaks on a stage of its map (see
 * HearStage), without being in it. The people in it are told that someone looks in, never who. Its chat, the talk of
 * whoever stands near and the words over their heads come with walking in. No conversation starts and their camera and microphone stay off, until they press Walk in. Leave
 * brings them back to looking in.
 *
 * False unless something asks for it (see HomeStart): whoever arrives the usual way is in the room at once, as ever.
 */
const { subscribe, set } = writable(false);
export const lookingInStore: Readable<boolean> = { subscribe };

/** How many people only look into the room on screen. Never who: the people in it are told the number, no more. */
export const lookersStore = writable(0);

const WALKED_IN_KEY = "walkedIntoRoom";
const LOOKED_IN_KEY = "onlyLookedIn";

/** The room this tab walked into, kept while the tab lives: reloading the page then puts the player back in it. */
export function walkedIntoRoom(): string | undefined {
    try {
        return sessionStorage.getItem(WALKED_IN_KEY) ?? undefined;
    } catch (e) {
        console.warn("Could not read which room this tab walked into", e);
        return undefined;
    }
}

/** Whether this tab only looked in when its page was last open: reloading it must not put the player in the room. */
export function lookedInBefore(): boolean {
    try {
        return sessionStorage.getItem(LOOKED_IN_KEY) !== null;
    } catch (e) {
        console.warn("Could not read whether this tab only looked in", e);
        return false;
    }
}

function rememberWalkedInto(roomId: string | undefined): void {
    try {
        if (roomId === undefined) {
            sessionStorage.removeItem(WALKED_IN_KEY);
            sessionStorage.setItem(LOOKED_IN_KEY, "1");
        } else {
            sessionStorage.setItem(WALKED_IN_KEY, roomId);
            sessionStorage.removeItem(LOOKED_IN_KEY);
        }
    } catch (e) {
        console.warn("Could not keep which room this tab walked into", e);
    }
}

/** From now on this player only looks in the rooms they open. */
export function startLookingIn(): void {
    rememberWalkedInto(undefined);
    set(true);
}

/** From now on this player is in the rooms they open. */
export function stopLookingIn(roomId: string): void {
    rememberWalkedInto(roomId);
    set(false);
}
