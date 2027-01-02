import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

// Each test loads the store anew, with import()
import type * as MediaStoreModule from "./MediaStore";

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
    cameraBroken: boolean;
    requests: string[];
    /** Microphones the browser lists besides the default one. */
    listed: string[];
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
                devices.requests.push(`${constraints.audio ? "audio" : ""}${constraints.video ? "video" : ""}`);
                if (constraints.video && devices.cameraBroken) {
                    return Promise.reject(failure());
                }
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
                Promise.resolve(
                    ["mic", ...devices.listed].map((deviceId) => ({
                        deviceId,
                        kind: "audioinput",
                        label: deviceId,
                        groupId: deviceId,
                        toJSON: () => ({}),
                    }))
                ),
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
        // Nothing saved by the test before, whether it finished or not
        localStorage.clear();
        devices = {
            broken: false,
            refused: false,
            cameraBroken: false,
            requests: [],
            listed: [],
            asked: 0,
            hold: false,
            waiting: [],
        };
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

    const microphoneTracks = (media: typeof MediaStoreModule) => {
        const value = get(media.localStreamStore);
        return value.type === "success" ? value.stream?.getAudioTracks() ?? [] : [];
    };

    it("is asked for after the call when it failed during it and the camera was turned on since", async () => {
        const { media, gate, wait, unsubscribe } = await onACall();
        const { myCameraStore } = await import("./MyMediaStore");
        media.requestedMicrophoneState.disableMicrophone();
        await wait();
        devices.broken = true;
        media.requestedMicrophoneState.enableMicrophone();
        await wait();
        devices.broken = false;
        myCameraStore.set(true);
        media.requestedCameraState.enableWebcam();
        await wait();
        expect(get(media.localStreamStore).type).toBe("success");
        expect(microphoneTracks(media)).toHaveLength(0);
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(1);
        expect(microphoneTracks(media)).toHaveLength(1);
        unsubscribe();
    });

    it("is asked for after the call when it failed while a camera request waited behind it", async () => {
        const { media, gate, unsubscribe } = await onACall();
        // Short waits: alone for ten seconds, the camera and the mic are put to rest
        const wait = () => vi.advanceTimersByTimeAsync(500);
        const { myCameraStore } = await import("./MyMediaStore");
        media.requestedCameraState.disableWebcam();
        myCameraStore.set(true);
        media.requestedMicrophoneState.disableMicrophone();
        await wait();
        devices.hold = true;
        media.requestedMicrophoneState.enableMicrophone();
        await wait();
        // The camera's own request queues behind the microphone's, and is answered after it has failed
        media.requestedCameraState.enableWebcam();
        await wait();
        devices.hold = false;
        devices.waiting.shift()?.fail();
        await wait();
        expect(get(media.localStreamStore).type).toBe("success");
        expect(microphoneTracks(media)).toHaveLength(0);
        const asked = devices.asked;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(asked + 1);
        expect(microphoneTracks(media)).toHaveLength(1);
        unsubscribe();
    });

    it.each([
        { camera: "on", turnOn: true },
        { camera: "off", turnOn: false },
    ])("keeps the working microphone when another one fails and the camera is turned $camera", async ({ turnOn }) => {
        const { media, gate, unsubscribe } = await onACall();
        // Short waits: alone for ten seconds, the camera and the mic are put to rest
        const wait = () => vi.advanceTimersByTimeAsync(500);
        const { myCameraStore } = await import("./MyMediaStore");
        // A microphone that is there and cannot be opened: one not listed is given up for the default by itself
        devices.listed = ["other-microphone"];
        // The camera starts the other way round from how it ends up
        if (turnOn) media.requestedCameraState.disableWebcam();
        else media.requestedCameraState.enableWebcam();
        myCameraStore.set(true);
        await wait();
        devices.broken = true;
        media.requestedMicrophoneDeviceIdStore.set("other-microphone");
        await wait();
        expect(get(media.localStreamStore).type).toBe("error");
        devices.broken = false;
        if (turnOn) media.requestedCameraState.enableWebcam();
        else media.requestedCameraState.disableWebcam();
        await wait();
        const [working] = microphoneTracks(media);
        expect(working?.readyState).toBe("live");
        devices.asked = 0;

        gate.setCallMicGate(undefined);
        await wait();

        expect(devices.asked).toBe(0);
        expect(microphoneTracks(media)).toEqual([working]);
        expect(working?.readyState).toBe("live");
        unsubscribe();
    });

    const storageRefusals = [
        { writes: "every write", once: false },
        { writes: "one write", once: true },
    ];

    function refuseStorage(once: boolean) {
        const spy = vi.spyOn(Storage.prototype, "setItem");
        const refuse = () => {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        };
        return once ? spy.mockImplementationOnce(refuse) : spy.mockImplementation(refuse);
    }

    /** The stream is there with its microphone, nothing is left half done, and the button still works on it. */
    async function expectAFullyWorkingMicrophone(media: typeof MediaStoreModule, wait: () => Promise<unknown>) {
        const value = get(media.localStreamStore);
        const track = value.type === "success" ? value.stream?.getAudioTracks()[0] : undefined;
        expect(track?.readyState).toBe("live");
        expect(get(media.batchGetUserMediaStore)).toBe(false);

        media.requestedMicrophoneState.disableMicrophone();
        await wait();

        expect(get(media.requestedMicrophoneState)).toBe(false);
        expect(track?.readyState).toBe("ended");
        const muted = get(media.localStreamStore);
        expect(muted.type === "success" && (muted.stream?.getAudioTracks().length ?? 0)).toBe(0);
    }

    it.each(storageRefusals)(
        "comes back whole after the call when browser storage refuses $writes",
        async ({ once }) => {
            const { media, gate, wait, breakMicrophone, unsubscribe } = await onACall();
            await breakMicrophone();
            devices.broken = false;
            devices.asked = 0;
            refuseStorage(once);

            gate.setCallMicGate(undefined);
            await wait();

            expect(devices.asked).toBe(1);
            expect(get(media.requestedMicrophoneState)).toBe(true);
            await expectAFullyWorkingMicrophone(media, wait);
            unsubscribe();
        }
    );

    it.each(storageRefusals)("comes whole with the camera when browser storage refuses $writes", async ({ once }) => {
        const { media, wait, unsubscribe } = await cameraAndMicrophoneTogether();
        refuseStorage(once);
        devices.hold = false;
        devices.waiting.shift()?.succeed();
        await wait();

        const value = get(media.localStreamStore);
        expect(value.type === "success" && value.stream?.getVideoTracks().length).toBe(1);
        await expectAFullyWorkingMicrophone(media, wait);
        unsubscribe();
    });

    it("still follows a mute after the window is hidden while storage refuses every write", async () => {
        const { media, wait, unsubscribe } = await onACall();
        const value = get(media.localStreamStore);
        const track = value.type === "success" ? value.stream?.getAudioTracks()[0] : undefined;
        refuseStorage(false);
        // Hidden with nobody around, the privacy settings are read while the devices are worked out
        const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        await wait();
        hidden.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await wait();

        media.requestedMicrophoneState.disableMicrophone();
        await wait();

        expect(track?.readyState).toBe("ended");
        unsubscribe();
    });

    const unreadable = [
        {
            what: "every read",
            deny: () =>
                vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
                    throw new DOMException("The operation is insecure.", "SecurityError");
                }),
        },
        {
            what: "the storage itself",
            deny: () =>
                vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
                    throw new DOMException("The operation is insecure.", "SecurityError");
                }),
        },
    ];

    it.each(unreadable)("turns both devices off after the window is hidden while $what is denied", async ({ deny }) => {
        const { media, wait, unsubscribe } = await onACall();
        const { myCameraStore } = await import("./MyMediaStore");
        myCameraStore.set(true);
        media.requestedCameraState.enableWebcam();
        await wait();
        const value = get(media.localStreamStore);
        const tracks = value.type === "success" ? [...(value.stream?.getTracks() ?? [])] : [];
        expect(tracks.map((track) => track.kind).sort()).toEqual(["audio", "video"]);

        const denied = deny();
        const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        await wait();
        hidden.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await wait();

        // Turned off while the storage still cannot be read
        media.requestedMicrophoneState.disableMicrophone();
        media.requestedCameraState.disableWebcam();
        await wait();
        denied.mockRestore();

        const after = get(media.localStreamStore);
        const now = after.type === "success" ? after.stream?.getTracks() ?? [] : [];
        expect([...tracks, ...now].filter((track) => track.readyState === "live")).toEqual([]);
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

    it.each(hangUps)("is not asked for again when the switch succeeds after the call is $how", async ({ next }) => {
        const { gate, answer, microphones, unsubscribe } = await switchingMicrophone();
        gate.setCallMicGate(next);
        await answer("succeed");

        expect(devices.asked).toBe(0);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it.each(hangUps)("is asked for only once when the failure stays after the call is $how", async ({ next }) => {
        const { gate, answer, microphones, unsubscribe } = await switchingMicrophone();
        devices.broken = true;
        gate.setCallMicGate(next);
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

    it("is not opened once the room is left or its map blocks the microphone", async () => {
        const { gate, answer, unsubscribe } = await switchingMicrophone();
        const { myMicrophoneStore } = await import("./MyMediaStore");
        gate.setCallMicGate(undefined);
        myMicrophoneStore.set(false);
        await answer("fail");

        expect(devices.asked).toBe(0);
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

    /** Camera and mic off, a stream already there, then both back at once: one request, held by the browser. */
    async function cameraAndMicrophoneTogether(camera?: string, microphone?: string) {
        const call = await onACall();
        const { media, gate } = call;
        // Short waits: alone for ten seconds, the camera and the mic are put to rest
        const wait = () => vi.advanceTimersByTimeAsync(500);
        const { myCameraStore } = await import("./MyMediaStore");
        gate.setCallMicGate(undefined);
        myCameraStore.set(true);
        media.requestedCameraDeviceIdStore.set(camera);
        if (microphone) media.requestedMicrophoneDeviceIdStore.set(microphone);
        media.requestedMicrophoneState.disableMicrophone();
        media.requestedCameraState.disableWebcam();
        await wait();
        devices.hold = true;
        devices.asked = 0;
        media.batchGetUserMediaStore.startBatch();
        media.requestedMicrophoneState.enableMicrophone();
        media.requestedCameraState.enableWebcam();
        media.batchGetUserMediaStore.commitChanges();
        await wait();
        const fail = async (error?: Error) => {
            devices.hold = false;
            devices.waiting.shift()?.fail(error);
            await wait();
        };
        const microphones = () => {
            const value = get(media.localStreamStore);
            return value.type === "success" ? value.stream?.getAudioTracks().length : value.type;
        };
        return { ...call, wait, fail, microphones };
    }

    const cameraGone = () => Object.assign(new Error("gone"), { name: "OverconstrainedError", constraint: "deviceId" });

    it.each([
        { how: "fails", error: undefined },
        { how: "is no longer there", error: cameraGone() },
    ])("is asked for on its own when the camera asked for with it $how", async ({ error }) => {
        const { fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether(
            error ? "unplugged-camera" : undefined
        );
        await fail(error);

        expect(microphones()).toBe(1);
        unsubscribe();
    });

    const refusal = () => Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });

    it("does not prompt for the microphone again after both were refused, and shows it off", async () => {
        const { media, wait, fail, unsubscribe } = await cameraAndMicrophoneTogether();
        devices.asked = 0;
        await fail(refusal());
        await wait();

        expect(devices.asked).toBe(0);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        expect(get(media.requestedCameraState)).toBe(false);
        unsubscribe();
    });

    it("still asks for a microphone already allowed when the camera beside it is refused", async () => {
        Object.defineProperty(navigator, "permissions", {
            configurable: true,
            value: { query: () => Promise.resolve({ state: "granted" }) },
        });
        const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether();
        devices.asked = 0;
        await fail(refusal());
        await wait();

        expect(devices.asked).toBe(1);
        expect(microphones()).toBe(1);
        expect(get(media.requestedMicrophoneState)).toBe(true);
        unsubscribe();
        Reflect.deleteProperty(navigator, "permissions");
    });

    it("keeps a camera turned on again while the browser was asked about the microphone", async () => {
        let answer: ((permission: { state: string }) => void) | undefined;
        Object.defineProperty(navigator, "permissions", {
            configurable: true,
            value: {
                query: () =>
                    new Promise((resolve) => {
                        answer = resolve;
                    }),
            },
        });
        const { media, wait, fail, unsubscribe } = await cameraAndMicrophoneTogether();
        await fail(refusal());
        media.requestedCameraState.disableWebcam();
        await wait();
        media.requestedCameraState.enableWebcam();
        await wait();
        answer?.({ state: "prompt" });
        await wait();

        expect(get(media.requestedCameraState)).toBe(true);
        unsubscribe();
        Reflect.deleteProperty(navigator, "permissions");
    });

    it("keeps a working microphone when the camera added to it is refused and the browser does not say", async () => {
        const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether();
        devices.hold = false;
        devices.waiting.shift()?.succeed();
        await wait();
        expect(microphones()).toBe(1);

        // Both picked anew: one request for the two, while the microphone in use goes on
        Object.assign(devices, { listed: ["headset"], hold: true });
        media.batchGetUserMediaStore.startBatch();
        media.requestedCameraDeviceIdStore.set("webcam");
        media.requestedMicrophoneDeviceIdStore.set("headset");
        media.batchGetUserMediaStore.commitChanges();
        await wait();
        expect(devices.requests.at(-1)).toBe("audiovideo");
        await fail(refusal());
        await wait();

        expect(microphones()).toBe(1);
        expect(get(media.requestedMicrophoneState)).toBe(true);
        expect(get(media.requestedCameraState)).toBe(false);
        unsubscribe();
    });

    it.each(["together with another microphone", "on its own"])(
        "keeps the microphone heard when the camera, asked for %s, is switched off and then refused",
        async (how) => {
            const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether();
            devices.hold = false;
            devices.waiting.shift()?.succeed();
            await wait();
            media.requestedCameraState.disableWebcam();
            await wait();

            const together = how !== "on its own";
            // The fake browser holds requests for the microphone: one for the camera alone is held here
            let refuseCamera: (() => void) | undefined;
            if (together) {
                Object.assign(devices, { listed: ["headset"], hold: true });
                media.batchGetUserMediaStore.startBatch();
                media.requestedCameraState.enableWebcam();
                media.requestedMicrophoneDeviceIdStore.set("headset");
                media.batchGetUserMediaStore.commitChanges();
            } else {
                vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementationOnce(
                    () =>
                        new Promise((_resolve, reject) => {
                            refuseCamera = () => reject(refusal());
                        })
                );
                media.requestedCameraState.enableWebcam();
            }
            await wait();
            media.requestedCameraState.disableWebcam();
            await wait();
            if (together) await fail(refusal());
            refuseCamera?.();
            await wait();

            expect(microphones()).toBe(1);
            expect(get(media.requestedMicrophoneState)).toBe(true);
            unsubscribe();
        }
    );

    /** The first request of a visit: camera and microphone together, with no stream yet. */
    async function comingIn(permissions?: { camera: string; microphone: string }) {
        Object.defineProperty(navigator, "permissions", {
            configurable: true,
            value: {
                query: ({ name }: { name: "camera" | "microphone" }) =>
                    permissions
                        ? Promise.resolve({ state: permissions[name] })
                        : Promise.reject(new TypeError("not supported")),
            },
        });
        const media = await import("./MediaStore");
        const { myCameraStore, myMicrophoneStore } = await import("./MyMediaStore");
        vi.useFakeTimers();
        const wait = () => vi.advanceTimersByTimeAsync(500);
        // Both off while the stores come up, so that the two are then asked for together
        media.requestedMicrophoneState.disableMicrophone();
        media.requestedCameraState.disableWebcam();
        myMicrophoneStore.set(true);
        myCameraStore.set(true);
        const unsubscribe = media.localStreamStore.subscribe(() => undefined);
        await wait();
        devices.hold = true;
        media.batchGetUserMediaStore.startBatch();
        media.requestedMicrophoneState.enableMicrophone();
        media.requestedCameraState.enableWebcam();
        media.batchGetUserMediaStore.commitChanges();
        await wait();
        expect(devices.requests).toEqual(["audiovideo"]);
        const fail = async (error?: Error) => {
            devices.hold = false;
            devices.waiting.shift()?.fail(error);
            await wait();
            await wait();
        };
        const done = () => {
            unsubscribe();
            Reflect.deleteProperty(navigator, "permissions");
        };
        return { media, wait, fail, done };
    }

    it.each([
        { how: "closed the question", permissions: { camera: "prompt", microphone: "prompt" } },
        { how: "refused both", permissions: { camera: "denied", microphone: "denied" } },
        { how: "refused, in a browser that does not say", permissions: undefined },
    ])("does not ask a second time on the way in when the player $how", async ({ permissions }) => {
        const { media, wait, fail, done } = await comingIn(permissions);
        await fail(refusal());

        expect(devices.requests).toEqual(["audiovideo"]);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        expect(get(media.requestedCameraState)).toBe(false);

        // Turned on by the player: asked once, and heard
        media.requestedMicrophoneState.enableMicrophone();
        await wait();
        expect(devices.requests).toEqual(["audiovideo", "audio"]);
        const value = get(media.localStreamStore);
        expect(value.type === "success" && value.stream?.getAudioTracks().length).toBe(1);
        done();
    });

    it.each([
        { after: "nothing else", went: false, asked: "audiovideo" },
        { after: "the microphone button, off again", went: true, asked: "video" },
    ])("asks with Try again for what the refusal switched off, after $after", async ({ went, asked }) => {
        const { media, wait, fail, done } = await comingIn({ camera: "prompt", microphone: "prompt" });
        const { retryCameraAccess } = await import("./CameraRetryStore");
        await fail(refusal());
        if (went) {
            media.requestedMicrophoneState.enableMicrophone();
            await wait();
            media.requestedMicrophoneState.disableMicrophone();
            await wait();
        }
        devices.requests.length = 0;
        retryCameraAccess();
        await wait();
        await wait();

        expect(devices.requests).toEqual([asked]);
        expect(get(media.requestedMicrophoneState)).toBe(!went);
        expect(get(media.requestedCameraState)).toBe(true);
        done();
    });

    it("asks for the camera alone once the camera has worked since both were refused", async () => {
        const { media, wait, fail, done } = await comingIn({ camera: "prompt", microphone: "prompt" });
        const { retryCameraAccess } = await import("./CameraRetryStore");
        await fail(refusal());
        media.requestedCameraState.enableWebcam();
        await wait();
        media.requestedCameraState.disableWebcam();
        await wait();
        vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementationOnce(() => Promise.reject(refusal()));
        media.requestedCameraState.enableWebcam();
        await wait();
        await wait();
        devices.requests.length = 0;
        retryCameraAccess();
        await wait();

        expect(devices.requests).toEqual(["video"]);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        done();
    });

    it.each([
        {
            how: "only the camera is blocked",
            permissions: { camera: "denied", microphone: "prompt" },
            error: refusal(),
        },
        {
            how: "the microphone is already allowed",
            permissions: { camera: "prompt", microphone: "granted" },
            error: refusal(),
        },
        { how: "a device failed rather than being refused", permissions: undefined, error: undefined },
    ])("asks for the microphone alone on the way in when $how", async ({ permissions, error }) => {
        const { media, fail, done } = await comingIn(permissions);
        await fail(error);

        expect(devices.requests).toEqual(["audiovideo", "audio"]);
        expect(get(media.requestedMicrophoneState)).toBe(true);
        done();
    });

    it("keeps the camera asked for with a microphone that is no longer there", async () => {
        const { media, fail, unsubscribe } = await cameraAndMicrophoneTogether(undefined, "unplugged-microphone");
        await fail(cameraGone());

        const value = get(media.localStreamStore);
        expect(value.type === "success" && value.stream?.getVideoTracks().length).toBe(1);
        expect(value.type === "success" && value.stream?.getAudioTracks().length).toBe(1);
        unsubscribe();
    });

    it("keeps saying so when the default microphone fails too, though the camera works", async () => {
        const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether(
            undefined,
            "unplugged-microphone"
        );
        devices.broken = true;
        await fail(cameraGone());
        await wait();

        expect(microphones()).toBe("error");
        expect(get(media.requestedMicrophoneState)).toBe(true);
        unsubscribe();
    });

    it("is not asked for twice when another microphone was picked meanwhile", async () => {
        const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether();
        media.requestedMicrophoneDeviceIdStore.set("third-microphone");
        await wait();
        await fail();

        // The camera+mic request, then the picked one alone
        expect(devices.asked).toBe(2);
        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("is asked for when the camera was switched off while both were still waiting", async () => {
        const { media, wait, fail, microphones, unsubscribe } = await cameraAndMicrophoneTogether();
        media.requestedCameraState.disableWebcam();
        await wait();
        await fail();

        expect(microphones()).toBe(1);
        unsubscribe();
    });

    it("stays off when muted while both were still waiting", async () => {
        const { media, wait, fail, unsubscribe } = await cameraAndMicrophoneTogether();
        media.requestedMicrophoneState.disableMicrophone();
        await wait();
        devices.asked = 0;
        await fail();

        expect(devices.asked).toBe(0);
        expect(get(media.requestedMicrophoneState)).toBe(false);
        unsubscribe();
    });

    it("asks once more, for both, when the saved microphone is gone and there is no stream yet", async () => {
        devices.hold = true;
        const media = await import("./MediaStore");
        const { myMicrophoneStore, myCameraStore } = await import("./MyMediaStore");
        vi.useFakeTimers();
        const wait = () => vi.advanceTimersByTimeAsync(500);
        const unsubscribe = media.localStreamStore.subscribe(() => undefined);
        await wait();

        media.batchGetUserMediaStore.startBatch();
        myMicrophoneStore.set(true);
        myCameraStore.set(true);
        media.requestedMicrophoneDeviceIdStore.set("unplugged-microphone");
        media.requestedMicrophoneState.enableMicrophone();
        media.requestedCameraState.enableWebcam();
        media.batchGetUserMediaStore.commitChanges();
        await wait();
        devices.hold = false;
        devices.waiting
            .shift()
            ?.fail(Object.assign(new Error("gone"), { name: "OverconstrainedError", constraint: "deviceId" }));
        await wait();

        expect(devices.requests).toEqual(["audiovideo", "audiovideo"]);
        unsubscribe();
    });
});
