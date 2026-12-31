import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import { callMicGate, gatedMicrophoneState, setCallMicGate } from "../../Space/CallMicGate";
import { streamToSend } from "../../Space/StreamToSend";
import { inConversation, privateGate, routedCameraState, routedScreen } from "./PrivateMediaRoutes";
import { createPrivateMedia, MEDIA_RECOVERY_MS } from "./PrivateMediaSession";

const active = { callId: "lilac", phase: "active", spaceName: "private-call-lilac", muted: false };
const mic = { kind: "audio" };
const camera = { kind: "video" };
class TestStream {
    constructor(private tracks: { kind: string }[]) {}
    getAudioTracks() {
        return this.tracks.filter((track) => track.kind === "audio");
    }
    getVideoTracks() {
        return this.tracks.filter((track) => track.kind === "video");
    }
}
const stream = new TestStream([mic, camera]) as unknown as MediaStream;
const input = writable({ type: "success" as const, stream });

function publisher(name: string, attendee = false) {
    return streamToSend(input, {
        isStreamingStore: writable(!attendee),
        showsCameraToStreamersStore: writable(attendee),
        getName: () => name,
    });
}

function tracks(output: ReturnType<typeof publisher>) {
    const result = get(output);
    return result?.type === "success" ? result.stream : undefined;
}

function fixture() {
    const ready = writable(false);
    const deps = {
        microphone: writable(true),
        camera: writable(true),
        screen: writable(true),
        endBrick: vi.fn(() => setCallMicGate(undefined)),
        endCall: vi.fn(),
        toggleMute: vi.fn(),
        join: vi.fn((_registry: string, name: string, _signal: AbortSignal) => Promise.resolve(name)),
        leave: vi.fn((_registry: string, _name: string) => Promise.resolve(undefined)),
        watch: vi.fn((_space: string, onReady: (up: boolean) => void) => ready.subscribe(onReady)),
        status: vi.fn(),
    };
    return { deps, ready, session: createPrivateMedia(deps) };
}

