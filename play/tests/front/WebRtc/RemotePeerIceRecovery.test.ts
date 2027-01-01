import { get, readable, writable, type Readable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for simple-peer: the real one builds an RTCPeerConnection, which only exists in a browser.
const { fakePeerConnections, FakePeerConnection } = vi.hoisted(() => {
    class FakePeerConnection {
        iceConnectionState: RTCIceConnectionState = "new";
        connectionState: RTCPeerConnectionState = "new";
        restartIce = vi.fn();
        addEventListener = vi.fn();
        removeEventListener = vi.fn();
    }
    return { fakePeerConnections: [] as FakePeerConnection[], FakePeerConnection };
});
type FakePeerConnection = InstanceType<typeof FakePeerConnection>;

vi.mock("@workadventure/simple-peer", async () => {
    const { EventEmitter } = await import("events");
    class FakeSimplePeer extends EventEmitter {
        public _pc: FakePeerConnection | null = new FakePeerConnection();
        public destroyed = false;
        public connected = false;
        public initiator: boolean;
        public negotiate = vi.fn();
        public write = vi.fn();
        public addStream = vi.fn();
        public removeStream = vi.fn();
        public replaceTrack = vi.fn();
        constructor(options: { initiator: boolean }) {
            super();
            this.initiator = options.initiator;
            fakePeerConnections.push(this._pc as FakePeerConnection);
        }
        destroy() {
            this.destroyed = true;
        }
    }
    return { default: FakeSimplePeer };
});
vi.mock("../../../src/front/Stores/MediaStore", () => ({
    obtainedMediaConstraintStore: readable({ audio: true, video: true }),
    videoBandwidthStore: readable("unlimited"),
}));
vi.mock("../../../src/front/Stores/PeerStore", () => ({ volumeProximityDiscussionStore: readable(1) }));
vi.mock("../../../src/front/Phaser/Components/SoundMeter", () => ({ SoundMeter: class {} }));
vi.mock("../../../src/front/Components/Video/utils", () => ({ getSdpTransform: () => (sdp: string) => sdp }));
vi.mock("../../../src/front/Utils/E2EHooks", () => ({
    incrementWebRtcConnectionsCount: vi.fn(),
    decrementWebRtcConnectionsCount: vi.fn(),
}));

import { RemotePeer } from "../../../src/front/WebRtc/RemotePeer";
import type { SpaceInterface } from "../../../src/front/Space/SpaceInterface";
import type { LocalStreamStoreValue } from "../../../src/front/Stores/MediaStore";
import { createPrivateMedia } from "../../../src/front/Chat/Calls/PrivateMediaSession";

function createPeer(initiator: boolean, call?: { name: string; input: Readable<LocalStreamStoreValue> }) {
    const space = {
        getSpaceUserBySpaceUserId: () => ({ name: "Bob", reactiveUser: {} }),
        getName: () => call?.name ?? "room",
        isStreamingStore: writable(!!call),
        showsCameraToStreamersStore: writable(false),
        emitPrivateMessage: vi.fn(),
    } as unknown as SpaceInterface;
    const peer = new RemotePeer(
        { userId: "bob", initiator },
        initiator,
        space,
        [],
        false,
        call?.input ?? readable({ type: "success", stream: undefined }),
        "video",
        "bob",
        readable(new Set<string>()),
        vi.fn(),
        readable({ audio: true, video: !call })
    );
    const pc = fakePeerConnections[fakePeerConnections.length - 1];
    // The peer connected once: from now on, the call is running
    peer.emit("connect");
    return { peer, pc };
}

function iceState(peer: RemotePeer, pc: FakePeerConnection, state: RTCIceConnectionState) {
    pc.iceConnectionState = state;
    peer.emit("iceStateChange", state, "complete");
}

describe("RemotePeer audio recovery on a private call without a camera", () => {
    it.each([true, false])("resumes the same microphone on the original sender (initiator: %s)", async (initiator) => {
        class AudioOnlyStream extends EventTarget {
            constructor(private readonly tracks: MediaStreamTrack[]) {
                super();
            }
            getAudioTracks() {
                return this.tracks;
            }
            getVideoTracks() {
                return [];
            }
        }
        vi.stubGlobal("MediaStream", AudioOnlyStream);
        const track = { kind: "audio", id: "microphone", enabled: true } as MediaStreamTrack;
        const microphone = writable(true);
        const input = writable<LocalStreamStoreValue>();
        // MediaStore keeps the microphone open while muted. The same track comes back in a new stream.
        const stop = microphone.subscribe((on) => {
            track.enabled = on;
            input.set({ type: "success", stream: new MediaStream(on ? [track] : []) });
        });
        const call = { phase: "active", callId: "one", spaceName: "private-call-one", muted: false };
        const session = createPrivateMedia({
            microphone,
            camera: writable(false),
            screen: writable(false),
            endBrick: vi.fn(),
            endCall: vi.fn(),
            toggleMute: vi.fn(),
            join: () => Promise.resolve(call.spaceName),
            leave: () => Promise.resolve(),
            watch: (_space, ready) => {
                ready(true);
                return () => {};
            },
            status: vi.fn(),
        });
        session.sync(call, "room");
        await Promise.resolve();
        const { peer } = createPeer(initiator, { name: call.spaceName, input });
        try {
            const transport = vi.mocked(peer);
            const original = transport.addStream.mock.calls[0][0];
            expect(original.getAudioTracks()).toEqual([track]);
            expect(original.getVideoTracks()).toEqual([]);
            session.sync({ ...call, muted: true }, "room");
            expect(transport.replaceTrack.mock.calls).toEqual([[track, null, original]]);
            session.sync(call, "room");
            expect(transport.replaceTrack.mock.calls).toHaveLength(2);
            expect(transport.replaceTrack.mock.calls[1]).toEqual([track, track, original]);
            expect(track.enabled).toBe(true);
            // Removing this sender would stop simple-peer from adding the same track again.
            expect(transport.removeStream.mock.calls).toHaveLength(0);
            expect(transport.addStream.mock.calls).toHaveLength(1);
        } finally {
            peer.destroy();
            session.destroy();
            stop();
            vi.unstubAllGlobals();
        }
    });
});

describe("RemotePeer ICE recovery", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        fakePeerConnections.length = 0;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("restarts ICE when the connection drops (Wi-Fi change, network blip), from the side that makes the offers", () => {
        const { peer, pc } = createPeer(true);

        iceState(peer, pc, "disconnected");
        // The tile says "reconnecting" instead of a frozen picture
        expect(get(peer.statusStore)).toBe("connecting");

        // Browsers often recover on their own: give them a moment first
        vi.advanceTimersByTime(2_000);
        expect(pc.restartIce).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1_000);
        expect(pc.restartIce).toHaveBeenCalledOnce();
        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(peer.negotiate).toHaveBeenCalledOnce();
    });

    it("leaves the restart to the other side when it does not make the offers", () => {
        const { peer, pc } = createPeer(false);

        iceState(peer, pc, "disconnected");
        vi.advanceTimersByTime(5_000);

        expect(pc.restartIce).not.toHaveBeenCalled();
        expect(get(peer.statusStore)).toBe("connecting");
    });

    it("is back to connected once ICE recovers, without restarting", () => {
        const { peer, pc } = createPeer(true);

        iceState(peer, pc, "disconnected");
        vi.advanceTimersByTime(1_000);
        iceState(peer, pc, "connected");
        vi.advanceTimersByTime(30_000);

        expect(get(peer.statusStore)).toBe("connected");
        expect(pc.restartIce).not.toHaveBeenCalled();
    });

    it("does not turn a recovered connection into an error because of the candidates of the ICE restart", () => {
        const { peer, pc } = createPeer(true);

        iceState(peer, pc, "disconnected");
        vi.advanceTimersByTime(3_000);
        // The ICE restart gathers and sends new candidates
        peer.emit("signal", { type: "candidate", candidate: {} });
        iceState(peer, pc, "connected");
        vi.advanceTimersByTime(30_000);

        expect(get(peer.statusStore)).toBe("connected");
    });

    it("keeps saying reconnecting while the ICE restart runs, not an error after 5 seconds", () => {
        const { peer, pc } = createPeer(true);

        iceState(peer, pc, "disconnected");
        vi.advanceTimersByTime(3_000);
        // The ICE restart gathers and sends new candidates, and the network takes a while to come back
        peer.emit("signal", { type: "candidate", candidate: {} });
        vi.advanceTimersByTime(6_000);
        expect(get(peer.statusStore)).toBe("connecting");

        vi.advanceTimersByTime(6_000);
        expect(get(peer.statusStore)).toBe("error");
    });

    it("shows an error when the connection does not come back", () => {
        const { peer, pc } = createPeer(true);

        iceState(peer, pc, "disconnected");
        vi.advanceTimersByTime(15_000);

        expect(get(peer.statusStore)).toBe("error");
    });

    it("does not show an error on a working call when ICE gathering is merely slow", () => {
        const { peer } = createPeer(true);

        // simple-peer emits iceTimeout when gathering candidates takes long, not when the connection fails
        peer.emit("iceTimeout");

        expect(get(peer.statusStore)).toBe("connected");
    });
});
