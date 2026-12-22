import { writable } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { endLiveBroadcast, startLiveBroadcast } from "../live";

const { reportPushLive, space, listed } = vi.hoisted(() => {
    // The people the server lists as live, as Space.usersStore gives them.
    const users = new Map<string, unknown>();
    const listeners = new Set<(value: Map<string, unknown>) => void>();
    return {
        reportPushLive: vi.fn(() => Promise.resolve()),
        listed: {
            add: (id: string) => {
                users.set(id, {});
                listeners.forEach((listener) => listener(users));
            },
            clear: () => users.clear(),
        },
        space: {
            startStreaming: vi.fn(),
            stopStreaming: vi.fn(),
            mySpaceUserId: "me",
            usersStore: {
                subscribe: (listener: (value: Map<string, unknown>) => void) => {
                    listeners.add(listener);
                    listener(users);
                    return () => listeners.delete(listener);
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
        listed.clear();
        reportPushLive.mockClear();
    });

    it("tells Orbit which room, once the server lists this player as live", async () => {
        expect(startLiveBroadcast("ROOM")).toBe(true);
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();

        listed.add("me");
        listed.add("someone-else");
        await vi.waitFor(() => expect(reportPushLive).toHaveBeenCalledWith(window.location.href));
        expect(reportPushLive).toHaveBeenCalledTimes(1);
    });

    it("tells Orbit at once when the player is listed already", async () => {
        listed.add("me");
        startLiveBroadcast("ROOM");
        await vi.waitFor(() => expect(reportPushLive).toHaveBeenCalledTimes(1));
    });

    it("says nothing when the server never lists them, or they stopped first", async () => {
        startLiveBroadcast("ROOM");
        listed.add("someone-else");
        endLiveBroadcast();
        listed.add("me");
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });

    it("says nothing when it could not start", async () => {
        expect(startLiveBroadcast("WORLD")).toBe(false);
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });
});
