import { derived } from "svelte/store";
import { friendsStore } from "../Stores/FriendsStore";

/** Friend requests that came with the sender's own words ("Ask to meet"), oldest first. */
export const waitingMeetRequests = derived(friendsStore, ($friends) =>
    $friends.status === "signedOut"
        ? []
        : ($friends.list?.incoming ?? []).filter((request) => request.reason).sort((a, b) => a.at.localeCompare(b.at))
);
