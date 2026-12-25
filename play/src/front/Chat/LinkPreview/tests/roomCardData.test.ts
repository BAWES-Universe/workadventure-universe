import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";

const orbit = vi.hoisted(() => ({
    signedIn: true,
    adminOrigin: "https://orbit.example" as string | null,
    getRoomCard: vi.fn(),
    getLiveView: vi.fn(),
    accountChanged: () => {},
    onIdentityChange(listener: () => void) {
        this.accountChanged = listener;
        return () => {};
    },
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: orbit }));
const scene = vi.hoisted(() => ({ store: undefined as unknown }));
vi.mock("../../../Stores/GameSceneStore", () => {
    scene.store = writable<unknown>(undefined);
    return { gameSceneStore: scene.store };
});

vi.mock("../../../Connection/ConnectionManager", () => ({ connectionManager: { applications: [] } }));

import { forgetRoomCardAnswers, LIVE_EVERY_MS, roomCardAnswer, roomLiveViewStore } from "../roomCardData";
import { bodyShownWithCard } from "../ChatLinkKind";

describe("roomCardAnswer", () => {
    beforeEach(() => {
        forgetRoomCardAnswers();
        orbit.getRoomCard.mockReset();
    });

    it("asks once for the cards of one room", async () => {
        orbit.getRoomCard.mockResolvedValue({ status: "unavailable" });
        expect(await roomCardAnswer("/@/a/b/c")).toEqual({ status: "unavailable" });
        expect(await roomCardAnswer("/@/a/b/c")).toEqual({ status: "unavailable" });
        expect(orbit.getRoomCard).toHaveBeenCalledTimes(1);
    });

    it("forgets what another account was told", async () => {
        orbit.getRoomCard.mockResolvedValue({ status: "unavailable" });
        await roomCardAnswer("/@/a/b/c");
        orbit.accountChanged();
        await roomCardAnswer("/@/a/b/c");
        expect(orbit.getRoomCard).toHaveBeenCalledTimes(2);
    });

    it("asks again after no answer", async () => {
        orbit.getRoomCard.mockResolvedValue(undefined);
        expect(await roomCardAnswer("/@/a/b/c")).toBeUndefined();
        expect(await roomCardAnswer("/@/a/b/c")).toBeUndefined();
        expect(orbit.getRoomCard).toHaveBeenCalledTimes(2);
    });
});

describe("roomLiveViewStore", () => {
    let visibility = "visible";

    beforeEach(() => {
        vi.useFakeTimers();
        visibility = "visible";
        orbit.signedIn = true;
        orbit.getLiveView.mockReset().mockResolvedValue({ available: true, places: [] });
        vi.stubGlobal("document", {
            get visibilityState() {
                return visibility;
            },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("shares one request between cards and stops with the last one", async () => {
        const first = roomLiveViewStore.subscribe(() => {});
        const second = roomLiveViewStore.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(0);
        expect(orbit.getLiveView).toHaveBeenCalledTimes(1);
        expect(get(roomLiveViewStore)).toEqual({ available: true, places: [] });
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS);
        expect(orbit.getLiveView).toHaveBeenCalledTimes(2);
        first();
        second();
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS * 3);
        expect(orbit.getLiveView).toHaveBeenCalledTimes(2);
    });

    it("asks nothing while the tab is hidden, or for a guest", async () => {
        visibility = "hidden";
        const stop = roomLiveViewStore.subscribe(() => {});
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS * 2);
        visibility = "visible";
        orbit.signedIn = false;
        await vi.advanceTimersByTimeAsync(LIVE_EVERY_MS * 2);
        stop();
        expect(orbit.getLiveView).not.toHaveBeenCalled();
    });
});

describe("a room link in a message's text", () => {
    afterEach(() => {
        orbit.adminOrigin = "https://orbit.example";
        vi.unstubAllGlobals();
    });

    it("is left to its card when it ends the message", () => {
        vi.stubGlobal("window", { location: { origin: "https://universe.example" } });
        expect(bodyShownWithCard("come say hi https://universe.example/@/a/b/c")).toBe("come say hi");
    });

    it("stays where there is no Orbit to ask", () => {
        vi.stubGlobal("window", { location: { origin: "https://universe.example" } });
        orbit.adminOrigin = null;
        const body = "come say hi https://universe.example/@/a/b/c";
        expect(bodyShownWithCard(body)).toBe(body);
    });
});
