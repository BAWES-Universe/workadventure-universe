import { get, writable } from "svelte/store";

/** The tag the admin adds for the person whose own place the room is. */
export const PLACE_OWNER_TAG = "place-owner";

/** Added by the admin while nobody else may walk in without being a member. */
export const PLACE_MEMBERS_ONLY_TAG = "place-members-only";

/** The player's own place, while they stand in it and have not closed its card. */
export const yourPlaceStore = writable<{ roomUrl: string; membersOnly: boolean } | undefined>(undefined);

const closedKey = (roomUrl: string) => `yourPlaceCardClosed:${roomUrl.split(/[?#]/)[0]}`;

export function showYourPlace(roomUrl: string, tags: string[]): void {
    let closed = false;
    try {
        closed = localStorage.getItem(closedKey(roomUrl)) !== null;
    } catch {
        // No storage: the card shows each visit.
    }
    yourPlaceStore.set(
        tags.includes(PLACE_OWNER_TAG) && !closed
            ? { roomUrl, membersOnly: tags.includes(PLACE_MEMBERS_ONLY_TAG) }
            : undefined
    );
}

export function leaveYourPlace(): void {
    yourPlaceStore.set(undefined);
}

/** Closed once, the card does not come back for this room on this device. */
export function closeYourPlaceCard(): void {
    const roomUrl = get(yourPlaceStore)?.roomUrl;
    if (roomUrl === undefined) return;
    try {
        localStorage.setItem(closedKey(roomUrl), "1");
    } catch {
        // Closed for this visit only.
    }
    leaveYourPlace();
}
