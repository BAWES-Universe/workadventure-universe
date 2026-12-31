import { derived, writable } from "svelte/store";
import { friendsStore } from "../Stores/FriendsStore";

/** Friend requests that came with the sender's own words ("Ask to meet"), oldest first. */
export const waitingMeetRequests = derived(friendsStore, ($friends) =>
    $friends.status === "signedOut"
        ? []
        : ($friends.list?.incoming ?? []).filter((request) => request.reason).sort((a, b) => a.at.localeCompare(b.at))
);

/** Whose row was opened under Needs you: their card is the one shown, until it is answered. */
export const pickedMeetRequest = writable<string | undefined>(undefined);

/** Said yes here, and the chat would not open yet: kept by person until it does. */
export const unopenedChatsStore = writable(new Map<string, { name: string; opening: boolean }>());
