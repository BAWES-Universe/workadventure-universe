import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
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

import { MatrixChatRoom } from "../MatrixChatRoom";
import { selectedChatMessageToReply } from "../../../Stores/ChatStore";

describe("MatrixChatRoom.sendFilesWithWords", () => {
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

    const picture = (name = "cat.png") => new File([new Uint8Array(64)], name, { type: "image/png" });
    const listOf = (...files: File[]) =>
        ({
            ...files,
            length: files.length,
            item: (i: number) => files[i],
            [Symbol.iterator]: () => files[Symbol.iterator](),
        } as unknown as FileList);

    beforeEach(() => {
        uploadContent = vi.fn((file: File) => Promise.resolve({ content_uri: `mxc://matrix.test/${file.name}` }));
        sendMessage = vi.fn(() => Promise.resolve({ event_id: "$sent" }));
        selectedChatMessageToReply.set(null);
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    it("reads the media service ceiling before any file in a batch is uploaded", async () => {
        const chat = build();
        vi.spyOn(chat, "mediaUploadCeiling").mockResolvedValue(64);
        const larger = new File([new Uint8Array(65)], "sample.bin");
        await expect(chat.sendFilesWithWords(listOf(picture(), larger), "")).rejects.toMatchObject({
            reason: "tooBig",
            maxFileSize: 64,
        });
        expect(uploadContent).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
        await chat.sendFilesWithWords(listOf(picture()), "");
        expect(uploadContent).toHaveBeenCalledOnce();
    });

    it("checks a send without words the same way", async () => {
        const chat = build();
        vi.spyOn(chat, "includesBrick").mockReturnValue(true);
        const file = new File(["sample"], "sample.bin");
        Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 });
        await expect(chat.sendFiles(listOf(file))).rejects.toMatchObject({ reason: "tooBig" });
        expect(uploadContent).not.toHaveBeenCalled();
    });

    it("checks the Brick destination again when sending", async () => {
        const chat = build();
        vi.spyOn(chat, "includesBrick").mockReturnValue(true);
        const file = new File(["sample"], "sample.bin");
        Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 });
        await expect(chat.sendFilesWithWords(listOf(file), "")).rejects.toMatchObject({
            reason: "tooBig",
            maxFileSize: 10 * 1024 * 1024,
        });
        expect(uploadContent).not.toHaveBeenCalled();
    });

    it("sends a picture and its words as ONE message: the words are the caption, the picture's name stays in filename", async () => {
        await build().sendFilesWithWords(listOf(picture()), "what breed is this?");

        expect(uploadContent).toHaveBeenCalledOnce();
        expect(sendMessage).toHaveBeenCalledOnce();
        const [roomId, content] = sendMessage.mock.calls[0];
        expect(roomId).toBe("!dm:matrix.test");
        expect(content).toMatchObject({
            msgtype: "m.image",
            body: "what breed is this?",
            filename: "cat.png",
            url: "mxc://matrix.test/cat.png",
        });
    });

    it("sends no separate text message beside the file", async () => {
        await build().sendFilesWithWords(listOf(picture()), "what breed is this?");

        expect(sendMessage.mock.calls.filter(([, content]) => content.msgtype === "m.text")).toEqual([]);
    });

    it("a file with no words still goes as it did: the body is its name and there is no filename field", async () => {
        await build().sendFiles(listOf(picture()));

        const content = sendMessage.mock.calls[0][1];
        expect(content.body).toBe("cat.png");
        expect(content.filename).toBeUndefined();
    });

    it("with several files, the first carries the words and the others go on their own, in order", async () => {
        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these three");

        expect(sendMessage).toHaveBeenCalledTimes(3);
        expect(sendMessage.mock.calls[0][1]).toMatchObject({ body: "these three", filename: "a.png" });
        const others = sendMessage.mock.calls.slice(1).map(([, content]) => content);
        expect(others.map((content) => content.body).sort()).toEqual(["b.png", "c.png"]);
        expect(others.every((content) => content.filename === undefined)).toBe(true);
    });

    it("marks every file of a send of several files with the same group, and a single file with none", async () => {
        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these");
        const groups = sendMessage.mock.calls.map(([, content]) => content["universe.send_group"]);
        expect(groups[0]).toEqual(expect.any(String));
        expect(new Set(groups).size).toBe(1);

        sendMessage.mockClear();
        await build().sendFilesWithWords(listOf(picture("a.png")), "alone");
        expect(sendMessage.mock.calls[0][1]["universe.send_group"]).toBeUndefined();
    });

    it("uploads EVERY file before the first message is sent, so the send reaches the other side together", async () => {
        const log: string[] = [];
        uploadContent.mockImplementation(async (file: File) => {
            // The first file is quick, a later one is slow: nothing is sent until the slow one has uploaded
            await new Promise<void>((resolve) => {
                setTimeout(resolve, file.name === "c.png" ? 20 : 0);
            });
            log.push(`uploaded ${file.name}`);
            return { content_uri: `mxc://matrix.test/${file.name}` };
        });
        sendMessage.mockImplementation((_room: string, content: { url: string }) => {
            log.push(`sent ${content.url.split("/").pop()}`);
            return Promise.resolve({ event_id: "$sent" });
        });

        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these three");

        expect(log.slice(0, 3).sort()).toEqual(["uploaded a.png", "uploaded b.png", "uploaded c.png"]);
        expect(log.slice(3)).toEqual(["sent a.png", "sent b.png", "sent c.png"]);
    });

    it("sends the messages in the order the files were picked, one after the other", async () => {
        const log: string[] = [];
        sendMessage.mockImplementation(async (_room: string, content: { url: string }) => {
            const name = content.url.split("/").pop();
            log.push(`start ${name}`);
            // The first is the slowest: the next one still waits for it
            await new Promise<void>((resolve) => {
                setTimeout(resolve, name === "a.png" ? 15 : 0);
            });
            log.push(`end ${name}`);
            return { event_id: "$sent" };
        });

        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these");

        expect(log).toEqual(["start a.png", "end a.png", "start b.png", "end b.png", "start c.png", "end c.png"]);
    });

    it("writes on every file how many files the send has, and nothing on a file sent alone", async () => {
        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these");
        expect(sendMessage.mock.calls.map(([, content]) => content["universe.send_total"])).toEqual([3, 3, 3]);

        sendMessage.mockClear();
        await build().sendFilesWithWords(listOf(picture("a.png")), "alone");
        expect(sendMessage.mock.calls[0][1]["universe.send_total"]).toBeUndefined();
    });

    it("counts only the files that uploaded, so the Brick is not left waiting for one that never comes", async () => {
        uploadContent.mockImplementation((file: File) =>
            file.name === "b.png"
                ? Promise.reject(new Error("too big"))
                : Promise.resolve({ content_uri: `mxc://matrix.test/${file.name}` })
        );
        await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png"), picture("c.png")), "these");
        expect(sendMessage.mock.calls.map(([, content]) => content["universe.send_total"])).toEqual([2, 2]);
    });

    it("when only the first file uploads, it goes as a single message with no mark and no count", async () => {
        uploadContent.mockImplementation((file: File) =>
            file.name === "a.png"
                ? Promise.resolve({ content_uri: "mxc://matrix.test/a.png" })
                : Promise.reject(new Error("too big"))
        );
        const failed = await build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png")), "these");
        expect(failed).toEqual([1]);
        expect(sendMessage).toHaveBeenCalledOnce();
        expect(sendMessage.mock.calls[0][1]["universe.send_group"]).toBeUndefined();
        expect(sendMessage.mock.calls[0][1]["universe.send_total"]).toBeUndefined();
    });

    it("says which of the other files did not upload, so the composer keeps those; the words went with the first", async () => {
        uploadContent.mockImplementation((file: File) =>
            file.name === "b.png"
                ? Promise.reject(new Error("too big"))
                : Promise.resolve({ content_uri: `mxc://matrix.test/${file.name}` })
        );

        const failed = await build().sendFilesWithWords(
            listOf(picture("a.png"), picture("b.png"), picture("c.png")),
            "these"
        );

        expect(failed).toEqual([1]);
        expect(sendMessage.mock.calls.map(([, content]) => content.url).sort()).toEqual([
            "mxc://matrix.test/a.png",
            "mxc://matrix.test/c.png",
        ]);
        expect(sendMessage.mock.calls.filter(([, content]) => content.body === "these")).toHaveLength(1);
    });

    it("answers no failed files when all went", async () => {
        await expect(build().sendFilesWithWords(listOf(picture("a.png"), picture("b.png")), "these")).resolves.toEqual(
            []
        );
    });

    it("fails and sends NOTHING when the first file does not upload, so the box keeps the words and a retry cannot double them", async () => {
        uploadContent.mockImplementationOnce(() => Promise.reject(new Error("offline")));

        await expect(build().sendFilesWithWords(listOf(picture(), picture("b.png")), "look")).rejects.toThrow(
            "offline"
        );
        expect(sendMessage).not.toHaveBeenCalled();
        // the retry sends the same words once
        await build().sendFilesWithWords(listOf(picture(), picture("b.png")), "look");
        expect(sendMessage.mock.calls.filter(([, content]) => content.body === "look")).toHaveLength(1);
    });

    it("does not fail when the chat server refuses the message: it stays in the chat as not sent with its retry, so the box must not keep it too", async () => {
        sendMessage.mockImplementationOnce(() => Promise.reject(new Error("429")));
        selectedChatMessageToReply.set({ id: "$question" } as never);

        await expect(build().sendFilesWithWords(listOf(picture()), "look")).resolves.toEqual([]);

        expect(sendMessage).toHaveBeenCalledOnce();
    });

    it("replies to the message the box was replying to", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);

        await build().sendFilesWithWords(listOf(picture()), "this one?");

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
    });

    it("leaves the selection to the box, which took the reply as it called: the same message picked again stays", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);
        const sending = build().sendFilesWithWords(listOf(picture()), "this one?");
        // What the box does right after the call, then the person picks that message again while the file goes up
        selectedChatMessageToReply.set(null);
        selectedChatMessageToReply.set({ id: "$question" } as never);

        await sending;

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
        expect(get(selectedChatMessageToReply)).toEqual({ id: "$question" });
    });

    it("replies to the message chosen when the send began, not to one chosen in another chat while a file uploads", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);
        uploadContent.mockImplementationOnce(() => {
            // a chat opened while this file uploads: its reply target is chosen
            selectedChatMessageToReply.set({ id: "$elsewhere" } as never);
            return Promise.resolve({ content_uri: "mxc://matrix.test/slow" });
        });

        await build().sendFilesWithWords(listOf(picture()), "this one?");

        expect(sendMessage.mock.calls[0][1]["m.relates_to"]).toEqual({ "m.in_reply_to": { event_id: "$question" } });
        // the target chosen in the other chat is not cleared
        expect(get(selectedChatMessageToReply)).toEqual({ id: "$elsewhere" });
    });

    it("keeps the reply chosen when the send fails, for the retry", async () => {
        selectedChatMessageToReply.set({ id: "$question" } as never);
        uploadContent.mockImplementationOnce(() => Promise.reject(new Error("offline")));

        await expect(build().sendFilesWithWords(listOf(picture()), "this one?")).rejects.toThrow();

        expect(get(selectedChatMessageToReply)).toEqual({ id: "$question" });
    });

    it("sends nothing for an empty list", async () => {
        await build().sendFilesWithWords(listOf(), "words");

        expect(sendMessage).not.toHaveBeenCalled();
    });
    describe("files sent with no words (sendFiles)", () => {
        it("uploads EVERY file before the first message is sent, and sends them in the order they were picked", async () => {
            const log: string[] = [];
            uploadContent.mockImplementation(async (file: File) => {
                // The first file is the slowest to upload: it is still sent first
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, file.name === "a.png" ? 20 : 0);
                });
                log.push(`uploaded ${file.name}`);
                return { content_uri: `mxc://matrix.test/${file.name}` };
            });
            sendMessage.mockImplementation((_room: string, content: { url: string }) => {
                log.push(`sent ${content.url.split("/").pop()}`);
                return Promise.resolve({ event_id: "$sent" });
            });

            await build().sendFiles(listOf(picture("a.png"), picture("b.png"), picture("c.png")));

            expect(log.slice(0, 3).sort()).toEqual(["uploaded a.png", "uploaded b.png", "uploaded c.png"]);
            expect(log.slice(3)).toEqual(["sent a.png", "sent b.png", "sent c.png"]);
        });

        it("marks the files of one send with the same group and their number, as a send with words does", async () => {
            await build().sendFiles(listOf(picture("a.png"), picture("b.png"), picture("c.png")));

            const contents = sendMessage.mock.calls.map(([, content]) => content);
            expect(new Set(contents.map((content) => content["universe.send_group"])).size).toBe(1);
            expect(contents[0]["universe.send_group"]).toEqual(expect.any(String));
            expect(contents.map((content) => content["universe.send_total"])).toEqual([3, 3, 3]);
            // Without words: each keeps its own name as its body, and none carries a caption
            expect(contents.map((content) => content.body)).toEqual(["a.png", "b.png", "c.png"]);
            expect(contents.every((content) => content.filename === undefined)).toBe(true);
        });

        it("marks nothing on a file sent alone", async () => {
            await build().sendFiles(listOf(picture("a.png")));

            expect(sendMessage.mock.calls[0][1]["universe.send_group"]).toBeUndefined();
            expect(sendMessage.mock.calls[0][1]["universe.send_total"]).toBeUndefined();
        });

        it("leaves out a file that did not upload and counts only the ones that did", async () => {
            uploadContent.mockImplementation((file: File) =>
                file.name === "b.png"
                    ? Promise.reject(new Error("too big"))
                    : Promise.resolve({ content_uri: `mxc://matrix.test/${file.name}` })
            );

            const notUploaded = await build().sendFiles(listOf(picture("a.png"), picture("b.png"), picture("c.png")));

            expect(notUploaded).toEqual([1]);
            const contents = sendMessage.mock.calls.map(([, content]) => content);
            expect(contents.map((content) => content.body)).toEqual(["a.png", "c.png"]);
            expect(contents.map((content) => content["universe.send_total"])).toEqual([2, 2]);
        });

        it("goes on with the rest when the chat server refuses one of the messages", async () => {
            sendMessage.mockImplementationOnce(() => Promise.reject(new Error("refused")));

            await build().sendFiles(listOf(picture("a.png"), picture("b.png"), picture("c.png")));

            expect(sendMessage).toHaveBeenCalledTimes(3);
        });

        it("replies to the message chosen when the send began, on each file, and leaves the choice to its caller", async () => {
            selectedChatMessageToReply.set({ id: "$question" } as never);
            uploadContent.mockImplementationOnce(() => {
                selectedChatMessageToReply.set({ id: "$elsewhere" } as never);
                return Promise.resolve({ content_uri: "mxc://matrix.test/slow" });
            });

            await build().sendFiles(listOf(picture("a.png"), picture("b.png")));

            expect(sendMessage.mock.calls.map(([, content]) => content["m.relates_to"])).toEqual([
                { "m.in_reply_to": { event_id: "$question" } },
                { "m.in_reply_to": { event_id: "$question" } },
            ]);
        });

        it("sends nothing for an empty list", async () => {
            await build().sendFiles(listOf());

            expect(sendMessage).not.toHaveBeenCalled();
        });
    });
});
