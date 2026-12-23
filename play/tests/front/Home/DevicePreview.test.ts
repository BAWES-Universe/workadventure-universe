import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localUserStore } from "../../../src/front/Connection/LocalUserStore";
import { devicesWereAsked, keepDevices, openDevices, startDevicesOn } from "../../../src/front/Home/DevicePreview";
import {
    requestedCameraDeviceIdStore,
    requestedCameraState,
    requestedMicrophoneDeviceIdStore,
    requestedMicrophoneState,
} from "../../../src/front/Stores/MediaStore";

vi.hoisted(() => Object.assign(window, { env: {} }));

const nothing = { camera: false, microphone: false };

describe("the camera and the microphone before the first room", () => {
    beforeEach(() => {
        localStorage.clear();
        requestedCameraState.disableWebcam();
        requestedMicrophoneState.disableMicrophone();
        requestedCameraDeviceIdStore.set(undefined);
        requestedMicrophoneDeviceIdStore.set(undefined);
    });

    it("asks once on a device, whatever the answer was", () => {
        expect(devicesWereAsked()).toBe(false);
        requestedCameraState.disableWebcam();
        keepDevices({}, nothing);
        expect(devicesWereAsked()).toBe(true);
    });

    it("walks in with the ones that were shown", () => {
        startDevicesOn();
        keepDevices({ camera: "cam", microphone: "mic" }, nothing);
        expect(get(requestedCameraState)).toBe(true);
        expect(get(requestedCameraDeviceIdStore)).toBe("cam");
        expect(localUserStore.getPreferredVideoInputDevice()).toBe("cam");
        expect(get(requestedMicrophoneDeviceIdStore)).toBe("mic");
        expect(localUserStore.getPreferredAudioInputDevice()).toBe("mic");
    });

    it("leaves off what was turned off, and what the browser does not allow", () => {
        startDevicesOn();
        requestedCameraState.disableWebcam();
        keepDevices({ camera: "cam", microphone: "mic" }, { camera: false, microphone: true });
        expect(get(requestedCameraState)).toBe(false);
        expect(get(requestedMicrophoneState)).toBe(false);
        expect(get(requestedCameraDeviceIdStore)).toBeUndefined();
        expect(localUserStore.getPreferredVideoInputDevice()).toBe("");
        expect(localUserStore.getPreferredAudioInputDevice()).toBe("");
    });

    it("keeps on what was still opening", () => {
        startDevicesOn();
        keepDevices({}, nothing);
        expect(get(requestedCameraState)).toBe(true);
        expect(get(requestedMicrophoneState)).toBe(true);
    });
});

describe("opening them for a page of settings", () => {
    class Stream {
        constructor(private tracks: string[] = []) {}
        getTracks() {
            return this.tracks;
        }
    }
    const answer = (camera: string | undefined, microphone: string | undefined) =>
        vi.fn(({ video, audio }: { video: unknown; audio: unknown }) => {
            const problem = (video ? camera : undefined) ?? (audio ? microphone : undefined);
            if (problem) return Promise.reject(new DOMException("no", problem));
            return Promise.resolve(new Stream([...(video ? ["picture"] : []), ...(audio ? ["sound"] : [])]));
        });
    const open = async (getUserMedia: ReturnType<typeof answer>) => {
        vi.stubGlobal("MediaStream", Stream);
        vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
        const { stream, ...rest } = await openDevices({ camera: true, microphone: true });
        return { tracks: stream.getTracks(), ...rest };
    };
    afterEach(() => vi.unstubAllGlobals());

    it("asks for both at once, so the browser asks once", async () => {
        const getUserMedia = answer(undefined, undefined);
        expect(await open(getUserMedia)).toEqual({ tracks: ["picture", "sound"], blocked: nothing, failed: nothing });
        expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it("still hears someone without a camera, and says so apart from one that is not allowed", async () => {
        expect(await open(answer("NotFoundError", undefined))).toEqual({
            tracks: ["sound"],
            blocked: nothing,
            failed: { camera: true, microphone: false },
        });
        expect(await open(answer("NotAllowedError", "NotReadableError"))).toEqual({
            tracks: [],
            blocked: { camera: true, microphone: false },
            failed: { camera: false, microphone: true },
        });
    });
});
