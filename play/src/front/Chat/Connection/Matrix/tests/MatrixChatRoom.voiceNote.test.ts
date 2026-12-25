import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "matrix-js-sdk";

vi.mock("matrix-js-sdk", async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class FakeTimelineWindow {
        load(): Promise<void> {
            return Promise.resolve();
        }
        canPaginate(): boolean {
            return false;
        }
        getEvents(): unknown[] {
            return [];
        }
    }
    return { ...actual, TimelineWindow: FakeTimelineWindow };
});

vi.mock("../../../Stores/ChatStore", async () => {
    const { writable } = await import("svelte/store");
    return {
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
        botsChatIds: writable([]),
    };
});
vi.mock("../../../Stores/SelectRoomStore", async () => {
    const { writable } = await import("svelte/store");
    return { selectedRoomStore: writable(undefined) };
});
vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Connection/LocalUserStore", () => ({ localUserStore: {} }));
vi.mock("../../../../Notification/MessageNotification", () => ({ MessageNotification: class {} }));
vi.mock("../../../../Notification/NotificationManager", () => ({ notificationManager: {} }));
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
    changingMatrixAvatarStore: () => ({ subscribe: () => () => {} }),
}));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", () => ({ MatrixChatRoomMember: class {} }));
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { get } from "svelte/store";
import { MatrixChatRoom } from "../MatrixChatRoom";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";

describe("MatrixChatRoom.sendVoiceNote", () => {
    let uploadContent: ReturnType<typeof vi.fn>;
    let sendMessage: ReturnType<typeof vi.fn>;

    function build(): MatrixChatRoom {
        const room = {
            roomId: "!dm:matrix.test",
            name: "DM",
            myUserId: "@me:matrix.test",
            client: {
                getAccountData: () => undefined,
                getRoom: () => null,
                getUserId: () => "@me:matrix.test",
                getSafeUserId: () => "@me:matrix.test",
                uploadContent,
                sendMessage,
                makeTxnId: () => "txn-1",
            },
            getUnreadNotificationCount: () => 0,
            getMyMembership: () => "join",
            getJoinedMemberCount: () => 2,
            getDMInviter: () => "@you:matrix.test",
            getMembers: () => [],
            getLiveTimeline: () => ({ getTimelineSet: () => ({}) }),
            hasEncryptionStateEvent: () => false,
            isSpaceRoom: () => false,
            getMxcAvatarUrl: () => undefined,
            getAvatarFallbackMember: () => undefined,
            getPendingEvents: () => [],
            on: () => {},
            off: () => {},
        } as unknown as Room;
        return new MatrixChatRoom(room, vi.fn() as never);
    }

    const note = () => new File([new Uint8Array(2048)], "Voice message.m4a", { type: "audio/mp4" });

    beforeEach(() => {
        uploadContent = vi.fn(() => Promise.resolve({ content_uri: "mxc://matrix.test/voice" }));
        sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }));
        selectedChatMessageToReply.set(null);
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("sends an audio message flagged as a voice message, with its length and shape, as Element does", async () => {
        await build().sendVoiceNote(note(), { duration: 4.2, waveform: [0.2, 1, 0.5] });

        expect(uploadContent).toHaveBeenCalledOnce();
        const [roomId, content] = sendMessage.mock.calls[0];
        expect(roomId).toBe("!dm:matrix.test");
        expect(content).toMatchObject({
            msgtype: "m.audio",
            body: "Voice message",
            url: "mxc://matrix.test/voice",
            info: { size: 2048, mimetype: "audio/mp4", duration: 4200 },
            "org.matrix.msc3245.voice": {},
            "org.matrix.msc1767.audio": { duration: 4200 },
        });
        expect(content.formatted_body).toBeUndefined();
        const waveform: number[] = content["org.matrix.msc1767.audio"].waveform;
        expect(waveform).toHaveLength(100);
        expect(Math.max(...waveform)).toBe(1024);
    });

    it("replies to the message the box is replying to", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);

        await build().sendVoiceNote(note(), { duration: 1, waveform: [1] });

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
    });

    it("replies to the message picked when the note was sent, not to one picked while it uploads", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);
        uploadContent.mockImplementationOnce(() => {
            selectedChatMessageToReply.set({ id: "$elsewhere" } as never);
            return Promise.resolve({ content_uri: "mxc://matrix.test/voice" });
        });

        await build().sendVoiceNote(note(), { duration: 1, waveform: [1] });

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
    });

    it("says so when not one of the files uploaded, and leaves the picked reply alone", async () => {
        uploadContent.mockImplementation(() => Promise.reject(new Error("offline")));
        selectedChatMessageToReply.set({ id: "$question" } as never);
        const song = new File([new Uint8Array(10)], "song.mp3", { type: "audio/mpeg" });
        const list = { 0: song, length: 1, item: () => song, [Symbol.iterator]: () => [song][Symbol.iterator]() };

        await expect(build().sendFiles(list as unknown as FileList)).rejects.toThrow("offline");

        expect(sendMessage).not.toHaveBeenCalled();
        expect(get(selectedChatMessageToReply)).toEqual({ id: "$question" });
    });

    it("lets a typed reply go as it sends, so a late answer leaves a newer pick alone", async () => {
        let answer: () => void = () => {};
        sendMessage.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = () => resolve({ event_id: "$sent" });
                })
        );
        selectedChatMessageToReply.set({ id: "$question" } as never);

        build().sendMessage("yes");

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
        expect(get(selectedChatMessageToReply)).toBeNull();
        selectedChatMessageToReply.set({ id: "$elsewhere" } as never);
        answer();
        await Promise.resolve();
        await Promise.resolve();
        expect(get(selectedChatMessageToReply)).toEqual({ id: "$elsewhere" });
    });

    it("fails when the upload fails, so the recorder keeps the note to send again", async () => {
        uploadContent.mockImplementationOnce(() => Promise.reject(new Error("offline")));

        await expect(build().sendVoiceNote(note(), { duration: 1, waveform: [1] })).rejects.toThrow("offline");
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it("tells that a note whose send failed is in the chat once sync shows it", async () => {
        sendMessage.mockRejectedValueOnce(new Error("answer lost"));
        const room = build();
        const events: { status: string | null; getContent: () => { url: string } }[] = [];
        const matrixRoom = (room as unknown as { matrixRoom: Room }).matrixRoom;
        matrixRoom.getLiveTimeline = (() => ({ getEvents: () => events })) as unknown as Room["getLiveTimeline"];
        const file = new File(["x"], "note.ogg", { type: "audio/ogg" });

        await expect(room.sendVoiceNote(file, { duration: 3, waveform: [0.5] })).rejects.toThrow("answer lost");
        expect(room.voiceNoteArrived(file)).toBe(false);

        const { url } = sendMessage.mock.calls[0][1] as { url: string };
        events.push({ status: null, getContent: () => ({ url }) });
        expect(room.voiceNoteArrived(file)).toBe(true);
        expect(room.voiceNoteArrived(new File(["x"], "other.ogg"))).toBe(false);
    });

    it("sends an ordinary audio file without the voice flag", async () => {
        const song = new File([new Uint8Array(10)], "song.mp3", { type: "audio/mpeg" });
        const list = { 0: song, length: 1, item: () => song, [Symbol.iterator]: () => [song][Symbol.iterator]() };

        await build().sendFiles(list as unknown as FileList);

        const content = sendMessage.mock.calls[0][1];
        expect(content.msgtype).toBe("m.audio");
        expect(content.body).toBe("song.mp3");
        expect(content["org.matrix.msc3245.voice"]).toBeUndefined();
    });
});
