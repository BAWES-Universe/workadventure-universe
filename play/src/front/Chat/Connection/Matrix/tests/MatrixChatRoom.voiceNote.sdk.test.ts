/**
 * A refused voice note against the real matrix-js-sdk (a real client and room, only the network is faked), with pending events
 * detached as the chat runs it: a refused message stays out of the timeline there, so nothing but the recorder can keep it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PendingEventOrdering, Room, RoomEvent, createClient } from "matrix-js-sdk";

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

import { MatrixChatRoom } from "../MatrixChatRoom";

const ROOM_ID = "!dm:hs.test";
const USER_ID = "@me:hs.test";

let refuses = false;
let sends = 0;

function fakeFetch(input: RequestInfo | URL): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/send/")) sends++;
    const refused = refuses && url.includes("/send/");
    return Promise.resolve(
        new Response(JSON.stringify(refused ? { errcode: "M_FORBIDDEN" } : { event_id: `$sent${sends}` }), {
            status: refused ? 403 : 200,
            headers: { "Content-Type": "application/json" },
        })
    );
}

describe("MatrixChatRoom.sendVoiceNote, with the real chat SDK", () => {
    beforeEach(() => {
        refuses = false;
        sends = 0;
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it("rejects a refused note and leaves no hidden copy, so the next try goes, once", async () => {
        const client = createClient({
            baseUrl: "https://hs.test",
            userId: USER_ID,
            accessToken: "token",
            fetchFn: fakeFetch as unknown as typeof fetch,
        });
        client.uploadContent = () => Promise.resolve({ content_uri: "mxc://hs.test/voice" });
        const room = new Room(ROOM_ID, client, USER_ID, { pendingEventOrdering: PendingEventOrdering.Detached });
        client.store.storeRoom(room);
        const chat = new MatrixChatRoom(room, vi.fn() as never);
        const shown = vi.fn();
        room.on(RoomEvent.Timeline, shown);
        const note = new File([new Uint8Array(2048)], "Voice message.m4a", { type: "audio/mp4" });
        const details = { duration: 1, waveform: [1] };

        refuses = true;
        await expect(chat.sendVoiceNote(note, details)).rejects.toThrow("403");
        expect(shown).not.toHaveBeenCalled();
        expect(room.getPendingEvents()).toHaveLength(0);

        refuses = false;
        await expect(chat.sendVoiceNote(note, details)).resolves.toBeUndefined();
        expect(sends).toBe(2);
    });
});
