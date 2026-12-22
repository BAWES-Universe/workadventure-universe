import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { startLiveBroadcast } from "../live";

const { reportPushLive, space } = vi.hoisted(() => ({
    reportPushLive: vi.fn(() => Promise.resolve()),
    space: { startStreaming: vi.fn(), stopStreaming: vi.fn() },
}));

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
    it("tells Orbit which room, for friends' notifications", async () => {
        expect(startLiveBroadcast("ROOM")).toBe(true);
        await vi.waitFor(() => expect(reportPushLive).toHaveBeenCalledWith(window.location.href));
    });

    it("says nothing when it could not start", async () => {
        reportPushLive.mockClear();
        expect(startLiveBroadcast("WORLD")).toBe(false);
        await vi.dynamicImportSettled();
        expect(reportPushLive).not.toHaveBeenCalled();
    });
});
