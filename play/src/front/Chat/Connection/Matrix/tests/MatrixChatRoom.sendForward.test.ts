import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "domain",
    };
});
vi.mock("../../../Stores/ChatStore.ts", async () => {
    const { writable } = await import("svelte/store");
    return {
        selectedRoomStore: writable(undefined),
        selectedChatMessageToReply: writable(null),
    };
});
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));

import { get } from "svelte/store";
import type { ChatMessage } from "../../ChatConnection";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";
import { FORWARD_KEEP_TOGETHER_RETRIES_MS, MatrixChatRoom } from "../MatrixChatRoom";
import type { ForwardMaterial } from "../../../Forward/forward";
import { PartialForwardError } from "../../../Forward/forwardWire";

function roomSending(
    overrides: {
        sendMessage?: ReturnType<typeof vi.fn>;
        uploadContent?: ReturnType<typeof vi.fn>;
        pending?: unknown[];
    } = {}
) {
    const sendMessage = overrides.sendMessage ?? vi.fn(() => Promise.resolve({ event_id: "$sent" }));
    const resendEvent = vi.fn((_event: unknown, _room: unknown) => Promise.resolve({ event_id: "$again" }));
    let uploads = 0;
    const uploadContent =
        overrides.uploadContent ?? vi.fn(() => Promise.resolve({ content_uri: `mxc://chat.test/up${++uploads}` }));
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    Object.assign(room, {
        matrixRoom: {
            client: { sendMessage, uploadContent, resendEvent },
            roomId: "!brick:chat.example.com",
            getEventForTxnId: (txnId: string) =>
                (overrides.pending as { getTxnId(): string }[] | undefined)?.find(
                    (event) => event.getTxnId() === txnId
                ),
        },
    });
    return { room, sendMessage, uploadContent, resendEvent };
}

function stubFiles(types: Record<string, string> = {}) {
    const fetched = vi.fn((url: string) =>
        Promise.resolve({
            ok: true,
            blob: () => Promise.resolve(new Blob(["data"], { type: types[url] ?? "image/png" })),
        })
    );
    vi.stubGlobal("fetch", fetched);
    return fetched;
}

