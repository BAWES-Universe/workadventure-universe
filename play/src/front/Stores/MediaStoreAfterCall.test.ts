import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
});

/** A browser whose microphone can be made to fail, noting each time it is asked for it. */
function installFakeDevices(devices: { broken: boolean; asked: number }) {
    const newStream = (constraints: MediaStreamConstraints) => {
        const tracks = (["audio", "video"] as const)
            .filter((kind) => constraints[kind])
            .map((kind) => ({
                kind,
                readyState: "live",
                enabled: true,
                getSettings: () => ({}),
                stop() {
                    this.readyState = "ended";
                },
            }));
        return {
            getAudioTracks: () => tracks.filter((track) => track.kind === "audio"),
            getVideoTracks: () => tracks.filter((track) => track.kind === "video"),
            getTracks: () => tracks,
            addTrack: (track: (typeof tracks)[number]) => tracks.push(track),
            removeTrack: (track: (typeof tracks)[number]) => {
                const index = tracks.indexOf(track);
                if (index >= 0) tracks.splice(index, 1);
            },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        };
    };
    Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
            getUserMedia: (constraints: MediaStreamConstraints) => {
                if (constraints.audio) devices.asked += 1;
                if (constraints.audio && devices.broken) {
                    return Promise.reject(new DOMException("Could not start audio source", "NotReadableError"));
                }
                return Promise.resolve(newStream(constraints));
            },
            enumerateDevices: () =>
                Promise.resolve([
                    { deviceId: "mic", kind: "audioinput", label: "Microphone", groupId: "a", toJSON: () => ({}) },
                ]),
            getSupportedConstraints: () => ({ deviceId: true }),
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        },
    });
}

describe("the microphone when a call lets go of it", { timeout: 60_000 }, () => {
    let devices: { broken: boolean; asked: number };

    beforeEach(() => {
        vi.resetModules();
        devices = { broken: false, asked: 0 };
        installFakeDevices(devices);
        Object.defineProperty(navigator, "userAgent", {
            value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
            configurable: true,
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    async function onACall() {
        const media = await import("./MediaStore");
        const { myMicrophoneStore } = await import("./MyMediaStore");
        const gate = await import("../Space/CallMicGate");
        vi.useFakeTimers();
        myMicrophoneStore.set(true);
        media.requestedMicrophoneState.enableMicrophone();
        const unsubscribe = media.localStreamStore.subscribe(() => undefined);
        const wait = () => vi.advanceTimersByTimeAsync(15_000);
        await wait();
        gate.setCallMicGate({ spaceName: "call", owner: "bot" });
        const breakMicrophone = async () => {
            devices.broken = true;
            media.requestedMicrophoneDeviceIdStore.set("other-microphone");
            await wait();
            expect(get(media.localStreamStore).type).toBe("error");
        };
        return { media, gate, wait, breakMicrophone, unsubscribe };
    }

    const hangUps = [
        { how: "hung up", next: undefined },
        { how: "put on hold", next: { spaceName: "call", owner: "people" as const } },
    ];

    it.each(hangUps)("is asked for again when a call that met a device error is $how", async ({ next }) => {
        const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
        await breakMicrophone();
        devices.broken = false;
        devices.asked = 0;

        gate.setCallMicGate(next);
        await wait();

        expect(devices.asked).toBe(1);
        const value = get(media.localStreamStore);
        expect(value.type === "success" && value.stream?.getAudioTracks().length).toBe(1);
        unsubscribe();
    });

    it("is asked for again when a call with a friend that met a device error is over", async () => {
        const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
        const { privateGate } = await import("../Chat/Calls/PrivateMediaRoutes");
        gate.setCallMicGate(undefined);
        await wait();
        privateGate.set({ owner: "private", spaceName: "friend", muted: false, camera: false, screen: false });
        await breakMicrophone();
        devices.broken = false;
        devices.asked = 0;

        privateGate.set(undefined);
        await wait();

        expect(devices.asked).toBe(1);
        expect(get(media.localStreamStore).type).toBe("success");
        unsubscribe();
    });

    it("is not left off by a browser storage that refuses to be written", async () => {
        const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
        await breakMicrophone();
        devices.broken = false;
        devices.asked = 0;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        });

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(1);
        expect(get(media.requestedMicrophoneState)).toBe(true);
        unsubscribe();
    });

    it("stays an error, asked for once, when the microphone is still broken", async () => {
        const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
        await breakMicrophone();
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(1);
        expect(get(media.localStreamStore).type).toBe("error");
        unsubscribe();
    });

    it("is not asked for again when nothing failed", async () => {
        const { gate, wait, unsubscribe } = await onACall();
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(0);
        unsubscribe();
    });

    it("is left off for someone who muted during the call", async () => {
        const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
        await breakMicrophone();
        media.requestedMicrophoneState.disableMicrophone();
        await wait();
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(0);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        unsubscribe();
    });
});
