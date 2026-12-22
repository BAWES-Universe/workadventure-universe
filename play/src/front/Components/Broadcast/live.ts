import { get } from "svelte/store";
import type { Unsubscriber } from "svelte/store";
import { analyticsClient } from "../../Administration/AnalyticsClient";
import type { BroadcastReach } from "../../Stores/BroadcastStore";
import { broadcastReachInfoStore } from "../../Stores/BroadcastStore";
import {
    currentLiveStreamingSpaceStore,
    liveBroadcastStore,
    megaphoneSpacesStore,
    requestedMegaphoneStore,
} from "../../Stores/MegaphoneStore";
import { streamingMegaphoneStore } from "../../Stores/MediaStore";
import type { SpaceInterface } from "../../Space/SpaceInterface";
import { reachName } from "./reach";

/** Stops waiting for the server to list this player as live. */
let stopAwaitingLive: (() => void) | undefined;

/** Goes live on the space of that reach: everyone listening on it gets this player's camera, mic or screen. */
export function startLiveBroadcast(reach: BroadcastReach): boolean {
    const space = get(megaphoneSpacesStore).get(reach);
    if (!space) {
        console.warn(`Broadcast: no space joined for the ${reach} reach`);
        return false;
    }
    analyticsClient.startMegaphone();
    currentLiveStreamingSpaceStore.set(space);
    requestedMegaphoneStore.set(true);
    space.startStreaming();
    liveBroadcastStore.set({
        scope: reach,
        reachLabel: reachName(reach, get(broadcastReachInfoStore)),
        startedAt: Date.now(),
    });
    const playUri = window.location.href;
    stopAwaitingLive?.();
    stopAwaitingLive = onceListedAsLive(space, () => tellFriends(playUri));
    return true;
}

/**
 * Runs `then` once, when the server lists this player among those who are live: a Broadcast it refuses lists nobody,
 * so nobody is told. Returns a way to stop waiting.
 */
function onceListedAsLive(space: SpaceInterface, then: () => void): () => void {
    let done = false;
    let unsubscribe: Unsubscriber | undefined = undefined;
    const stop = () => {
        done = true;
        unsubscribe?.();
    };
    unsubscribe = space.usersStore.subscribe((users) => {
        if (done || !users.has(space.mySpaceUserId)) return;
        stop();
        then();
    });
    // Listed already: the store answered before there was anything to unsubscribe with.
    if (done) unsubscribe();
    return stop;
}

/** For "A friend goes live" (#863). Loaded when needed: the service brings far more than a broadcast needs. */
function tellFriends(playUri: string): void {
    import("../../external-modules/bots/services/BotApiService")
        .then(({ botApiService }) => botApiService.reportPushLive(playUri))
        .catch((error) => console.warn("Broadcast: friends were not told", error));
}

/** Ends the live broadcast: the tile and the Live pill go, the bar's buttons lose their ring. */
export function endLiveBroadcast(): void {
    const live = get(liveBroadcastStore);
    if (live) {
        analyticsClient.stopMegaphone();
        // The space that went live, even when it has already left the joined list (a kick forgets it first).
        const space = get(currentLiveStreamingSpaceStore) ?? get(megaphoneSpacesStore).get(live.scope);
        space?.stopStreaming();
    }
    stopAwaitingLive?.();
    stopAwaitingLive = undefined;
    liveBroadcastStore.set(undefined);
    currentLiveStreamingSpaceStore.set(undefined);
    requestedMegaphoneStore.set(false);
    streamingMegaphoneStore.set(false);
}
