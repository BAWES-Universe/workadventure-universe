import { writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { endLiveBroadcast, startLiveBroadcast } from "../live";

const { reportPushLive, space, joined } = vi.hoisted(() => {
    // What Space.observeUserJoined gives: each person the server lists as live from now on.
    const listeners = new Set<(user: { spaceUserId: string }) => void>();
    return {
        reportPushLive: vi.fn(() => Promise.resolve()),
        joined: (spaceUserId: string) => listeners.forEach((listener) => listener({ spaceUserId })),
        space: {
            startStreaming: vi.fn(),
            stopStreaming: vi.fn(),
            mySpaceUserId: "me",
            observeUserJoined: {
                subscribe: (listener: (user: { spaceUserId: string }) => void) => {
                    listeners.add(listener);
                    return { unsubscribe: () => listeners.delete(listener) };
                },
            },
        },
    };
});

vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: { reportPushLive } }));
vi.mock("../../../Administration/AnalyticsClient", () => ({
    analyticsClient: { startMegaphone: vi.fn(), stopMegaphone: vi.fn() },
}));
vi.mock("../../../Stores/BroadcastStore", () => ({ broadcastReachInfoStore: writable({}) }));
vi.mock("../../../Stores/MegaphoneStore", () => ({
    currentLiveStreamingSpaceStore: writable(undefined),
    liveBroadcastStore: writable(undefined),
    megaphoneSpacesStore: writable(new Map([["ROOM", space]])),
    requestedMegaphoneStore: writable(false),
}));
vi.mock("../../../Stores/MediaStore", () => ({ streamingMegaphoneStore: writable(false) }));
vi.mock("../reach", () => ({ reachName: () => "This room" }));

describe("going live", () => {
    beforeEach(() => {
        endLiveBroadcast();
        reportPushLive.mockClear();
    });

    it("tells Orbit which room, once the server lists this player as live", async () => {
        window.history.replaceState(null, "", `/@/universe/world/room?from=${"x".repeat(3000)}#entry`);
        expect(startLiveBroadcast("ROOM")).toBe(true);
        joined("someone-else");
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();

        joined("me");
        joined("me");
        // The room alone: Orbit refuses a link over 2,000 characters.
        await vi.waitFor(() =>
            expect(reportPushLive).toHaveBeenCalledWith(`${window.location.origin}/@/universe/world/room`)
        );
        expect(reportPushLive).toHaveBeenCalledTimes(1);
    });

    it("does not take the listing of an earlier Broadcast for the new one", async () => {
        startLiveBroadcast("ROOM");
        joined("me");
        await vi.waitFor(() => expect(reportPushLive).toHaveBeenCalledTimes(1));
        reportPushLive.mockClear();

        // Stopped and started again before the server answered: the old entry is still there, no new one arrives.
        endLiveBroadcast();
        startLiveBroadcast("ROOM");
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });

    it("says nothing when they stopped before being listed", async () => {
        startLiveBroadcast("ROOM");
        endLiveBroadcast();
        joined("me");
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });

    it("says nothing when it could not start", async () => {
        expect(startLiveBroadcast("WORLD")).toBe(false);
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });
});
