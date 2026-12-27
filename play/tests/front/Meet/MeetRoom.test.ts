import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type * as Livekit from "livekit-client";
import { MeetRoom } from "../../../src/front/Meet/MeetRoom";

/** Only what MeetRoom asks of LiveKit. */
function fakeLivekit() {
    const rooms: FakeRoom[] = [];
    class FakeRoom {
        handlers = new Map<string, (...args: unknown[]) => void>();
        canPlaybackAudio = true;
        remoteParticipants = new Map();
        localParticipant = {
            identity: "me",
            name: "Sara",
            metadata: '{"role":"guest","guestId":"g1"}',
            getTrackPublication: () => undefined,
            setMicrophoneEnabled: vi.fn(() => Promise.resolve()),
            setCameraEnabled: vi.fn(() => Promise.resolve()),
            publishData: vi.fn(() => Promise.resolve()),
        };
        connect = vi.fn(() => Promise.resolve());
        disconnect = vi.fn(() => Promise.resolve());
        constructor() {
            rooms.push(this);
        }
        on(event: string, handler: (...args: unknown[]) => void) {
            this.handlers.set(event, handler);
        }
    }
    const names = new Proxy({}, { get: (_target, name) => String(name) });
    const livekit = {
        Room: FakeRoom,
        RoomEvent: names,
        Track: { Kind: { Audio: "audio" }, Source: { Camera: "camera", Microphone: "microphone" } },
        DisconnectReason: { DUPLICATE_IDENTITY: 2 },
    } as unknown as typeof Livekit;
    return { rooms, loadLivekit: () => Promise.resolve(livekit) };
}

const pass = (epoch: number) => ({ url: "ws://media", token: `t${epoch}`, epoch });

describe("MeetRoom", () => {
    it("connects with the microphone and camera as chosen, and reconnects only for a new room", async () => {
        const { rooms, loadLivekit } = fakeLivekit();
        const meet = new MeetRoom({ microphone: false, camera: false, loadLivekit });
        await meet.use(pass(1));
        await meet.use(pass(1));
        expect(rooms).toHaveLength(1);
        expect(rooms[0].localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false);
        expect(rooms[0].localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);

        await meet.use(pass(2));
        expect(rooms).toHaveLength(2);
        expect(rooms[0].disconnect).toHaveBeenCalled();
        expect(meet.epoch).toBe(2);
    });

    it("says which device the browser refused, and shows it off", async () => {
        const { rooms, loadLivekit } = fakeLivekit();
        const meet = new MeetRoom({ microphone: false, camera: false, loadLivekit });
        await meet.use(pass(1));
        rooms[0].localParticipant.setMicrophoneEnabled.mockRejectedValueOnce(new Error("NotAllowedError"));
        await meet.setMicrophone(true);
        expect(get(meet.blocked)).toBe("microphone");
        expect(get(meet.microphone)).toBe(false);
    });

    it("shows only the offered reactions, and only a few from one person", async () => {
        const { rooms, loadLivekit } = fakeLivekit();
        const meet = new MeetRoom({ microphone: false, camera: false, loadLivekit });
        await meet.use(pass(1));
        const receive = rooms[0].handlers.get("DataReceived")!;
        const send = (value: unknown) =>
            receive(new TextEncoder().encode(JSON.stringify(value)), { identity: "other" });

        send({ reaction: "<img src=x>" });
        send({ reaction: "👍", padding: "x".repeat(200) });
        receive(new TextEncoder().encode("not json"), { identity: "other" });
        expect(get(meet.reactions)).toEqual([]);
        for (let i = 0; i < 10; i++) send({ reaction: "👍" });
        expect(get(meet.reactions)).toHaveLength(4);
    });

    it("stays out when the same seat is opened elsewhere, and asks for a new pass otherwise", async () => {
        const { rooms, loadLivekit } = fakeLivekit();
        const onDisconnected = vi.fn();
        const meet = new MeetRoom({ microphone: false, camera: false, loadLivekit, onDisconnected });
        await meet.use(pass(1));
        rooms[0].handlers.get("Disconnected")!(0);
        expect(onDisconnected).toHaveBeenCalledTimes(1);
        expect(meet.epoch).toBeUndefined();

        await meet.use(pass(1));
        rooms[1].handlers.get("Disconnected")!(2);
        expect(get(meet.elsewhere)).toBe(true);
        await meet.use(pass(2));
        expect(rooms).toHaveLength(2);
    });
});
