import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

vi.mock("../../../../Stores/MediaStore", async () => {
    const { writable } = await import("svelte/store");
    const { subscribe, set } = writable(false);
    const store = { subscribe, enableMicrophone: () => set(true), disableMicrophone: () => set(false) };

    return { requestedMicrophoneState: store };
});
vi.mock("../../../../Stores/MyMediaStore", async () => {
    const { writable } = await import("svelte/store");
    const store = writable(false);

    return { myMicrophoneStore: store };
});
vi.mock("../../../../WebRtc/MediaManager", async () => {
    const { myMicrophoneStore } = await import("../../../../Stores/MyMediaStore");
    return {
        mediaManager: {
            enableMyMicrophone: () => myMicrophoneStore.set(true),
            disableMyMicrophone: () => myMicrophoneStore.set(false),
        },
    };
});

import { startLookingIn, stopLookingIn } from "../../../../Home/LookIn";
import { requestedMicrophoneState } from "../../../../Stores/MediaStore";
import { myMicrophoneStore } from "../../../../Stores/MyMediaStore";
import { callMicrophone } from "../CallMicrophone";

describe("the microphone a call takes and gives back", () => {
    beforeEach(() => {
        requestedMicrophoneState.disableMicrophone();
        myMicrophoneStore.set(false);
    });

    it("in a room, is the person's own choice, as it was", () => {
        stopLookingIn("room");
        myMicrophoneStore.set(true);
        expect(callMicrophone.isOn()).toBe(false);

        callMicrophone.turnOn();
        expect(callMicrophone.isOn()).toBe(true);

        callMicrophone.turnOff();
        expect(get(requestedMicrophoneState)).toBe(false);
        expect(get(myMicrophoneStore)).toBe(true);
    });

    it("is lent to someone who only looks in, whose choice was on, and taken back without changing it", () => {
        startLookingIn();
        requestedMicrophoneState.enableMicrophone();
        expect(callMicrophone.isOn()).toBe(false);

        callMicrophone.turnOn();
        expect(callMicrophone.isOn()).toBe(true);

        callMicrophone.turnOff();
        expect(get(myMicrophoneStore)).toBe(false);
        expect(get(requestedMicrophoneState)).toBe(true);
    });

    it("stays with someone who walked in during the call, as they had chosen it", () => {
        startLookingIn();
        callMicrophone.turnOn();
        stopLookingIn("room");

        callMicrophone.turnOff();
        expect(get(myMicrophoneStore)).toBe(true);
        expect(get(requestedMicrophoneState)).toBe(false);
    });
});
