import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
});

describe("screen sharing while the browser storage cannot be read", { timeout: 60_000 }, () => {
    let tracks: { kind: string; readyState: string; onended: null; stop(): void }[];

    beforeEach(() => {
        vi.resetModules();
        tracks = ["video", "audio"].map((kind) => ({
            kind,
            readyState: "live",
            onended: null,
            stop() {
                this.readyState = "ended";
            },
        }));
        Object.defineProperty(navigator, "userAgent", {
            value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
            configurable: true,
        });
        Object.defineProperty(navigator, "mediaDevices", {
            configurable: true,
            value: {
                getDisplayMedia: () => Promise.resolve({ getTracks: () => tracks }),
                enumerateDevices: () => Promise.resolve([]),
                getSupportedConstraints: () => ({}),
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
            },
        });
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new DOMException("The operation is insecure.", "SecurityError");
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("starts, and ends every track when stopped", async () => {
        const { isSpeakerStore } = await import("./MediaStore");
        const screen = await import("./ScreenSharingStore");
        const unsubscribe = screen.screenSharingLocalStreamStore.subscribe(() => undefined);
        isSpeakerStore.set(true);

        screen.requestedScreenSharingState.enableScreenSharing();
        await vi.waitFor(() => {
            const value = get(screen.screenSharingLocalStreamStore);
            expect(value.type === "success" && value.stream).toBeTruthy();
        });
        screen.requestedScreenSharingState.disableScreenSharing();

        expect(tracks.map((track) => track.readyState)).toEqual(["ended", "ended"]);
        unsubscribe();
    });
});
