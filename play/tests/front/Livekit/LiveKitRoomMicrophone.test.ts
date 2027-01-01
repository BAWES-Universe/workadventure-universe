import type { EventEmitter } from "events";
import { Subject } from "rxjs";
import { writable } from "svelte/store";
import type { Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState, RoomEvent, Track } from "livekit-client";
import type * as LivekitClient from "livekit-client";
import type { LocalStreamStoreValue } from "../../../src/front/Stores/MediaStore";
import type { SpaceInterface } from "../../../src/front/Space/SpaceInterface";
import type { StreamableSubjects } from "../../../src/front/Space/SpacePeerManager/SpacePeerManager";

// livekit-client's own LocalAudioTrack, so that replacing, pausing and resuming happen in the order they really do.
// Only the room (a media server) and the browser's sender are stand-ins.
const { fakeRooms } = vi.hoisted(() => ({ fakeRooms: [] as unknown[] }));

vi.mock("livekit-client", async (importOriginal) => {
    const actual: typeof LivekitClient = await importOriginal();
    const { EventEmitter } = await import("events");
    class FakeRoom extends EventEmitter {
        public state = actual.ConnectionState.Disconnected;
        public remoteParticipants = new Map();
        public localParticipant = {
            permissions: { canPublish: true },
            publishTrack: vi.fn(),
            setTrackSubscriptionPermissions: vi.fn(),
            trackPublications: new Map(),
        };
        public prepareConnection = vi.fn().mockResolvedValue(undefined);
        public connect = vi.fn().mockImplementation(() => {
            this.state = actual.ConnectionState.Connected;
            return Promise.resolve();
        });
        public disconnect = vi.fn().mockResolvedValue(undefined);
        public switchActiveDevice = vi.fn().mockResolvedValue(true);
        constructor() {
            super();
            fakeRooms.push(this);
        }
    }
    return { ...actual, Room: FakeRoom };
});
vi.mock("../../../src/front/Stores/MediaStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        localStreamStore: writable({ type: "success", stream: undefined }),
        speakerSelectedStore: writable(undefined),
        obtainedMediaConstraintStore: writable({ audio: false, video: false }),
    };
});
vi.mock("../../../src/front/Stores/ScreenSharingStore", async () => {
    const { writable } = await import("svelte/store");
    return { screenSharingLocalStreamStore: writable({ type: "success", stream: undefined }) };
});
vi.mock("../../../src/front/Stores/StreamableCollectionStore", () => ({
    SCREEN_SHARE_STARTING_PRIORITY: 0,
    VIDEO_STARTING_PRIORITY: 0,
}));
vi.mock("../../../src/front/Stores/OrderedStreamableCollectionStore", async () => {
    const { writable } = await import("svelte/store");
    return { triggerReorderStore: writable(0) };
});
vi.mock("../../../src/front/Utils/E2EHooks", () => ({
    incrementLivekitRoomCount: vi.fn(),
    decrementLivekitRoomCount: vi.fn(),
}));
vi.mock("../../../src/front/Livekit/LivekitParticipant", () => ({
    LiveKitParticipant: class {
        destroy = vi.fn();
    },
}));

import { setCallMicGate } from "../../../src/front/Space/CallMicGate";
import { LiveKitRoom } from "../../../src/front/Livekit/LiveKitRoom";

let nextTrack = 0;

class FakeMicrophoneTrack extends EventTarget {
    public readonly id = `track-${++nextTrack}`;
    public readonly kind = "audio";
    public readonly label: string;
    public readyState: MediaStreamTrackState = "live";
    public enabled = true;
    public muted = false;
    public readonly copies: FakeMicrophoneTrack[] = [];
    constructor(public readonly device: string) {
        super();
        this.label = device;
    }
    clone() {
        const copy = new FakeMicrophoneTrack(this.device);
        copy.enabled = this.enabled;
        copy.readyState = this.readyState;
        this.copies.push(copy);
        return copy;
    }
    stop() {
        this.readyState = "ended";
    }
    getSettings() {
        return {};
    }
    getConstraints() {
        return {};
    }
}

class FakeMediaStream {
    constructor(private readonly tracks: FakeMicrophoneTrack[] = []) {}
    getTracks() {
        return this.tracks;
    }
    getAudioTracks() {
        return this.tracks;
    }
    getVideoTracks() {
        return [];
    }
}

/** What the people nearby are sent: the sender's track, as a browser applies replaceTrack (in the order asked). */
class FakeSender {
    public readonly transport = { state: "connected" };
    constructor(public track: FakeMicrophoneTrack | null) {}
    replaceTrack(track: FakeMicrophoneTrack | null) {
        return new Promise<void>((resolve) => {
            setTimeout(() => {
                this.track = track;
                resolve();
            }, 0);
        });
    }
}

