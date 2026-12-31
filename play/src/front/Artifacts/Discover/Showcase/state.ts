import { get, writable } from "svelte/store";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { openShowcase, type ShowcaseDestination } from "../open";
import { getShowcase, type ShowcaseView } from "./api";

/** The Showcase of the universe the player stands in: null when there is none for them, undefined before it is known. */
export const roomShowcase = writable<ShowcaseView | null | undefined>(undefined);
let asked = 0;
let answeredFor = "";

export async function loadRoomShowcase(): Promise<void> {
    const request = ++asked;
    try {
        const { gameManager } = await import("../../../Phaser/Game/GameManager");
        const roomUrl = gameManager.tryGetCurrentGameScene()?.roomUrl;
        if (!roomUrl) return;
        // Another room or another account: what was there before must not show while this is read
        const who = roomUrl + " " + (localUserStore.getAuthToken() ?? "");
        if (who !== answeredFor) roomShowcase.set(undefined);
        const view = await getShowcase({ roomUrl });
        if (request !== asked) return;
        // eslint-disable-next-line require-atomic-updates -- A newer read has returned above.
        answeredFor = who;
        roomShowcase.set(view);
    } catch {
        // Discover and Rooms work without it
        if (request === asked && get(roomShowcase) === undefined) roomShowcase.set(null);
    }
}

/** What a change or a later read answered, kept for the row and the Rooms panel when it is this universe's. */
export function keepShowcase(universeId: string, view: ShowcaseView | null) {
    if (get(roomShowcase)?.universeId !== universeId) return;
    asked++;
    roomShowcase.set(view);
}

// A guest who taps "Offer your work" signs in first, which loads the game again: this brings them back to the offer.
const PENDING = "showcase:offerAfterSignIn";
const PENDING_MS = 15 * 60 * 1000;

export function rememberOffer(universeId: string, collectionId?: string, offer = true) {
    try {
        sessionStorage.setItem(PENDING, JSON.stringify({ universeId, collectionId, offer, at: Date.now() }));
    } catch {
        // Without storage they sign in and find the Showcase themselves
    }
}

export function resumeOffer() {
    try {
        const stored = sessionStorage.getItem(PENDING);
        if (!stored || !localUserStore.isLogged()) return;
        sessionStorage.removeItem(PENDING);
        const { universeId, collectionId, offer, at } = JSON.parse(stored) as ShowcaseDestination & { at: number };
        if (universeId && Date.now() - at < PENDING_MS) openShowcase({ universeId, collectionId, offer });
    } catch {
        // Nothing to come back to
    }
}
