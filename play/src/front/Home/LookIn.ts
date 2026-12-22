import type { Readable } from "svelte/store";
import { writable } from "svelte/store";

/**
 * Looking in: the player sees a room live, with its chat and the people in it, without being in it. Nobody sees them,
 * no conversation starts and their camera and microphone stay off, until they press Walk in. Leave brings them back to
 * looking in.
 *
 * False unless something asks for it (see HomeStart): whoever arrives the usual way is in the room at once, as ever.
 */
const { subscribe, set } = writable(false);
export const lookingInStore: Readable<boolean> = { subscribe };

const WALKED_IN_KEY = "walkedIntoRoom";

/** The room this tab walked into, kept while the tab lives: reloading the page then puts the player back in it. */
export function walkedIntoRoom(): string | undefined {
    try {
        return sessionStorage.getItem(WALKED_IN_KEY) ?? undefined;
    } catch (e) {
        console.warn("Could not read which room this tab walked into", e);
        return undefined;
    }
}

function rememberWalkedInto(roomId: string | undefined): void {
    try {
        if (roomId === undefined) sessionStorage.removeItem(WALKED_IN_KEY);
        else sessionStorage.setItem(WALKED_IN_KEY, roomId);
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