function microphone(device: string) {
    const track = new FakeMicrophoneTrack(device);
    const stream = new FakeMediaStream([track]) as unknown as MediaStream;
    return { track, value: { type: "success", stream } as LocalStreamStoreValue };
}

const muted: LocalStreamStoreValue = { type: "success", stream: undefined };

function deferred() {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function flush() {
    // Long enough for the publication and the sender's replacements to follow one another
    await new Promise((resolve) => {
        setTimeout(resolve, 50);
    });
}

async function joinedRoom(options: { holdPublication?: boolean } = {}) {
    const localStreamStore: Writable<LocalStreamStoreValue> = writable(muted);
    const obtainedDevices = writable({ audio: true });
    const space = {
        getName: () => "nearby",
        isStreamingStore: writable(true),
        showsCameraToStreamersStore: writable(false),
        usersStore: writable(new Map<string, unknown>()),
        getSpaceUserBySpaceUserId: vi.fn(),
        mySpaceUserId: "me",
    } as unknown as SpaceInterface;
    const streamableSubjects: StreamableSubjects = {
        videoPeerAdded: new Subject(),
        videoPeerRemoved: new Subject(),
        screenSharingPeerAdded: new Subject(),
        screenSharingPeerRemoved: new Subject(),
    };
    const liveKitRoom = new LiveKitRoom(
        "wss://livekit.example.com",
        "token",
        space,
        streamableSubjects,
        writable(new Set<string>()),
        new AbortController().signal,
        writable({ type: "success", stream: undefined }),
        writable(undefined),
        { increment: vi.fn(), decrement: vi.fn() },
        localStreamStore,
        obtainedDevices
    );
    await liveKitRoom.joinRoom();
    const room = fakeRooms[fakeRooms.length - 1] as EventEmitter & {
        state: LivekitClient.ConnectionState;
        localParticipant: {
            publishTrack: ReturnType<typeof vi.fn>;
            trackPublications: Map<string, unknown>;
        };
    };

    // As LocalParticipant.publish does it: a wait for the server, then the sender (already sending), then negotiation
    let sender: FakeSender | undefined;
    const server = deferred();
    const negotiated = deferred();
    if (!options.holdPublication) {
        server.resolve();
        negotiated.resolve();
    }
    room.localParticipant.publishTrack.mockImplementation(async (track: LivekitClient.LocalAudioTrack) => {
        await server.promise;
        sender = new FakeSender(track.mediaStreamTrack as unknown as FakeMicrophoneTrack);
        track.sender = sender as unknown as RTCRtpSender;
        await negotiated.promise;
    });

    /** The device heard nearby, if any. A stopped or disabled track is silence. */
    const heard = () =>
        sender?.track && sender.track.readyState === "live" && sender.track.enabled ? sender.track.device : undefined;

    return {
        liveKitRoom,
        room,
        sender: () => sender,
        obtainedDevices,
        localStreamStore,
        publishTrack: room.localParticipant.publishTrack,
        server,
        negotiated,
        heard,
    };
}

const callStarts = () => setCallMicGate({ spaceName: "call", owner: "bot" });
const callEnds = () => setCallMicGate(undefined);

describe("LiveKitRoom: the microphone nearby and a call with a Brick", () => {
    beforeEach(() => {
        fakeRooms.length = 0;
        vi.stubGlobal("MediaStream", FakeMediaStream);
        // Where livekit-client reads the browser from, to pause a sender as it does on a computer
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
        );
        callEnds();
    });

    afterEach(() => {
        callEnds();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("stays silent when a switch of microphone is still being done as the call starts", async () => {
        const { localStreamStore, heard } = await joinedRoom();
        const first = microphone("first");
        const second = microphone("second");
        localStreamStore.set(first.value);
        await flush();
        expect(heard()).toBe("first");

        localStreamStore.set(second.value);
        callStarts();
        expect(heard()).toBeUndefined();
        await flush();
        expect(heard()).toBeUndefined();

        callEnds();
        await flush();
        expect(heard()).toBe("second");
    });

    it("stays silent when the first publication finishes during the call", async () => {
        const { localStreamStore, heard, server, negotiated } = await joinedRoom({ holdPublication: true });
        localStreamStore.set(microphone("first").value);

        callStarts();
        server.resolve();
        await flush();
        expect(heard()).toBeUndefined();
        negotiated.resolve();
        await flush();
        expect(heard()).toBeUndefined();

        callEnds();
        await flush();
        expect(heard()).toBe("first");
    });

    it("is silent as soon as the call starts while the sender is still negotiating", async () => {
        const { localStreamStore, heard, server } = await joinedRoom({ holdPublication: true });
        localStreamStore.set(microphone("first").value);
        server.resolve();
        await flush();
        expect(heard()).toBe("first");

        callStarts();
        expect(heard()).toBeUndefined();
    });

    it("is heard again after a call that started and ended while it was being published", async () => {
        const { localStreamStore, heard, server, negotiated, publishTrack } = await joinedRoom({
            holdPublication: true,
        });
        localStreamStore.set(microphone("first").value);

        callStarts();
        callEnds();
        server.resolve();
        negotiated.resolve();
        await flush();

        expect(heard()).toBe("first");
        expect(publishTrack).toHaveBeenCalledTimes(1);
    });

    it("is heard again after a call that starts and ends in the same tick", async () => {
        const { localStreamStore, heard } = await joinedRoom();
        localStreamStore.set(microphone("first").value);
        await flush();

        callStarts();
        callEnds();
        await flush();

        expect(heard()).toBe("first");
    });

    it("takes a switch of microphone made while the first one was being published", async () => {
        const { localStreamStore, heard, server, negotiated } = await joinedRoom({ holdPublication: true });
        localStreamStore.set(microphone("first").value);
        localStreamStore.set(microphone("second").value);

        server.resolve();
        negotiated.resolve();
        await flush();

        expect(heard()).toBe("second");
    });

    it("respects a mute made while it was being published, and comes back on unmute", async () => {
        const { localStreamStore, heard, server, negotiated } = await joinedRoom({ holdPublication: true });
        const first = microphone("first");
        localStreamStore.set(first.value);
        localStreamStore.set(muted);

        server.resolve();
        negotiated.resolve();
        await flush();
        expect(heard()).toBeUndefined();

        // The same kept track coming back
        localStreamStore.set(first.value);
        await flush();
        expect(heard()).toBe("first");
    });

    it("is silent as soon as it is muted, though the stream that drops the microphone comes later", async () => {
        const { localStreamStore, obtainedDevices, heard } = await joinedRoom();
        const first = microphone("first");
        localStreamStore.set(first.value);
        await flush();

        // A background effect is redrawing the camera: the stream keeps listing the microphone meanwhile
        first.track.enabled = false;
        obtainedDevices.set({ audio: false });

        expect(heard()).toBeUndefined();
        // Something else hands the same stream over again before the new one is ready
        localStreamStore.set(first.value);
        await flush();
        expect(heard()).toBeUndefined();

        first.track.enabled = true;
        obtainedDevices.set({ audio: true });
        localStreamStore.set(first.value);
        await flush();
        expect(heard()).toBe("first");
    });

    it("keeps one microphone publication after a full reconnect", async () => {
        const { room, localStreamStore, heard, publishTrack, sender } = await joinedRoom();
        localStreamStore.set(microphone("first").value);
        await flush();
        const published = publishTrack.mock.calls[0][0] as LivekitClient.LocalAudioTrack;

        // As LocalParticipant.republishAllTracks does it: unpublished, then the same track published again
        room.state = ConnectionState.Reconnecting;
        room.emit(RoomEvent.LocalTrackUnpublished, { source: Track.Source.Microphone, track: published });
        room.localParticipant.trackPublications.set("mic", { source: Track.Source.Microphone, track: published });
        room.state = ConnectionState.Connected;
        room.emit(RoomEvent.Reconnected);
        await flush();

        expect(publishTrack).toHaveBeenCalledTimes(1);
        expect(heard()).toBe("first");
        expect(sender()?.track).toBe(published.mediaStreamTrack);
    });

    it("is heard through another microphone after the first one is unplugged", async () => {
        const { localStreamStore, heard, publishTrack } = await joinedRoom();
        localStreamStore.set(microphone("first").value);
        await flush();
        // What livekit-client does when the device of a track we handed it goes away
        await (publishTrack.mock.calls[0][0] as LivekitClient.LocalAudioTrack).mute();

        localStreamStore.set(microphone("second").value);
        await flush();

        expect(heard()).toBe("second");
    });

    it("never stops or disables the device's own track, and stops every copy it made", async () => {
        const { liveKitRoom, localStreamStore } = await joinedRoom();
        const first = microphone("first");
        localStreamStore.set(first.value);
        await flush();
        callStarts();
        await flush();
        callEnds();
        await flush();

        liveKitRoom.destroy();

        expect(first.track.readyState).toBe("live");
        expect(first.track.enabled).toBe(true);
        expect(first.track.copies.map((copy) => copy.readyState)).toEqual(["ended", "ended"]);
    });
});
