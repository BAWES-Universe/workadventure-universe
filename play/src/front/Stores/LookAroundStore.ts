import { writable } from "svelte/store";
import { localUserStore } from "../Connection/LocalUserStore";

/** How many pixels the Look around sheet covers at the bottom of the screen (a phone), so the map overlay can keep the "You" tab clear of it. */
export const lookAroundBottomCoverStore = writable<number>(0);

/** A drag dismisses the hint early. Persist first display independently of whether the player ever drags. */
export const lookAroundDraggedStore = writable(false);

let shown = false;
export function takeLookAroundHint(): boolean {
    if (shown) return false;
    shown = true;
    try {
        if (localUserStore.getLookAroundHintSeen()) return false;
        localUserStore.setLookAroundHintSeen(true);
    } catch {
        // With browser storage unavailable, still show this only once in the running game.
    }
    return true;
}