describe("Forward into a Matrix chat", () => {
    const realRetries = [...FORWARD_KEEP_TOGETHER_RETRIES_MS];
    // Most tests want a failed later file to be reported at once; the ones about trying again at once set their own waits
    beforeEach(() => {
        FORWARD_KEEP_TOGETHER_RETRIES_MS.splice(0, FORWARD_KEEP_TOGETHER_RETRIES_MS.length);
    });
    afterEach(() => {
        FORWARD_KEEP_TOGETHER_RETRIES_MS.splice(0, FORWARD_KEEP_TOGETHER_RETRIES_MS.length, ...realRetries);
        vi.unstubAllGlobals();
        selectedChatMessageToReply.set(null);
    });

    it("sends words as ONE event with the note inside, marked forwarded, and never as a reply or an edit", async () => {
        // A reply picked in another chat must not ride along
        selectedChatMessageToReply.set({ id: "$other" } as unknown as ChatMessage);
        const { room, sendMessage } = roomSending();
        const material: ForwardMaterial = { kind: "text", words: "Cheapest: Pegasus,\n96 KD", files: [] };
        await room.sendForwardOrThrow(material, "  Draft a booking email  ");

        expect(sendMessage).toHaveBeenCalledTimes(1);
        const [roomId, content] = sendMessage.mock.calls[0] as unknown as [string, Record<string, unknown>];
        expect(roomId).toBe("!brick:chat.example.com");
        expect(content).toEqual({
            msgtype: "m.text",
            body: "Forwarded:\n> Cheapest: Pegasus,\n> 96 KD\n\nDraft a booking email",
            "universe.forwarded": { v: 1, note: "Draft a booking email", words: "Cheapest: Pegasus,\n96 KD" },
            "m.mentions": {},
        });
        expect(content).not.toHaveProperty("m.relates_to");
        expect(content).not.toHaveProperty("m.new_content");
        expect(get(selectedChatMessageToReply)?.id).toBe("$other");
    });

    it("forwards with no note: the field says so and the plain form is only the quoted words", async () => {
        const { room, sendMessage } = roomSending();
        await room.sendForwardOrThrow({ kind: "text", words: "Just words", files: [] }, "   ");
        const content = sendMessage.mock.calls[0][1] as Record<string, unknown>;
        expect(content.body).toBe("Forwarded:\n> Just words");
        expect(content["universe.forwarded"]).toEqual({ v: 1, note: "", words: "Just words" });
    });

    it("rechecks a pending forward against the destination before retrying its stored upload", async () => {
        stubFiles();
        const send = vi.fn().mockRejectedValueOnce(new Error("retry"));
        const { room, uploadContent } = roomSending({ sendMessage: send });
        const limit = vi.spyOn(room, "mediaUploadCeiling").mockResolvedValue(4);
        const files = { kind: "files" as const, words: "", files: [{ url: "blob:one", name: "sample.png" }] };
        await expect(room.sendForwardOrThrow(files, "")).rejects.toBeDefined();
        limit.mockResolvedValue(3);
        await expect(room.sendForwardOrThrow(files, "")).rejects.toMatchObject({ reason: "tooBig" });
        expect(uploadContent).toHaveBeenCalledOnce();
        expect(send).toHaveBeenCalledOnce();
    });

    it("refuses an oversized forward before uploading a copy to the destination", async () => {
        stubFiles();
        const { room, uploadContent } = roomSending();
        vi.spyOn(room, "mediaUploadCeiling").mockResolvedValue(3);
        await expect(
            room.sendForwardOrThrow({ kind: "files", words: "", files: [{ url: "blob:one", name: "sample.png" }] }, "")
        ).rejects.toMatchObject({ reason: "tooBig", maxFileSize: 3 });
        expect(uploadContent).not.toHaveBeenCalled();
    });

    it("sends a picture as a fresh upload (a copy, not a link back), the note as its caption and the field on it", async () => {
        const fetched = stubFiles();
        const { room, sendMessage, uploadContent } = roomSending();
        await room.sendForwardOrThrow(
            { kind: "photos", words: "Look at this", files: [{ url: "blob:one", name: "a.png" }] },
            "For Sara"
        );
        expect(fetched).toHaveBeenCalledWith("blob:one", { mode: "cors", credentials: "omit" });
        expect(uploadContent).toHaveBeenCalledTimes(1);
        expect(sendMessage).toHaveBeenCalledTimes(1);
        const content = sendMessage.mock.calls[0][1] as Record<string, unknown>;
        expect(content).toMatchObject({
            msgtype: "m.image",
            url: "mxc://chat.test/up1",
            filename: "a.png",
            body: "For Sara",
            "universe.forwarded": { v: 1, note: "For Sara", words: "Look at this" },
        });
        expect(content).not.toHaveProperty("m.relates_to");
    });

    it("carries on from where a several-file forward stopped when tried again: nothing is sent twice, the send group is the same", async () => {
        stubFiles();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const sendMessage = vi
            .fn()
            .mockResolvedValueOnce({ event_id: "$1" })
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValue({ event_id: "$later" });
        const { room, uploadContent } = roomSending({ sendMessage });
        const material: ForwardMaterial = {
            kind: "photos",
            words: "",
            files: [
                { url: "blob:1", name: "a.png" },
                { url: "blob:2", name: "b.png" },
                { url: "blob:3", name: "c.png" },
            ],
        };
        // The first file is in the chat: the failure says that only part went
        await expect(room.sendForwardOrThrow(material, "For Sara")).rejects.toBeInstanceOf(PartialForwardError);
        expect(sendMessage).toHaveBeenCalledTimes(2);

        await room.sendForwardOrThrow(material, "For Sara");
        // The second and the third file, never the first again; and none was uploaded again
        expect(sendMessage).toHaveBeenCalledTimes(4);
        expect(uploadContent).toHaveBeenCalledTimes(3);
        const sent = sendMessage.mock.calls.map((call) => call[1] as Record<string, unknown>);
        // The file whose send failed is sent once more (it did not arrive); the one before it is not, and nothing is uploaded again
        expect(sent.map((content) => content.url)).toEqual([
            "mxc://chat.test/up1",
            "mxc://chat.test/up2",
            "mxc://chat.test/up2",
            "mxc://chat.test/up3",
        ]);
        const groups = new Set(sent.map((content) => content["universe.send_group"]));
        expect(groups.size).toBe(1);
        expect([...groups][0]).toBeTruthy();
    });

    it("tries a later file again at once, before the sheet hears of it, so a Brick still gets the whole send in its wait", async () => {
        stubFiles();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        FORWARD_KEEP_TOGETHER_RETRIES_MS.push(0, 0);
        const sendMessage = vi
            .fn()
            .mockResolvedValueOnce({ event_id: "$1" })
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValue({ event_id: "$later" });
        const { room } = roomSending({ sendMessage });
        const material: ForwardMaterial = {
            kind: "photos",
            words: "",
            files: [
                { url: "blob:1", name: "a.png" },
                { url: "blob:2", name: "b.png" },
            ],
        };
        await room.sendForwardOrThrow(material, "");
        expect(sendMessage).toHaveBeenCalledTimes(3);
        // The same second event, under the same id, in the same send
        expect(sendMessage.mock.calls[2][2]).toBe(sendMessage.mock.calls[1][2]);
        const groups = new Set(
            sendMessage.mock.calls.map((call) => (call[1] as Record<string, unknown>)["universe.send_group"])
        );
        expect(groups.size).toBe(1);
    });

    it("tells the caller only part went when the later file still fails after trying again at once, and does not wait before the first file", async () => {
        stubFiles();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        FORWARD_KEEP_TOGETHER_RETRIES_MS.push(0, 0);
        const sendMessage = vi.fn().mockResolvedValueOnce({ event_id: "$1" }).mockRejectedValue(new Error("offline"));
        const { room } = roomSending({ sendMessage });
        const material: ForwardMaterial = {
            kind: "photos",
            words: "",
            files: [
                { url: "blob:1", name: "a.png" },
                { url: "blob:2", name: "b.png" },
            ],
        };
        await expect(room.sendForwardOrThrow(material, "")).rejects.toBeInstanceOf(PartialForwardError);
        // File one once, file two three times (the try and two more)
        expect(sendMessage).toHaveBeenCalledTimes(4);

        // Nothing of a forward is in the chat yet: the first file is not tried again at once
        const failing = vi.fn().mockRejectedValue(new Error("offline"));
        const { room: other } = roomSending({ sendMessage: failing });
        await expect(other.sendForwardOrThrow({ kind: "text", words: "hi", files: [] }, "")).rejects.toThrow("offline");
        expect(failing).toHaveBeenCalledTimes(1);
    });

    it("refuses at send time a forward that fits with no note but not with the note it was given", async () => {
        const { room, sendMessage } = roomSending();
        await expect(
            room.sendForwardOrThrow({ kind: "text", words: "a".repeat(22_000), files: [] }, '"'.repeat(1_000))
        ).rejects.toThrow("too long");
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it("keeps a forwarded voice message's note as its caption, and its own name when there is none", async () => {
        stubFiles({ "blob:v": "audio/ogg" });
        const { room, sendMessage } = roomSending();
        const voice = { duration: 3, waveform: [0.1, 0.5] };
        await room.sendForwardOrThrow(
            { kind: "voice", words: "", files: [{ url: "blob:v", name: "voice.ogg" }], voice },
            "Listen"
        );
        await room.sendForwardOrThrow(
            { kind: "voice", words: "", files: [{ url: "blob:v", name: "voice.ogg" }], voice },
            ""
        );
        const [withNote, without] = sendMessage.mock.calls.map((call) => call[1] as Record<string, unknown>);
        expect(withNote.body).toBe("Listen");
        expect(withNote["org.matrix.msc3245.voice"]).toEqual({});
        expect(typeof without.body).toBe("string");
        expect(without.body).not.toBe("Listen");
    });

    it("sends again the event that is the SDK still knows as not sent, as it is, and not a new one behind it", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const sendMessage = vi.fn().mockRejectedValueOnce(new Error("timed out"));
        const pending: unknown[] = [];
        const { room, resendEvent } = roomSending({ sendMessage, pending });
        const material: ForwardMaterial = { kind: "text", words: "Cheapest: Pegasus", files: [] };
        await expect(room.sendForwardOrThrow(material, "Draft it")).rejects.toThrow("timed out");
        // The SDK keeps the event it could not send, under the id it was sent with, and refuses a second one under it
        const txnId = sendMessage.mock.calls[0][2] as string;
        const stuck = { getTxnId: () => txnId, status: "not_sent" };
        pending.push(stuck);
        await room.sendForwardOrThrow(material, "Draft it");
        expect(resendEvent).toHaveBeenCalledTimes(1);
        expect(resendEvent.mock.calls[0][0]).toBe(stuck);
        expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("sends a text forward that was tried again under the same id, so one that arrived but was reported lost is not a second copy", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const sendMessage = vi
            .fn()
            .mockRejectedValueOnce(new Error("timed out"))
            .mockResolvedValue({ event_id: "$once" });
        const { room } = roomSending({ sendMessage });
        const material: ForwardMaterial = { kind: "text", words: "Cheapest: Pegasus", files: [] };
        await expect(room.sendForwardOrThrow(material, "Draft it")).rejects.toThrow("timed out");
        await room.sendForwardOrThrow(material, "Draft it");
        expect(sendMessage).toHaveBeenCalledTimes(2);
        const first = sendMessage.mock.calls[0];
        const second = sendMessage.mock.calls[1];
        expect(typeof first[2]).toBe("string");
        expect(second[2]).toBe(first[2]);
        expect(second[1]).toEqual(first[1]);
        // Another forward of the same words is another message, under another id
        await room.sendForwardOrThrow(material, "Draft it");
        expect(sendMessage.mock.calls[2][2]).not.toBe(first[2]);
    });

    it("sends the same text forward to two chats under two ids", async () => {
        const { room: one, sendMessage: sendOne } = roomSending();
        const { room: two, sendMessage: sendTwo } = roomSending();
        const material: ForwardMaterial = { kind: "text", words: "Hi", files: [] };
        await one.sendForwardOrThrow(material, "");
        await two.sendForwardOrThrow(material, "");
        expect(sendOne.mock.calls[0][2]).not.toBe(sendTwo.mock.calls[0][2]);
    });

    it("carries on with the files that are left even when the note is not the same as the first try's, and sends no file twice", async () => {
        stubFiles();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const sendMessage = vi
            .fn()
            .mockResolvedValueOnce({ event_id: "$1" })
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValue({ event_id: "$later" });
        const { room, uploadContent } = roomSending({ sendMessage });
        const material: ForwardMaterial = {
            kind: "photos",
            words: "",
            files: [
                { url: "blob:1", name: "a.png" },
                { url: "blob:2", name: "b.png" },
            ],
        };
        await expect(room.sendForwardOrThrow(material, "First note")).rejects.toBeInstanceOf(PartialForwardError);
        await room.sendForwardOrThrow(material, "A different note");
        expect(uploadContent).toHaveBeenCalledTimes(2);
        const sent = sendMessage.mock.calls.map((call) => call[1] as Record<string, unknown>);
        expect(sent.map((content) => content.url)).toEqual([
            "mxc://chat.test/up1",
            "mxc://chat.test/up2",
            "mxc://chat.test/up2",
        ]);
        // The note of the first try is the one on the first file, which is already in the chat
        expect(sent[0].body).toBe("First note");
        // The file that failed is sent again under the id it was first sent under
        expect(sendMessage.mock.calls[2][2]).toBe(sendMessage.mock.calls[1][2]);
        expect(sendMessage.mock.calls[1][2]).not.toBe(sendMessage.mock.calls[0][2]);
    });

    it("mentions nobody from the words of a forwarded file either", async () => {
        stubFiles();
        const { room, sendMessage } = roomSending();
        await room.sendForwardOrThrow(
            { kind: "photos", words: "Alice, @room now", files: [{ url: "blob:1", name: "a.png" }] },
            ""
        );
        expect((sendMessage.mock.calls[0][1] as Record<string, unknown>)["m.mentions"]).toEqual({});
    });

    it("starts again from the first file for another forward, or the same one with another note", async () => {
        stubFiles();
        const { room, sendMessage } = roomSending();
        const material: ForwardMaterial = {
            kind: "photos",
            words: "",
            files: [
                { url: "blob:1", name: "a.png" },
                { url: "blob:2", name: "b.png" },
            ],
        };
        await room.sendForwardOrThrow(material, "");
        await room.sendForwardOrThrow(material, "");
        expect(sendMessage).toHaveBeenCalledTimes(4);
    });

    it("says whether the person may post in the chat", () => {
        const { room } = roomSending();
        (room as unknown as { matrixRoom: Record<string, unknown> }).matrixRoom.maySendMessage = () => false;
        expect(room.canForwardInto()).toBe(false);
        (room as unknown as { matrixRoom: Record<string, unknown> }).matrixRoom.maySendMessage = () => true;
        expect(room.canForwardInto()).toBe(true);
        (room as unknown as { matrixRoom: Record<string, unknown> }).matrixRoom.maySendMessage = () => {
            throw new Error("not known yet");
        };
        expect(room.canForwardInto()).toBe(true);
    });

    it("keeps the file's own name when there is no note", async () => {
        stubFiles();
        const { room, sendMessage } = roomSending();
        await room.sendForwardOrThrow({ kind: "photos", words: "", files: [{ url: "blob:one", name: "a.png" }] }, "");
        const content = sendMessage.mock.calls[0][1] as Record<string, unknown>;
        expect(content.body).toBe("a.png");
        expect(content["universe.forwarded"]).toEqual({ v: 1, note: "", words: "" });
    });

    it("keeps a voice message a voice message, so it still plays as one", async () => {
        stubFiles({ "blob:voice": "audio/ogg" });
        const { room, sendMessage } = roomSending();
        await room.sendForwardOrThrow(
            {
                kind: "voice",
                words: "",
                files: [{ url: "blob:voice", name: "Voice message" }],
                voice: { duration: 4.2, waveform: [0.1, 0.9, 0.4] },
            },
            "Listen"
        );
        const content = sendMessage.mock.calls[0][1] as Record<string, unknown> & {
            "org.matrix.msc1767.audio": { duration: number };
        };
        expect(content.msgtype).toBe("m.audio");
        expect(content["org.matrix.msc3245.voice"]).toEqual({});
        expect(content["org.matrix.msc1767.audio"].duration).toBe(4200);
        expect(content["universe.forwarded"]).toEqual({ v: 1, note: "Listen", words: "" });
    });

    it("sends several files as one send: the note on the first, the same send mark on each, in order", async () => {
        stubFiles();
        const { room, sendMessage } = roomSending();
        await room.sendForwardOrThrow(
            {
                kind: "photos",
                words: "",
                files: [
                    { url: "blob:one", name: "a.png" },
                    { url: "blob:two", name: "b.png" },
                ],
            },
            "Both"
        );
        expect(sendMessage).toHaveBeenCalledTimes(2);
        const [first, second] = sendMessage.mock.calls.map((call) => call[1] as Record<string, unknown>);
        expect(first).toMatchObject({ url: "mxc://chat.test/up1", body: "Both", "universe.send_total": 2 });
        expect(second).toMatchObject({ url: "mxc://chat.test/up2", body: "b.png", "universe.send_total": 2 });
        expect(first["universe.send_group"]).toBeTruthy();
        expect(first["universe.send_group"]).toBe(second["universe.send_group"]);
        expect(second["universe.forwarded"]).toEqual({ v: 1, note: "Both", words: "" });
    });

    it("sends nothing at all when a file cannot be read, and says so", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve({ ok: false, status: 404 }))
        );
        const { room, sendMessage } = roomSending();
        await expect(
            room.sendForwardOrThrow({ kind: "photos", words: "", files: [{ url: "blob:gone", name: "a.png" }] }, "")
        ).rejects.toThrow("HTTP 404");
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it("tells the caller when the chat server did not take it", async () => {
        const { room } = roomSending({ sendMessage: vi.fn(() => Promise.reject(new Error("offline"))) });
        await expect(room.sendForwardOrThrow({ kind: "text", words: "hi", files: [] }, "")).rejects.toThrow("offline");
    });

    it("does not send words that are too long to travel", async () => {
        const { room, sendMessage } = roomSending();
        await expect(
            room.sendForwardOrThrow({ kind: "text", words: "é".repeat(13_000), files: [] }, "")
        ).rejects.toThrow("too long");
        expect(sendMessage).not.toHaveBeenCalled();
    });
});
