/**
 * On a phone the chat drops to its lowest height when you move to a room from it, so the room shows.
 */
import { derived, get } from "svelte/store";
import { gameSceneIsLoadedStore, gameSceneStore } from "../../Stores/GameSceneStore";
import { loaderVisibleStore } from "../../Stores/LoaderStore";
import { chatSheetLayoutStore, chatSheetSnapStore } from "../ChatSheetStore";

/** How long a move may take, and how long after arriving the chat may still open again. */
const GIVE_UP_MS = 30_000;
const REOPENS_WITHIN_MS = 3_000;

/** Call just before moving. */
export function lowerChatForVisit(): void {
    if (!get(chatSheetLayoutStore)) return;
    chatSheetSnapStore.set("peek");

    // Arriving shows the chat anew, at its usual height: it is lowered once more then.
    const leaving = get(gameSceneStore);
    let arrived = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribers: (() => void)[] = [];
    const stop = () => {
        done = true;
        clearTimeout(timer);
        unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
    timer = setTimeout(stop, GIVE_UP_MS);
    const lowerAgain = (rest: unknown) => {
        if (done || !arrived || rest === "peek") return;
        stop();
        chatSheetSnapStore.set("peek");
    };
    unsubscribers.push(chatSheetSnapStore.subscribe(lowerAgain));
    // The new room draws the chat once it is loaded and its loading screen is gone, which may be long after the scene is
    // published: the wait for the chat to open again starts then.
    const newRoomShown = derived(
        [gameSceneStore, gameSceneIsLoadedStore, loaderVisibleStore],
        ([scene, loaded, loading]) => !!scene && scene !== leaving && loaded && !loading
    );
    unsubscribers.push(
        newRoomShown.subscribe((shown) => {
            if (done || arrived || !shown) return;
            arrived = true;
            clearTimeout(timer);
            timer = setTimeout(stop, REOPENS_WITHIN_MS);
            // It may have opened again already, while the scene was still connecting
            lowerAgain(get(chatSheetSnapStore));
        })
    );
}
