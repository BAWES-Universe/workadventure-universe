/**
 * What a peer connection really sends to the people nearby while a call with a Brick has the microphone, against the real
 * simple-peer (only the browser's senders are faked).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { RTCPeerConnection } from "webrtc-polyfill";
import type { LocalStreamStoreValue } from "../../Stores/MediaStore";
import { setCallMicGate } from "../../Space/CallMicGate";
import { obtainedMediaConstraintStore } from "../../Stores/MediaStore";
import type { SpaceInterface } from "../../Space/SpaceInterface";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
import { RemotePeer } from "../RemotePeer";

class FakeStream {
    constructor(private readonly tracks: { kind: string; id: string }[]) {}
    addEventListener() {}
    removeEventListener() {}
    getTracks() {
        return [...this.tracks];
    }
    getVideoTracks() {
        return this.tracks.filter((track) => track.kind === "video");
    }
    getAudioTracks() {
        return this.tracks.filter((track) => track.kind === "audio");
    }
}

const microphone = { kind: "audio", id: "mic" };
const camera = { kind: "video", id: "cam" };
const stream = (...tracks: { kind: string; id: string }[]) => new FakeStream(tracks) as unknown as MediaStream;
const success = (value: MediaStream): LocalStreamStoreValue => ({ type: "success", stream: value });

const brickCall = { spaceName: "call__abc", owner: "bot" as const };

const peers: RemotePeer[] = [];

/** The senders of the last connection made: what each one carries now. */
let senders: { track: unknown }[] = [];

/** simple-peer keeps its own book of senders; the browser's part is only to hold a track each. */
function fakeSenders() {
    const prototype = RTCPeerConnection.prototype as unknown as {
        addTrack(track: unknown): unknown;
        removeTrack(sender: { track: unknown }): void;
    };
    vi.spyOn(prototype, "addTrack").mockImplementation((track) => {
        const sender = {
            track,
            replaceTrack(next: unknown) {
                sender.track = next;
                return Promise.resolve();
            },
        };
        senders.push(sender);
        return sender;
    });
    vi.spyOn(prototype, "removeTrack").mockImplementation((sender) => {
        sender.track = null;
    });
}

function nearby(local: ReturnType<typeof writable<LocalStreamStoreValue>>, type: "video" | "screenSharing" = "video") {
    const space = {
        isStreamingStore: writable(true),
        showsCameraToStreamersStore: writable(false),
        getName: () => "garden#circle",
        getSpaceUserBySpaceUserId: () => undefined,
        emitPrivateMessage: () => {},
    } as unknown as SpaceInterface;
    const apparent = writable({ audio: true, video: true });
    const peer = new RemotePeer(
        { userId: "them" },
        false,
        space,
        [],
        false,
        local,
        type,
        "them",
        writable(new Set<string>()),
        () => {},
        apparent,
        1
    );
    peers.push(peer);
    const sent = () => senders.map((sender) => sender.track).filter((track) => track !== null);
    return { peer, sent, apparent };
}

