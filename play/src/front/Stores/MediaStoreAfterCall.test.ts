import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
    };
});

interface FakeDevices {
    broken: boolean;
    refused: boolean;
    asked: number;
    /** While on, the browser keeps asking until the test answers each request, in turn. */
    hold: boolean;
    waiting: { succeed(): void; fail(error?: Error): void }[];
}

const failure = () => new DOMException("Could not start audio source", "NotReadableError");

/** A browser whose microphone can be made to fail or to answer late, noting each time it is asked for it. */
function installFakeDevices(devices: FakeDevices) {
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
                if (constraints.audio && devices.hold) {
                    return new Promise((resolve, reject) => {
                        devices.waiting.push({
                            succeed: () => resolve(newStream(constraints)),
                            fail: (error: Error = failure()) => reject(error),
                        });
                    });
                }
                if (constraints.audio && devices.refused) {
                    // A browser's DOMException is an Error; the one of this test environment is not
                    return Promise.reject(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));
                }
                if (constraints.audio && devices.broken) {
                    return Promise.reject(failure());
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
    let devices: FakeDevices;

    beforeEach(() => {
        vi.resetModules();
        devices = { broken: false, refused: false, asked: 0, hold: false, waiting: [] };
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

    /** The player picks another microphone, and the browser has not answered yet. */
    async function switchingMicrophone() {
        const call = await onACall();
        devices.hold = true;
        call.media.requestedMicrophoneDeviceIdStore.set("other-microphone");
        await call.wait();
        expect(devices.waiting).toHaveLength(1);
        devices.asked = 0;
        const answer = async (how: "succeed" | "fail") => {
            devices.hold = false;
            devices.waiting.shift()?.[how]();
            await call.wait();
        };
        const microphones = () => {
            const value = get(call.media.localStreamStore);
            return value.type === "success" ? value.stream?.getAudioTracks().length : value.type;
        };
        return { ...call, answer, microphones };
    }

    it.each(hangUps)(
        "is asked for once more when a switch still waiting as the call is $how then fails",
        async ({ next }) => {
            const { gate, wait, answer, microphones, unsubscribe } = await switchingMicrophone();
            gate.setCallMicGate(next);
            await wait();
            expect(devices.asked).toBe(0);

            await answer("fail");

            expect(devices.asked).toBe(1);
            expect(microphones()).toBe(1);
            unsubscribe();
        }
    );

    it("is not asked for again when the waiting switch succeeds", async () => {
        const { gate, answer, microphones, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        await answer("succeed");

        expect(devices.asked).toBe(0);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("is asked for only once when the failure stays", async () => {
        const { gate, answer, microphones, unsubscribe } = await switchingMicrophone();
        devices.broken = true;
        gate.setCallMicGate(undefined);
        await answer("fail");

        expect(devices.asked).toBe(1);
        expect(microphones()).toBe("error");
        unsubscribe();
    });

    it("is not asked for again once muted while waiting", async () => {
        const { media, gate, answer, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        media.requestedMicrophoneState.disableMicrophone();
        await answer("fail");

        expect(devices.asked).toBe(0);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        unsubscribe();
    });

    it("leaves a microphone picked since to answer for itself", async () => {
        const { media, gate, wait, answer, microphones, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        media.requestedMicrophoneDeviceIdStore.set("third-microphone");
        await wait();
        await answer("fail");

        // The one request is the third microphone's own
        expect(devices.asked).toBe(1);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("follows the default microphone tried in place of the one that is gone", async () => {
        const { gate, wait, microphones, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        // The picked one was unplugged: the app falls back to the default by itself, and that fails too
        devices.waiting
            .shift()
            ?.fail(Object.assign(new Error("gone"), { name: "OverconstrainedError", constraint: "deviceId" }));
        await wait();
        expect(devices.asked).toBe(1);
        devices.asked = 0;
        devices.hold = false;

        devices.waiting.shift()?.fail();
        await wait();

        expect(devices.asked).toBe(1);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("waits for a call started meanwhile to let go too", async () => {
        const { gate, wait, answer, microphones, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        gate.setCallMicGate({ spaceName: "call", owner: "bot" });
        await answer("fail");
        expect(devices.asked).toBe(0);

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(1);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("is asked for once after two calls ended while it was waiting", async () => {
        const { gate, answer, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(undefined);
        gate.setCallMicGate({ spaceName: "call", owner: "bot" });
        gate.setCallMicGate(undefined);
        await answer("fail");

        expect(devices.asked).toBe(1);
        unsubscribe();
    });

    it("is asked for once more when first turned on during the call and failing after it", async () => {
        const { media, gate, wait, unsubscribe } = await onACall();
        media.requestedMicrophoneState.disableMicrophone();
        await wait();
        devices.hold = true;
        media.requestedMicrophoneState.enableMicrophone();
        await wait();
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        devices.hold = false;
        devices.waiting.shift()?.fail();
        await wait();

        expect(devices.asked).toBe(1);
        expect(get(media.localStreamStore).type).toBe("success");
        unsubscribe();
    });

    it("is not asked for again after the player refused it", async () => {
        const { media, gate, wait, unsubscribe } = await onACall();
        devices.refused = true;
        media.requestedMicrophoneDeviceIdStore.set("other-microphone");
        await wait();
        expect(get(media.localStreamStore).type).toBe("error");
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(0);
        unsubscribe();
    });
});
