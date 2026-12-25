/**
 * On a phone the chat drops to its lowest height when you move to a room from it, so the room shows.
 */
import { get } from "svelte/store";
import { gameSceneStore } from "../../Stores/GameSceneStore";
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
    unsubscribers.push(
        gameSceneStore.subscribe((scene) => {
            if (arrived || !scene || scene === leaving) return;
            arrived = true;
            clearTimeout(timer);
            timer = setTimeout(stop, REOPENS_WITHIN_MS);
        })
    );
    unsubscribers.push(
        chatSheetSnapStore.subscribe((rest) => {
            if (done || !arrived || rest === "peek") return;
            stop();
            chatSheetSnapStore.set("peek");
        })
    );
}