describe("what a peer nearby is sent while a call with a Brick has the microphone", () => {
    beforeEach(() => {
        senders = [];
        vi.stubGlobal("MediaStream", FakeStream);
        fakeSenders();
    });
    afterEach(() => {
        setCallMicGate(undefined);
        obtainedMediaConstraintStore.set({ audio: false, video: false });
        for (const peer of peers.splice(0)) peer.destroy();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("sends the same microphone again when the call is over", () => {
        const { sent } = nearby(writable(success(stream(microphone))));
        expect(sent()).toEqual([microphone]);
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
        setCallMicGate(undefined);
        expect(sent()).toEqual([microphone]);
        // And again for the next call
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
        setCallMicGate(undefined);
        expect(sent()).toEqual([microphone]);
    });

    it("stops a microphone that was turned on after we started sending", () => {
        const local = writable(success(stream(camera)));
        const { sent } = nearby(local);
        local.set(success(stream(camera, microphone)));
        expect(sent()).toEqual([camera, microphone]);
        // The camera is turned off, then the call starts: nothing may go on to the people nearby
        local.set(success(stream(microphone)));
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
    });

    it("stops the microphone when the devices are in error as the call starts", () => {
        const local = writable<LocalStreamStoreValue>(success(stream(microphone)));
        const { sent } = nearby(local);
        local.set({ type: "error", error: new Error("The other microphone could not be opened") });
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
    });

    it("puts exactly the devices back when they change after a script's sound", () => {
        const local = writable(success(stream(camera)));
        const { peer, sent } = nearby(local);
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        obtainedMediaConstraintStore.set({ audio: true, video: true });
        local.set(success(stream(camera, microphone)));
        const sound = { kind: "audio", id: "sound" };
        peer.dispatchStream(stream(sound));
        // The same devices told again do not cut the sound
        local.set(success(stream(camera, microphone)));
        expect(sent()).toEqual([sound]);
        // A browser would play only the sound's track if the microphone were added beside it
        const other = { kind: "audio", id: "other-mic" };
        local.set(success(stream(camera, other)));
        expect(sent()).toEqual([camera, other]);
        const lastTold = told.mock.calls.at(-1)?.[0] as Uint8Array;
        expect(new TextDecoder().decode(lastTold)).toContain('"video":true');
        // And again, for the next sound
        peer.dispatchStream(stream(sound));
        expect(sent()).toEqual([sound]);
        local.set(success(stream(camera, microphone)));
        expect(sent()).toEqual([camera, microphone]);
        setCallMicGate(brickCall);
        expect(sent()).toEqual([camera]);
        setCallMicGate(undefined);
        expect(sent()).toEqual([camera, microphone]);
    });

    it("lets a script's long sound run while you mute, and gives the microphone back when you unmute", () => {
        const local = writable(success(stream(camera, microphone)));
        const { peer, sent } = nearby(local);
        const sound = { kind: "audio", id: "sound" };
        peer.dispatchStream(stream(sound));
        local.set(success(stream(camera)));
        local.set(success(stream()));
        expect(sent()).toEqual([sound]);
        local.set(success(stream(microphone)));
        expect(sent()).toEqual([microphone]);
    });

    it("does not show you unmuted when the camera ends a sound clip while you are muted", () => {
        const local = writable(success(stream(microphone)));
        const { peer, sent, apparent } = nearby(local);
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        peer.dispatchStream(stream({ kind: "audio", id: "sound" }));
        local.set(success(stream()));
        obtainedMediaConstraintStore.set({ audio: false, video: true });
        local.set(success(stream(camera)));
        expect(sent()).toEqual([camera]);
        const lastTold = () => new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array);
        expect(lastTold()).toContain('"audio":false');
        // The apparent store says audio for as long as the clip lasts, and may say so just after
        apparent.set({ audio: true, video: true });
        expect(lastTold()).toContain('"audio":false');
    });

    it("keeps saying a screen share has a picture while the camera is off", () => {
        const { peer, apparent } = nearby(writable(success(stream(camera))), "screenSharing");
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        apparent.set({ audio: true, video: true });
        expect(new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array)).toContain('"video":true');
    });

    it("shows you muted to people who get only your camera while a call has the microphone", () => {
        obtainedMediaConstraintStore.set({ audio: true, video: true });
        const { peer, sent } = nearby(writable(success(stream(camera, microphone))));
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        const lastTold = () => new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array);
        setCallMicGate(brickCall);
        expect(sent()).toEqual([camera]);
        expect(lastTold()).toContain('"audio":false');
        setCallMicGate(undefined);
        expect(lastTold()).toContain('"audio":true');
    });

    it("does not promise a camera while a script's sound has taken its place", () => {
        const { peer } = nearby(writable(success(stream(camera))));
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        peer.dispatchStream(stream({ kind: "audio", id: "sound" }));
        setCallMicGate(brickCall);
        expect(new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array)).toContain('"video":false');
    });

    it("does not promise a camera when nothing at all is being sent", () => {
        obtainedMediaConstraintStore.set({ audio: true, video: true });
        const local = writable<LocalStreamStoreValue>(success(stream(camera, microphone)));
        const { peer, sent } = nearby(local);
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        const lastTold = () => new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array);
        local.set({ type: "error", error: new Error("The other microphone could not be opened") });
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
        expect(lastTold()).toContain('"video":false');
        setCallMicGate(undefined);
        local.set(success(stream(camera, microphone)));
        expect(sent()).toEqual([camera, microphone]);
        expect(lastTold()).toContain('"audio":true,"video":true');
    });

    it("does the same for a sound played before we had sent anything", () => {
        const local = writable<LocalStreamStoreValue>({ type: "error", error: new Error("No device yet") });
        const { peer, sent } = nearby(local);
        peer.dispatchStream(stream({ kind: "audio", id: "sound" }));
        local.set(success(stream(microphone)));
        expect(sent()).toEqual([microphone]);
    });

    it("keeps a second sound playing over the same devices", () => {
        const local = writable(success(stream(microphone)));
        const { peer, sent } = nearby(local);
        peer.dispatchStream(stream({ kind: "audio", id: "sound" }));
        const second = { kind: "audio", id: "second" };
        peer.dispatchStream(stream(second));
        local.set(success(stream(microphone)));
        expect(sent()).toEqual([second]);
    });

    it("keeps saying there is sound when a call starts while a script streams it with your mic off", () => {
        const local = writable(success(stream(camera)));
        const { peer, sent, apparent } = nearby(local);
        // A streamed sound is not a sound clip: the apparent store knows nothing of it
        apparent.set({ audio: false, video: true });
        const told = vi.spyOn(peer, "write").mockImplementation(() => {});
        const sound = { kind: "audio", id: "sound" };
        peer.dispatchStream(stream(sound));
        setCallMicGate(brickCall);
        expect(sent()).toEqual([sound]);
        const lastTold = new TextDecoder().decode(told.mock.calls.at(-1)?.[0] as Uint8Array);
        expect(lastTold).toContain('"audio":true');
        expect(lastTold).toContain('"video":false');
    });

    it("sends the devices again when they change after a sound, and a call still stops them all", () => {
        const local = writable<LocalStreamStoreValue>(success(stream(microphone)));
        const { peer, sent } = nearby(local);
        local.set(success(stream()));
        peer.dispatchStream(stream({ kind: "audio", id: "sound" }));
        local.set(success(stream(microphone)));
        expect(sent()).toEqual([microphone]);
        peer.dispatchStream(stream({ kind: "audio", id: "another" }));
        local.set(success(stream(camera, microphone)));
        expect(sent()).toEqual([camera, microphone]);
        setCallMicGate(brickCall);
        expect(sent()).toEqual([camera]);
    });

    it("gives the microphone back after a call in which a script played a sound", () => {
        const { peer, sent } = nearby(writable(success(stream(microphone))));
        setCallMicGate(brickCall);
        const sound = { kind: "audio", id: "sound" };
        peer.dispatchStream(stream(sound));
        expect(sent()).toEqual([sound]);
        setCallMicGate(undefined);
        expect(sent()).toEqual([microphone]);
        setCallMicGate(brickCall);
        expect(sent()).toEqual([]);
    });
});