describe("Private call media", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal("MediaStream", TestStream);
    });

    afterEach(() => {
        privateGate.set(undefined);
        setCallMicGate(undefined);
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("withdraws the actual microphone track from an existing bubble before joining and restores it after leave", async () => {
        const { session, deps } = fixture();
        const nearby = publisher("garden#circle");
        const call = publisher(active.spaceName);
        const observed: boolean[] = [];
        const off = nearby.subscribe((output) =>
            observed.push(output?.type === "success" && !!output.stream?.getAudioTracks().length)
        );
        expect(tracks(nearby)?.getAudioTracks()).toEqual([mic]);
        session.sync(active, "room");
        expect(tracks(nearby)).toBeUndefined();
        expect(tracks(call)).toBeUndefined();
        await Promise.resolve();
        expect(tracks(call)?.getAudioTracks()).toEqual([mic]);
        expect(tracks(call)?.getVideoTracks()).toEqual([]);
        expect(get(gatedMicrophoneState("garden#circle", deps.microphone))).toBe(false);
        session.sync({ ...active, muted: true }, "room");
        // Muted: the call keeps a stream with nothing in it, so unmuting can send the microphone again
        expect(tracks(call)?.getAudioTracks()).toEqual([]);
        expect(tracks(call)?.getVideoTracks()).toEqual([]);
        session.sync(undefined, "room");
        await Promise.resolve();
        expect(tracks(call)).toBeUndefined();
        expect(tracks(nearby)?.getAudioTracks()).toEqual([mic]);
        expect(observed).toEqual([true, false, true]);
        expect(deps.leave).toHaveBeenCalledOnce();
        off();
        session.destroy();
    });

    it("keeps camera and screen opt-in, even when walking into a meeting, a stage audience or a new bubble", async () => {
        const { session, deps } = fixture();
        session.sync(active, "room");
        await Promise.resolve();
        expect(get(deps.screen)).toBe(false);
        expect(get(deps.camera)).toBe(false);
        deps.camera.set(true);
        deps.screen.set(true);
        expect(tracks(publisher(active.spaceName))?.getVideoTracks()).toEqual([camera]);
        expect(get(routedScreen(active.spaceName, input))).toEqual(get(input));
        for (const name of ["garden#group", "area__meeting", "area__stage"]) {
            expect(tracks(publisher(name, name === "area__stage"))).toBeUndefined();
            expect(get(routedScreen(name, input))).toEqual({ type: "success", stream: undefined });
            expect(get(routedCameraState(name, deps.camera))).toBe(false);
            expect(inConversation(name, get(privateGate))).toBe(false);
        }
        session.destroy();
        await Promise.resolve();
        expect(get(deps.screen)).toBe(false);
        expect(get(routedScreen(active.spaceName, input))).toEqual({ type: "success", stream: undefined });
    });

    it("keeps a Brick on a ring, ends it on answer, and gives the next tapped Brick the microphone", async () => {
        const { session, deps } = fixture();
        const brick = { owner: "bot" as const, spaceName: "call__sun" };
        setCallMicGate(brick);
        session.sync({ ...active, phase: "incoming" }, "room");
        expect(deps.endBrick).not.toHaveBeenCalled();
        expect(get(callMicGate)).toEqual(brick);
        session.sync(active, "room");
        await Promise.resolve();
        expect(deps.endBrick).toHaveBeenCalledOnce();
        setCallMicGate(undefined);
        expect(get(callMicGate)?.owner).toBe("private");
        session.brickStarted();
        setCallMicGate(brick);
        await Promise.resolve();
        expect(get(callMicGate)).toEqual(brick);
        expect(deps.endCall).toHaveBeenCalledOnce();
        session.destroy();
    });

    it("never lets a late join retake the microphone after a handoff", async () => {
        const { session, deps } = fixture();
        session.sync(active, "room");
        session.sync({ ...active, phase: "elsewhere" }, "room");
        await Promise.resolve();
        expect(deps.join.mock.calls[0][2].aborted).toBe(true);
        expect(deps.leave).toHaveBeenCalledWith("room", active.spaceName);
        expect(get(privateGate)).toBeUndefined();
        expect(deps.watch).not.toHaveBeenCalled();
        session.destroy();
    });

    it("recovers after a lost link, then ends once if the next break exceeds the grace period", async () => {
        const { session, deps, ready } = fixture();
        session.sync(active, "room");
        await Promise.resolve();
        ready.set(true);
        ready.set(false);
        expect(deps.status).toHaveBeenLastCalledWith("reconnecting");
        vi.advanceTimersByTime(MEDIA_RECOVERY_MS - 1);
        ready.set(true);
        vi.advanceTimersByTime(MEDIA_RECOVERY_MS);
        expect(deps.endCall).not.toHaveBeenCalled();
        ready.set(false);
        vi.advanceTimersByTime(MEDIA_RECOVERY_MS);
        expect(deps.endCall).toHaveBeenCalledOnce();
        expect(deps.status).toHaveBeenLastCalledWith("failed");
        session.destroy();
    });

    it("retries a failed join without publishing nearby and only opens the new space after rotation", async () => {
        const { session, deps } = fixture();
        deps.join.mockRejectedValueOnce(new Error("Unavailable"));
        session.sync(active, "room");
        await vi.advanceTimersByTimeAsync(1000);
        expect(deps.join).toHaveBeenCalledTimes(2);
        expect(tracks(publisher("garden#circle"))).toBeUndefined();
        session.sync({ ...active, phase: "reconnecting", spaceName: "" }, undefined);
        expect(tracks(publisher(active.spaceName))).toBeUndefined();
        const rotated = { ...active, spaceName: "private-call-clover" };
        session.sync(rotated, "another room");
        await Promise.resolve();
        expect(tracks(publisher(active.spaceName))).toBeUndefined();
        expect(tracks(publisher(rotated.spaceName))?.getAudioTracks()).toEqual([mic]);
        session.destroy();
    });
});
