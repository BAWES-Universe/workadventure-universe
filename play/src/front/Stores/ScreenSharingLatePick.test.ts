import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
});

interface FakeTrack {
    readyState: string;
    onended: (() => void) | null;
    stop(): void;
}

interface Pick {
    tracks: FakeTrack[];
    choose(): void;
    cancel(): void;
}

function fakeTrack(): FakeTrack {
    return {
        readyState: "live",
        onended: null,
        stop() {
            this.readyState = "ended";
        },
    };
}

/** A screen picker that stays open until the test chooses or cancels. */
function installFakePicker(picks: Pick[]) {
    Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
            getDisplayMedia: () =>
                new Promise((resolve, reject) => {
                    const video = fakeTrack();
                    const audio = fakeTrack();
                    picks.push({
                        tracks: [video, audio],
                        choose: () =>
                            resolve({
                                getTracks: () => [video, audio],
                                getVideoTracks: () => [video],
                                getAudioTracks: () => [audio],
                            }),
                        cancel: () => reject(new Error("Permission denied")),
                    });
                }),
            getUserMedia: () => Promise.reject(new Error("not used")),
            enumerateDevices: () => Promise.resolve([]),
            getSupportedConstraints: () => ({}),
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        },
    });
}

const settle = () =>
    new Promise((resolve) => {
        setTimeout(resolve, 0);
    });

describe("a screen pick that answers late", { timeout: 60_000 }, () => {
    let picks: Pick[];

    beforeEach(() => {
        vi.resetModules();
        localStorage.clear();
        picks = [];
        installFakePicker(picks);
    });

    async function sharing() {
        const screen = await import("./ScreenSharingStore");
        const { isSpeakerStore } = await import("./MediaStore");
        isSpeakerStore.set(true);
        const streams: unknown[] = [];
        const unsubscribe = screen.screenSharingLocalStreamStore.subscribe((result) => {
            if (result.type === "success" && result.stream) streams.push(result.stream);
        });
        const start = () => screen.requestedScreenSharingState.enableScreenSharing();
        const stop = () => screen.requestedScreenSharingState.disableScreenSharing();
        const current = () => {
            const result = get(screen.screenSharingLocalStreamStore);
            return result.type === "success" ? result.stream : undefined;
        };
        const requested = () => get(screen.requestedScreenSharingState);
        return { start, stop, current, requested, streams, unsubscribe };
    }

    const states = (pick: Pick) => pick.tracks.map((track) => track.readyState);

    it("shares what is picked while the request stands", async () => {
        const share = await sharing();
        share.start();
        picks[0].choose();
        await settle();
        expect(share.streams).toHaveLength(1);
        expect(states(picks[0])).toEqual(["live", "live"]);
        share.stop();
        expect(states(picks[0])).toEqual(["ended", "ended"]);
        expect(share.current()).toBeUndefined();
        share.unsubscribe();
    });

    it("sends nothing when Stop came before the pick", async () => {
        const share = await sharing();
        share.start();
        share.stop();
        picks[0].choose();
        await settle();
        expect(states(picks[0])).toEqual(["ended", "ended"]);
        expect(share.streams).toHaveLength(0);
        expect(share.requested()).toBe(false);
        share.unsubscribe();
    });

    it("keeps the newer share when the older pick answers after it", async () => {
        const share = await sharing();
        share.start();
        share.stop();
        share.start();
        picks[1].choose();
        await settle();
        const newer = share.current();
        picks[0].choose();
        await settle();
        expect(states(picks[0])).toEqual(["ended", "ended"]);
        expect(states(picks[1])).toEqual(["live", "live"]);
        expect(share.current()).toBe(newer);
        expect(share.streams).toHaveLength(1);
        share.unsubscribe();
    });

    it("keeps the newer request when the older pick is cancelled", async () => {
        const share = await sharing();
        share.start();
        share.stop();
        share.start();
        picks[0].cancel();
        await settle();
        expect(share.requested()).toBe(true);
        picks[1].choose();
        await settle();
        expect(share.streams).toHaveLength(1);
        share.unsubscribe();
    });

    it("sends nothing when both picks answer after the last Stop", async () => {
        const share = await sharing();
        share.start();
        share.stop();
        share.start();
        share.stop();
        picks[1].choose();
        picks[0].choose();
        await settle();
        expect(states(picks[0])).toEqual(["ended", "ended"]);
        expect(states(picks[1])).toEqual(["ended", "ended"]);
        expect(share.streams).toHaveLength(0);
        share.unsubscribe();
    });

    it("releases a pick that answers after the store lost its last listener", async () => {
        const share = await sharing();
        share.start();
        share.unsubscribe();
        picks[0].choose();
        await settle();
        expect(states(picks[0])).toEqual(["ended", "ended"]);
        expect(share.streams).toHaveLength(0);
    });
});
