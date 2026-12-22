import { derived, writable } from "svelte/store";
import type { Readable } from "svelte/store";
import type { FriendRequest } from "@workadventure/messages";
import { blackListManager } from "../../WebRtc/BlackListManager";
import { friendsStore } from "./FriendsStore";
import type { FriendsState } from "./FriendsStore";

/**
 * The friend request to show on the card that arrives over the game. Each request shows there once per device; it
 * stays in People › Requests either way.
 */
const SEEN_KEY = "seenFriendRequests";
const SEEN_MAX = 100;

const keyOf = (request: FriendRequest) => `${request.uuid}|${request.at}`;

export function createRequestArrival(friends: Readable<FriendsState>) {
    const showing = writable<string | undefined>(undefined);
    const seen = new Set<string>(readSeen());

    // Not unsubscribing is ok: one for the app's lifetime.
    //eslint-disable-next-line svelte/no-ignored-unsubscribe
    friends.subscribe((state) => {
        if (state.status !== "ready") return;
        // Someone blocked on the map (kept in this browser) gets no card, as with invites.
        const fresh = state.list.incoming.filter(
            (request) => !seen.has(keyOf(request)) && !blackListManager.isBlackListed(request.uuid)
        );
        if (fresh.length === 0) return;
        for (const request of fresh) seen.add(keyOf(request));
        writeSeen([...seen].slice(-SEEN_MAX));
        // Several at once: the newest has the card, the others wait in Requests.
        showing.set(keyOf(fresh.reduce((newest, request) => (request.at > newest.at ? request : newest))));
    });

    const card = derived([friends, showing], ([$friends, $showing]) => {
        if (!$showing || $friends.status === "signedOut") return undefined;
        return $friends.list?.incoming.find((request) => keyOf(request) === $showing);
    });

    return {
        subscribe: card.subscribe,
        dismiss(): void {
            showing.set(undefined);
        },
    };
}

function readSeen(): string[] {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
        return Array.isArray(kept) ? kept.filter((key): key is string => typeof key === "string") : [];
    } catch {
        return [];
    }
}

function writeSeen(keys: string[]): void {
    try {
        localStorage.setItem(SEEN_KEY, JSON.stringify(keys));
    } catch (e) {
        console.warn("Friends: could not keep which requests were shown", e);
    }
}

export const requestArrivalStore = createRequestArrival(friendsStore);
