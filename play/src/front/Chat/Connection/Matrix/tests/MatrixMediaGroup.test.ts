import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MatrixEventEvent } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: mxc === "mxc://matrix.test/broken" ? Promise.resolve(undefined) : Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { SEND_GROUP_KEY, SEND_GROUP_MAX, SEND_TOTAL_KEY, readMediaGroup } from "../MatrixMediaGroup";
import { MEDIA_GROUP_MAX_HOLD_MS, MEDIA_GROUP_QUIET_MS, MediaGroupAssembler } from "../MatrixMediaGroupAssembler";

function fakeEvent(content: Record<string, unknown>, id: string, sender = "@alice:matrix.test"): MatrixEvent {
    return {
        getId: () => id,
        getDate: () => new Date(0),
        getSender: () => sender,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

const redactEvent = vi.fn(() => Promise.resolve({}));
const room = {
    roomId: "!dm:matrix.test",
    client: {
        getUserId: () => "@me:matrix.test",
        getSafeUserId: () => "@me:matrix.test",
        getUser: () => null,
        redactEvent,
    },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
} as unknown as Room;

/** One file of a send, as the sender's app writes it: the first carries the words (a body that is not its name). */
function sendFile(
    place: number,
    total: number,
    options: {
        group?: string;
        msgtype?: string;
        name?: string;
        words?: string;
        mxc?: string;
        sender?: string;
        extra?: Record<string, unknown>;
    } = {}
) {
    const name = options.name ?? `beach-${place + 1}.jpg`;
    const group = options.group ?? "g1";
    const content: Record<string, unknown> = {
        msgtype: options.msgtype ?? "m.image",
        body: place === 0 && options.words ? options.words : name,
        info: { mimetype: options.msgtype === "m.video" ? "video/mp4" : "image/jpeg" },
        url: options.mxc ?? `mxc://matrix.test/${name}`,
        [SEND_GROUP_KEY]: group,
        [SEND_TOTAL_KEY]: total,
        ...options.extra,
    };
    if (place === 0 && options.words) content.filename = name;
    return new MatrixChatMessage(fakeEvent(content, `$${group}-${place}`, options.sender), room);
}

async function settledContent(message: MatrixChatMessage) {
    let value = get(message.content);
    const stop = message.content.subscribe((v) => (value = v));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    stop();
    return value;
}

describe("the tag that joins files sent together", () => {
    const file = { msgtype: "m.image" };

    it("reads the mark and number the chat writes on a send of several files", () => {
        expect(readMediaGroup({ ...file, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 3 })).toEqual({ id: "a", total: 3 });
    });

    it("cuts a long send name the way the bot server does, so both read the same send", () => {
        const long = "x".repeat(SEND_GROUP_MAX + 40);
        expect(readMediaGroup({ ...file, [SEND_GROUP_KEY]: long, [SEND_TOTAL_KEY]: 2 })?.id).toBe(
            "x".repeat(SEND_GROUP_MAX)
        );
    });

    it.each(["m.image", "m.video", "m.audio", "m.file"])("reads it on a %s", (msgtype) => {
        expect(readMediaGroup({ msgtype, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 2 })).toBeDefined();
    });

    it.each([
        ["no tag", file],
        ["no number", { ...file, [SEND_GROUP_KEY]: "a" }],
        ["no name", { ...file, [SEND_TOTAL_KEY]: 2 }],
        ["an empty name", { ...file, [SEND_GROUP_KEY]: "", [SEND_TOTAL_KEY]: 2 }],
        ["a name that is not text", { ...file, [SEND_GROUP_KEY]: 7, [SEND_TOTAL_KEY]: 2 }],
        ["a single file", { ...file, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 1 }],
        ["a number nobody sends", { ...file, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 5000 }],
        ["a number as text", { ...file, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: "2" }],
        ["a fraction", { ...file, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 2.5 }],
        ["words (a text message)", { msgtype: "m.text", [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 2 }],
        [
            "a voice message",
            { msgtype: "m.audio", "org.matrix.msc3245.voice": {}, [SEND_GROUP_KEY]: "a", [SEND_TOTAL_KEY]: 2 },
        ],
        ["content that is not an object", "a"],
    ])("ignores %s", (_name, content) => {
        expect(readMediaGroup(content)).toBeUndefined();
    });
});

describe("a gallery joined from the messages of files sent together", () => {
    it("shows every file in the order sent, with the words of the first under them", async () => {
        const members = [
            sendFile(0, 3, { words: "Look what I found" }),
            sendFile(1, 3),
            sendFile(2, 3, { msgtype: "m.video", name: "clip.mp4" }),
        ];
        members[0].joinGroup(members);

        expect(members[0].type).toBe("gallery");
        const content = await settledContent(members[0]);
        expect(content.body).toBe("Look what I found");
        expect(content.url).toBe("blob:mxc://matrix.test/beach-1.jpg");
        expect(content.urls).toEqual(["blob:mxc://matrix.test/beach-2.jpg", "blob:mxc://matrix.test/clip.mp4"]);
        expect(content.fileNames).toEqual(["beach-1.jpg", "beach-2.jpg", "clip.mp4"]);
        // A kept file's address has no ending, so the gallery is told what each one is.
        expect(content.itemTypes).toEqual(["image", "image", "video"]);
    });

    it("draws a send of documents too: two Markdown files are one block, each a file card", async () => {
        const members = [
            sendFile(0, 2, { msgtype: "m.file", name: "plan.md", words: "read these" }),
            sendFile(1, 2, { msgtype: "m.file", name: "notes.md" }),
        ];
        members[0].joinGroup(members);

        const content = await settledContent(members[0]);
        expect(content.body).toBe("read these");
        expect(content.fileNames).toEqual(["plan.md", "notes.md"]);
        expect(content.itemTypes).toEqual(["file", "file"]);
        expect(content.urls).toHaveLength(1);
    });

    it("has no words under it when the first file only carries its name", async () => {
        const members = [sendFile(0, 2), sendFile(1, 2)];
        members[0].joinGroup(members);
        expect((await settledContent(members[0])).body).toBe("");
    });

    it("keeps the forwarded label and note of a forwarded send, and draws no words under it", async () => {
        const first = sendFile(0, 2, {
            extra: { "universe.forwarded": { v: 1, note: "for you", words: "the words" } },
        });
        const members = [first, sendFile(1, 2)];
        members[0].joinGroup(members);

        const content = await settledContent(first);
        expect(content.forwarded).toEqual({ note: "for you", words: "the words" });
        expect(content.body).toBe("");
    });

    it("waits for every file's address, and leaves out a file that could not be fetched", async () => {
        const members = [sendFile(0, 3), sendFile(1, 3, { mxc: "mxc://matrix.test/broken" }), sendFile(2, 3)];
        members[0].joinGroup(members);
        const seen: Array<{ url?: string; urls?: string[]; fileNames?: string[] }> = [];
        const stop = members[0].content.subscribe((v) =>
            seen.push({ url: v.url, urls: v.urls, fileNames: v.fileNames })
        );
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        stop();
        // Nothing half drawn first.
        expect(seen[0].url).toBeUndefined();
        // Still, a notification or a list line can say how many files it holds before they are fetched.
        expect(seen[0].fileNames).toEqual(["beach-1.jpg", "beach-2.jpg", "beach-3.jpg"]);
        const last = seen[seen.length - 1];
        expect(last.url).toBe("blob:mxc://matrix.test/beach-1.jpg");
        expect(last.urls).toEqual(["blob:mxc://matrix.test/beach-3.jpg"]);
    });

    it("stays a plain message when it is the only one of its send", () => {
        const only = sendFile(0, 2);
        only.joinGroup([only]);
        expect(only.type).toBe("image");
        expect(only.galleryMessages).toBeUndefined();
    });

    it("lists its files each as a message of its own kind, the first too, for the chat's shared files", () => {
        const members = [sendFile(0, 3), sendFile(1, 3, { msgtype: "m.file", name: "a.pdf" }), sendFile(2, 3)];
        members[0].joinGroup(members);

        const files = members[0].galleryMessages ?? [];
        expect(files.map((file) => file.type)).toEqual(["image", "file", "image"]);
        // The first one is the gallery's message itself, seen as the single picture it is, with its own content
        expect(files[0].id).toBe(members[0].id);
        expect(files[0].content).not.toBe(members[0].content);
        expect(files[0].sharedFile?.name).toBe("beach-1.jpg");
    });

    it("deleting the gallery deletes every file of the send, the first file last", () => {
        redactEvent.mockClear();
        const members = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        members[0].joinGroup(members);

        members[0].remove();

        expect(redactEvent.mock.calls.map((call) => (call as unknown as string[])[1])).toEqual([
            "$g1-1",
            "$g1-2",
            "$g1-0",
        ]);
    });

    it("deleting a plain file deletes only it", () => {
        redactEvent.mockClear();
        sendFile(0, 2).remove();
        expect(redactEvent).toHaveBeenCalledTimes(1);
    });

    it("stops showing a later file that was deleted on its own, and never the first one", async () => {
        const members = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        members[0].joinGroup(members);

        expect(members[0].dropFromGroup(members[0].id)).toBeUndefined();
        expect(members[0].dropFromGroup(members[1].id)).toBe(members[1]);

        const content = await settledContent(members[0]);
        expect(content.fileNames).toEqual(["beach-1.jpg", "beach-3.jpg"]);
    });
});

describe("joining the messages of a send", () => {
    let assembler: MediaGroupAssembler;
    const shownLater = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        shownLater.mockClear();
        assembler = new MediaGroupAssembler(shownLater);
    });
    afterEach(() => {
        assembler.dispose();
        vi.useRealTimers();
    });

    const plain = (id: string) => new MatrixChatMessage(fakeEvent({ msgtype: "m.text", body: id }, `$${id}`), room);

    it("joins a send read from the history into its first message, in place", () => {
        const before = plain("before");
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        const after = plain("after");

        const list = assembler.joinHistory([before, ...files, after]);

        expect(list).toEqual([before, files[0], after]);
        expect(files[0].type).toBe("gallery");
        expect(files[1].type).toBe("image");
    });

    it("keeps two sends apart and in the order they were sent", () => {
        const a = [sendFile(0, 2, { group: "a" }), sendFile(1, 2, { group: "a" })];
        const b = [sendFile(0, 2, { group: "b" }), sendFile(1, 2, { group: "b" })];

        const list = assembler.joinHistory([a[0], b[0], a[1], b[1]]);

        expect(list).toEqual([a[0], b[0]]);
        expect(a[0].galleryMessages?.map((file) => file.id)).toEqual(["$a-0", "$a-1"]);
    });

    it("only joins files from the same sender", () => {
        const mine = sendFile(0, 2, { sender: "@alice:matrix.test" });
        const intruder = sendFile(1, 2, { sender: "@mallory:matrix.test" });

        const list = assembler.joinHistory([mine, intruder]);

        expect(list).toEqual([mine, intruder]);
        expect(mine.type).toBe("image");
    });

    it("leaves a send as plain messages when only some of its files were read (the page ends in the middle of it)", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];

        const list = assembler.joinHistory(files);

        expect(list).toEqual(files);
        expect(files[0].type).toBe("image");
    });

    it("joins the files that went when the rest of the send is known not to have been sent", () => {
        const missingOne = new MediaGroupAssembler(shownLater, undefined, undefined, () => 1);
        const files = [sendFile(0, 3), sendFile(2, 3)];

        const list = missingOne.joinHistory(files);

        expect(list).toEqual([files[0]]);
        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-2"]);
        missingOne.dispose();
    });

    it("does not believe more files than the send says it has", () => {
        const files = [sendFile(0, 2), sendFile(1, 2), sendFile(2, 2)];
        // The third carries the same mark, but the send said two: it stays plain beside the gallery
        const list = assembler.joinHistory(files);

        expect(list).toEqual([files[0], files[2]]);
        expect(files[0].galleryMessages).toHaveLength(2);
    });

    it("holds the files of a live send until the last one arrives, then returns the gallery", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];

        expect(assembler.addLive(files[0])).toBeUndefined();
        expect(assembler.addLive(files[1])).toBeUndefined();
        expect(assembler.addLive(files[2])).toBe(files[0]);
        expect(files[0].type).toBe("gallery");
        // Nothing is left to announce later.
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS * 2);
        expect(shownLater).not.toHaveBeenCalled();
    });

    it("shows a gallery with what arrived when a file is late", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        assembler.addLive(files[0], true);
        assembler.addLive(files[1], true);

        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        expect(shownLater).toHaveBeenCalledOnce();
        expect(shownLater).toHaveBeenCalledWith(files[0], true);
        expect(files[0].type).toBe("gallery");
    });

    it("keeps waiting while files keep arriving, however slowly, so a slow connection still gets one block", () => {
        const files = [sendFile(0, 4), sendFile(1, 4), sendFile(2, 4), sendFile(3, 4)];
        const gap = MEDIA_GROUP_QUIET_MS - 500;
        assembler.addLive(files[0]);
        vi.advanceTimersByTime(gap);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(gap);
        assembler.addLive(files[2]);
        vi.advanceTimersByTime(gap);

        expect(shownLater).not.toHaveBeenCalled();
        expect(assembler.addLive(files[3])).toBe(files[0]);
        expect(files[0].galleryMessages).toHaveLength(4);
    });

    it("never holds a send longer than the most it may wait, even when files trickle in", () => {
        // A file every 3.5 s keeps the quiet wait (4 s) from ever ending: only the longest wait can release the send
        const files = Array.from({ length: 6 }, (_, place) => sendFile(place, 30));
        const gap = MEDIA_GROUP_QUIET_MS - 500;
        assembler.addLive(files[0]);
        for (const file of files.slice(1)) {
            vi.advanceTimersByTime(gap);
            assembler.addLive(file);
        }
        expect(gap * (files.length - 1)).toBeLessThan(MEDIA_GROUP_MAX_HOLD_MS);

        vi.advanceTimersByTime(MEDIA_GROUP_MAX_HOLD_MS - gap * (files.length - 1) - 1);
        expect(shownLater).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1);
        expect(shownLater).toHaveBeenCalledOnce();
        expect(shownLater).toHaveBeenCalledWith(files[0], true);
        expect(files[0].galleryMessages).toHaveLength(6);
    });

    it("puts a file that comes after its gallery was shown inside the gallery, never beside it", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0], true);
        assembler.addLive(files[1], true);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        expect(assembler.addLive(files[2])).toBeUndefined();

        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
        expect(assembler.hasJoined(files[2].id)).toBe(true);
    });

    it("does not let a file of another sender into a gallery by using its send name", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        const intruder = sendFile(2, 3, { sender: "@mallory:matrix.test" });

        // It is a send of its own (held for its own other files), never part of the gallery that was shown
        expect(assembler.addLive(intruder)).toBeUndefined();
        expect(files[0].galleryMessages).toHaveLength(2);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).toHaveBeenLastCalledWith(intruder, true);
        expect(intruder.type).toBe("image");
    });

    it("tells a file kept inside a gallery, or held for one, when it comes again", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.joinHistory(files);
        const held = sendFile(0, 2, { group: "later" });
        assembler.addLive(held);

        expect(assembler.hasJoined(files[1].id)).toBe(true);
        expect(assembler.hasJoined(files[0].id)).toBe(false);
        expect(assembler.hasJoined(held.id)).toBe(true);

        assembler.reset();
        expect(assembler.hasJoined(files[1].id)).toBe(false);
        expect(assembler.hasJoined(held.id)).toBe(false);
    });

    it("forgets a later file that was deleted: the gallery stops showing it", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.joinHistory(files);

        expect(assembler.forget(files[1].id)).toBe(files[1]);
        expect(files[0].galleryMessages).toHaveLength(1);
        expect(assembler.forget(files[1].id)).toBeUndefined();
        expect(assembler.forget(files[0].id)).toBeUndefined();
    });

    it("lets a message without a tag straight through", () => {
        const text = plain("hello");
        expect(assembler.addLive(text)).toBe(text);
    });

    it("lets go of the files it was holding when the chat is closed", () => {
        const file = sendFile(0, 2);
        const destroy = vi.spyOn(file, "destroy");
        assembler.addLive(file);

        assembler.dispose();

        expect(destroy).toHaveBeenCalled();
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).not.toHaveBeenCalled();
    });
});

describe("files of a send that are deleted, edited or late while the send is held or shown", () => {
    let assembler: MediaGroupAssembler;
    const shownLater = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        shownLater.mockClear();
        redactEvent.mockClear();
        assembler = new MediaGroupAssembler(shownLater);
    });
    afterEach(() => {
        assembler.dispose();
        vi.useRealTimers();
    });

    it("drops a file that is deleted while its send is still held: the gallery never shows it", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);

        expect(assembler.forget(files[1].id)).toBe(files[1]);
        assembler.addLive(files[2]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        expect(shownLater).toHaveBeenCalledOnce();
        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-2"]);
        // It comes again (a sync): it is not held again
        expect(assembler.hasJoined(files[1].id)).toBe(true);
    });

    it("shows nothing when every file of a held send was deleted, and the next file of the send is the first", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.addLive(files[0]);
        assembler.forget(files[0].id);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).not.toHaveBeenCalled();

        // The first of the send was deleted: the file that is left is shown, alone
        expect(assembler.addLive(files[1])).toBeUndefined();
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).toHaveBeenCalledWith(files[1], true);
        expect(files[1].type).toBe("image");
    });

    it("lets go of a file that was dropped, held or shown", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        const spies = files.map((file) => vi.spyOn(file, "destroy"));
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        assembler.forget(files[1].id);
        assembler.addLive(files[2]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        assembler.forget(files[2].id);

        expect(spies[1]).toHaveBeenCalledOnce();
        expect(spies[2]).toHaveBeenCalledOnce();
        expect(spies[0]).not.toHaveBeenCalled();
    });

    it("finds a file held for its gallery, or kept inside one, to edit it", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        expect(assembler.find(files[0].id)).toBe(files[0]);
        expect(assembler.find(files[1].id)).toBe(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        assembler.addLive(files[2]);
        expect(assembler.find(files[2].id)).toBe(files[2]);
        expect(assembler.find("$nowhere")).toBeUndefined();
    });

    it("deletes a file that comes late for a gallery this session deleted, and keeps it out of the gallery", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        files[0].remove();
        redactEvent.mockClear();

        expect(assembler.addLive(files[2])).toBeUndefined();

        expect(redactEvent.mock.calls.map((call) => (call as unknown as string[])[1])).toEqual(["$g1-2"]);
        expect(files[0].galleryMessages).toHaveLength(2);
    });

    it("does not put a file that comes late into a gallery that someone else deleted: it stands alone, where it can be seen", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        files[0].markAsRemoved();

        expect(assembler.addLive(files[2])).toBe(files[2]);

        expect(redactEvent).not.toHaveBeenCalled();
        expect(files[0].galleryMessages).toHaveLength(2);
    });

    it("tells the room when the files of a shown gallery change, by a late file or a deletion", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        const changed = vi.fn();
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        files[0].onMembersChanged = changed;

        assembler.addLive(files[2]);
        expect(changed).toHaveBeenCalledTimes(1);
        assembler.forget(files[1].id);
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it("puts a late file where it was sent, by its time, and never before the first file", () => {
        const at = (place: number, ts: number) => {
            const file = sendFile(place, 4);
            (file as unknown as { date: Date }).date = new Date(ts);
            return file;
        };
        const files = [at(0, 100), at(1, 200), at(3, 400), at(2, 300)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        assembler.addLive(files[2]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        assembler.addLive(files[3]);

        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2", "$g1-3"]);
    });

    it("shows a file again when its deletion was undone, back with its send", () => {
        const sentAt = (file: MatrixChatMessage, ts: number) => {
            (file as unknown as { date: Date }).date = new Date(ts);
            return file;
        };
        const files = [sentAt(sendFile(0, 3), 100), sentAt(sendFile(1, 3), 200), sentAt(sendFile(2, 3), 300)];
        files.forEach((file) => assembler.addLive(file));
        assembler.forget(files[1].id);
        expect(files[0].galleryMessages).toHaveLength(2);

        expect(assembler.undoForget(files[1].id)).toBe(true);
        expect(assembler.undoForget(files[1].id)).toBe(false);
        const again = sentAt(sendFile(1, 3), 200);
        expect(assembler.addRestored(again)).toBeUndefined();

        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
    });

    it("keeps a file inside its gallery when its deletion was undone before the file was ever taken out", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        files.forEach((file) => assembler.addLive(file));

        expect(assembler.undoForget(files[1].id)).toBe(false);

        expect(assembler.galleryOf(files[1].id)).toBe(files[0]);
        expect(files[0].galleryMessages).toHaveLength(3);
    });

    it("shows a restored file alone, without deleting it again, when its send was deleted meanwhile", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        files.forEach((file) => assembler.addLive(file));
        files[0].remove();
        assembler.forget(files[1].id);
        redactEvent.mockClear();

        assembler.undoForget(files[1].id);
        const again = sendFile(1, 3);

        expect(assembler.addRestored(again)).toBe(again);
        expect(redactEvent).not.toHaveBeenCalled();
    });
});

describe("sends that disagree, arrive slowly, or are interrupted by a rebuild of the list", () => {
    let assembler: MediaGroupAssembler;
    const shownLater = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        shownLater.mockClear();
        assembler = new MediaGroupAssembler(shownLater);
    });
    afterEach(() => {
        assembler.dispose();
        vi.useRealTimers();
    });

    it("leaves every file of a send as a plain message when its files disagree on how many there are", () => {
        const files = [sendFile(0, 3), sendFile(1, 2), sendFile(2, 3)];

        const list = assembler.joinHistory(files);

        expect(list).toEqual(files);
        expect(files.every((file) => file.type === "image")).toBe(true);
        expect(assembler.hasJoined(files[1].id)).toBe(false);
    });

    it("does not hold a live file that disagrees with its send on how many files there are", () => {
        const first = sendFile(0, 3);
        const other = sendFile(1, 2);
        assembler.addLive(first);

        expect(assembler.addLive(other)).toBe(other);
    });

    it("puts the files that come after a late first file into the same gallery, never a second one", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        // The wait for the rest ends: the first file is shown alone
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).toHaveBeenCalledWith(files[0], true);
        expect(files[0].type).toBe("image");

        expect(assembler.addLive(files[1])).toBeUndefined();
        expect(assembler.addLive(files[2])).toBeUndefined();

        expect(files[0].type).toBe("gallery");
        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS * 3);
        expect(shownLater).toHaveBeenCalledOnce();
    });

    it("tells the list when a first file shown alone becomes a gallery", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        const changed = vi.fn();
        assembler.addLive(files[0]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        files[0].onMembersChanged = changed;

        assembler.addLive(files[1]);

        expect(changed).toHaveBeenCalledOnce();
    });

    it("keeps what it held and joined when the list it was set aside for cannot be built, and lets go of it when it can", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.joinHistory(files);
        const waiting = sendFile(0, 3, { group: "waits" });
        assembler.addLive(waiting);

        const state = assembler.detach();
        expect(assembler.hasJoined(files[1].id)).toBe(false);
        expect(assembler.hasJoined(waiting.id)).toBe(false);
        assembler.restore(state);

        expect(assembler.hasJoined(files[1].id)).toBe(true);
        expect(assembler.hasJoined(waiting.id)).toBe(true);
        expect(assembler.forget(files[1].id)).toBe(files[1]);
        // Its wait starts over, and ends as it would have
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        expect(shownLater).toHaveBeenCalledWith(waiting, true);

        const destroy = vi.spyOn(waiting, "destroy");
        const again = sendFile(0, 3, { group: "again" });
        assembler.addLive(again);
        assembler.discard(assembler.detach());
        expect(destroy).not.toHaveBeenCalled();
        expect(assembler.hasJoined(again.id)).toBe(false);
    });

    it("cancels a deletion the server refused, so the file comes back", async () => {
        const cancelPendingEvent = vi.fn();
        const redaction = { status: "not_sent", isRedaction: () => true, getAssociatedId: () => "$g1-1" };
        const other = { status: "not_sent", isRedaction: () => true, getAssociatedId: () => "$elsewhere" };
        const refusing = {
            ...room,
            getPendingEvents: () => [other, redaction],
            client: { ...room.client, cancelPendingEvent, redactEvent: () => Promise.reject(new Error("refused")) },
        } as unknown as Room;
        const files = [sendFile(0, 2), sendFile(1, 2)];
        const file = new MatrixChatMessage(
            fakeEvent({ msgtype: "m.image", body: "a.png", url: "mxc://matrix.test/a.png" }, "$g1-1"),
            refusing
        );
        vi.spyOn(console, "error").mockImplementation(() => {});

        file.remove();
        await Promise.resolve();
        await Promise.resolve();

        expect(cancelPendingEvent).toHaveBeenCalledOnce();
        expect(cancelPendingEvent).toHaveBeenCalledWith(redaction);
        expect(files).toHaveLength(2);
    });

    it("edits the words of a file without making it, or its gallery, load again", async () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        files[0].joinGroup(files);
        const before = await settledContent(files[0]);
        expect(before.url).toBeDefined();

        files[1].modifyWords("hello");
        files[0].modifyWords("new words");

        const after = await settledContent(files[0]);
        expect(after.url).toBe(before.url);
        expect(after.urls).toEqual(before.urls);
        expect(get(files[1].content).body).toBe("hello");
        expect(get(files[0].isModified)).toBe(true);
    });

    it("does not keep the forwarded label on a file whose words were edited, as when the chat is opened again", () => {
        const forwarded = sendFile(0, 2, { extra: { "universe.forwarded": { from: "Alice" } } });
        (forwarded as unknown as { content: { update: (f: (c: unknown) => unknown) => void } }).content.update(
            (content) => ({ ...(content as object), forwarded: { from: "Alice" } })
        );
        expect(get(forwarded.content).forwarded).toBeDefined();

        forwarded.modifyWords("edited");

        expect(get(forwarded.content).forwarded).toBeUndefined();
    });

    it("logs, and does not throw, when cancelling a refused deletion itself fails", async () => {
        const failing = {
            ...room,
            getPendingEvents: () => {
                throw new Error("no pending events");
            },
            client: { ...room.client, redactEvent: () => Promise.reject(new Error("refused")) },
        } as unknown as Room;
        const file = new MatrixChatMessage(
            fakeEvent({ msgtype: "m.image", body: "a.png", url: "mxc://matrix.test/a.png" }, "$solo"),
            failing
        );
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);

        file.remove();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        process.off("unhandledRejection", unhandled);
        expect(logged).toHaveBeenCalledTimes(2);
        expect(unhandled).not.toHaveBeenCalled();
    });

    it("cancels every refused deletion of the file even though cancelling takes each out of the pending list", async () => {
        const pending: { status: string; isRedaction: () => boolean; getAssociatedId: () => string }[] = [
            { status: "not_sent", isRedaction: () => true, getAssociatedId: () => "$twice" },
            { status: "not_sent", isRedaction: () => true, getAssociatedId: () => "$twice" },
            { status: "not_sent", isRedaction: () => true, getAssociatedId: () => "$twice" },
        ];
        const cancelPendingEvent = vi.fn((event: unknown) => {
            pending.splice(pending.indexOf(event as (typeof pending)[number]), 1);
        });
        const refusing = {
            ...room,
            getPendingEvents: () => pending,
            client: { ...room.client, cancelPendingEvent, redactEvent: () => Promise.reject(new Error("refused")) },
        } as unknown as Room;
        const file = new MatrixChatMessage(
            fakeEvent({ msgtype: "m.image", body: "a.png", url: "mxc://matrix.test/a.png" }, "$twice"),
            refusing
        );
        vi.spyOn(console, "error").mockImplementation(() => {});

        file.remove();
        await Promise.resolve();
        await Promise.resolve();

        expect(cancelPendingEvent).toHaveBeenCalledTimes(3);
        expect(pending).toHaveLength(0);
    });
});

describe("what the gallery says about files it could not show, and an edited first file", () => {
    it("lists a file that could not be fetched beside the ones that could, so it is never silently missing", async () => {
        const members = [sendFile(0, 3), sendFile(1, 3, { mxc: "mxc://matrix.test/broken" }), sendFile(2, 3)];
        members[0].joinGroup(members);

        const shown = await settledContent(members[0]);

        expect(shown.urls).toEqual(["blob:mxc://matrix.test/beach-3.jpg"]);
        expect(shown.unavailable).toEqual([{ name: "beach-2.jpg", gone: false }]);
    });

    it("lists nothing as unavailable when every file could be fetched", async () => {
        const members = [sendFile(0, 2), sendFile(1, 2)];
        members[0].joinGroup(members);

        expect((await settledContent(members[0])).unavailable).toBeUndefined();
    });

    it("keeps the name of the first file when its words were edited (the edit is bundled with the event)", async () => {
        const content = {
            msgtype: "m.image",
            body: "first words",
            filename: "beach-1.jpg",
            info: { mimetype: "image/jpeg" },
            url: "mxc://matrix.test/beach-1.jpg",
            [SEND_GROUP_KEY]: "g1",
            [SEND_TOTAL_KEY]: 2,
        };
        const edited = {
            ...fakeEvent(content, "$g1-0"),
            getUnsigned: () => ({
                "m.relations": { "m.replace": { content: { "m.new_content": { body: "new words" } } } },
            }),
        } as unknown as MatrixEvent;
        const first = new MatrixChatMessage(edited, room);
        const members = [first, sendFile(1, 2)];
        first.joinGroup(members);

        const shown = await settledContent(first);

        expect(shown.body).toBe("new words");
        expect(shown.fileNames?.[0]).toBe("beach-1.jpg");
    });
});

describe("a file whose tag was read only after it was decrypted", () => {
    function encryptedFile(place: number, total: number) {
        const listeners: (() => void)[] = [];
        let content: Record<string, unknown> = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." };
        const event = {
            ...fakeEvent(content, `$g1-${place}`),
            getOriginalContent: () => content,
            on: (name: string, listener: () => void) => {
                if (name === MatrixEventEvent.Decrypted) listeners.push(listener);
            },
        } as unknown as MatrixEvent;
        return {
            message: new MatrixChatMessage(event, room),
            decrypt: () => {
                content = {
                    msgtype: "m.image",
                    body: `beach-${place + 1}.jpg`,
                    info: { mimetype: "image/jpeg" },
                    url: `mxc://matrix.test/beach-${place + 1}.jpg`,
                    [SEND_GROUP_KEY]: "g1",
                    [SEND_TOTAL_KEY]: total,
                };
                listeners.forEach((listener) => listener());
            },
        };
    }

    it("tells the room when it turns out to be a file of a send", () => {
        const { message, decrypt } = encryptedFile(1, 2);
        const tagged = vi.fn();
        message.onTagged = tagged;
        expect(message.groupTag).toBeUndefined();

        decrypt();

        expect(tagged).toHaveBeenCalledOnce();
        expect(message.groupTag).toEqual(expect.objectContaining({ total: 2 }));
    });
});

describe("a file that was listed alone and then turned out, once decrypted, to be one of a send", () => {
    let assembler: MediaGroupAssembler;
    const shownLater = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        shownLater.mockClear();
        assembler = new MediaGroupAssembler(shownLater);
    });
    afterEach(() => {
        assembler.dispose();
        vi.useRealTimers();
    });

    it("goes inside the gallery its send became, and leaves the list", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        const leave = vi.fn();

        expect(assembler.reconcile(files[2], leave)).toBe(true);

        expect(leave).toHaveBeenCalledOnce();
        expect(files[0].galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
    });

    it("stays in the list when it cannot join (the send is whole already)", () => {
        const files = [sendFile(0, 2), sendFile(1, 2), sendFile(1, 2)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        const leave = vi.fn();

        expect(assembler.reconcile(files[2], leave)).toBe(false);

        expect(leave).not.toHaveBeenCalled();
    });

    it("joins the files held for its send and completes it", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        const leave = vi.fn();

        expect(assembler.reconcile(files[2], leave)).toBe(true);
        expect(leave).toHaveBeenCalledOnce();
        // The last one that was missing arrives: the gallery is whole
        expect(assembler.addLive(files[1])).toBe(files[0]);
        expect(files[0].galleryMessages?.map((file) => file.id).sort()).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
        // Nobody was told of the file that came late through decryption, and the held file is fresh: the gallery is news
        expect(assembler.takeFresh(files[0])).toBe(true);
    });

    it("does not tell of the gallery again when the file that joined its send had told of itself already", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        files[2].notified = true;
        assembler.reconcile(files[2], vi.fn());

        expect(assembler.addLive(files[1])).toBe(files[0]);

        expect(assembler.takeFresh(files[0])).toBe(false);
    });

    /** A file with its own time, so that which of them came first can be told. */
    function datedFile(place: number, total: number, words?: string) {
        const name = `beach-${place + 1}.jpg`;
        const content = {
            msgtype: "m.image",
            body: words ?? name,
            ...(words ? { filename: name } : {}),
            info: { mimetype: "image/jpeg" },
            url: `mxc://matrix.test/${name}`,
            [SEND_GROUP_KEY]: "g1",
            [SEND_TOTAL_KEY]: total,
        };
        const event = { ...fakeEvent(content, `$g1-${place}`), getDate: () => new Date(1000 * (place + 1)) };
        return new MatrixChatMessage(event as unknown as MatrixEvent, room);
    }

    it("makes a first file that decrypted late the gallery, with its own words, when later files stood for the send", async () => {
        const [first, second, third] = [datedFile(0, 3, "my words"), datedFile(1, 3), datedFile(2, 3)];
        assembler.addLive(second);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        assembler.addLive(third);
        expect(second.galleryMessages?.map((file) => file.id)).toEqual(["$g1-1", "$g1-2"]);
        const left = vi.fn();

        expect(assembler.reconcile(first, left)).toBe(true);

        expect(left).toHaveBeenCalledExactlyOnceWith(second);
        expect(first.type).toBe("gallery");
        expect(first.galleryMessages?.map((file) => file.id)).toEqual(["$g1-0", "$g1-1", "$g1-2"]);
        expect((await settledContent(first)).body).toBe("my words");
        // The file that stood for the send is a plain file again, shown once
        expect(second.type).toBe("image");
        expect(second.galleryMessages).toBeUndefined();
        expect(assembler.galleryOf(third.id)).toBe(first);
        expect(assembler.galleryOf(second.id)).toBe(first);
    });

    it("leaves an earlier file alone, where it is seen, when the gallery already holds the whole send", () => {
        const [first, second, third] = [datedFile(0, 2), datedFile(1, 2), datedFile(2, 2)];
        assembler.addLive(second);
        assembler.addLive(third);
        const left = vi.fn();

        expect(assembler.reconcile(first, left)).toBe(false);

        expect(left).not.toHaveBeenCalled();
        expect(second.galleryMessages).toHaveLength(2);
    });

    it("stands for its send when nothing of it is here: the files that come next join it", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        const leave = vi.fn();

        expect(assembler.reconcile(files[0], leave)).toBe(false);
        expect(leave).not.toHaveBeenCalled();

        expect(assembler.addLive(files[1])).toBeUndefined();
        expect(files[0].type).toBe("gallery");
    });
});

describe("the freshness, the waits and the totals of a send that arrives slowly or in disorder", () => {
    let assembler: MediaGroupAssembler;
    const shownLater = vi.fn();
    beforeEach(() => {
        vi.useFakeTimers();
        shownLater.mockClear();
        assembler = new MediaGroupAssembler(shownLater);
    });
    afterEach(() => {
        assembler.dispose();
        vi.useRealTimers();
    });

    it("tells of a gallery when any of its files was fresh, not only the first", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        assembler.addLive(files[0], false);
        assembler.addLive(files[1], true);

        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        expect(shownLater).toHaveBeenCalledWith(files[0], true);
    });

    it("reads the same freshness when the last file completes the gallery", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.addLive(files[0], false);
        const shown = assembler.addLive(files[1], true);

        expect(shown).toBe(files[0]);
        expect(assembler.takeFresh(files[0])).toBe(true);
        expect(assembler.takeFresh(files[0])).toBeUndefined();
    });

    it("does not tell of a gallery whose files were all old", () => {
        const files = [sendFile(0, 2), sendFile(1, 2)];
        assembler.addLive(files[0], false);
        assembler.addLive(files[1], false);

        expect(assembler.takeFresh(files[0])).toBe(false);
    });

    it("keeps the waits where they were when the list it was set aside for cannot be built", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        assembler.addLive(files[0]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS - 500);
        const state = assembler.detach();
        vi.advanceTimersByTime(200);

        assembler.restore(state);
        vi.advanceTimersByTime(299);
        expect(shownLater).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);

        expect(shownLater).toHaveBeenCalledOnce();
    });

    it("waits for nothing when the chat was closed while its list was being built again", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        files.forEach((file) => assembler.addLive(file));
        const state = assembler.detach();
        assembler.dispose();
        const destroy = vi.spyOn(files[0], "destroy");

        assembler.restore(state);
        vi.advanceTimersByTime(MEDIA_GROUP_MAX_HOLD_MS * 2);

        expect(shownLater).not.toHaveBeenCalled();
        expect(destroy).toHaveBeenCalled();
    });

    it("ends a wait at once when it ran out while the list was being built again", () => {
        const files = [sendFile(0, 3), sendFile(1, 3)];
        assembler.addLive(files[0]);
        const state = assembler.detach();
        vi.advanceTimersByTime(MEDIA_GROUP_MAX_HOLD_MS);

        assembler.restore(state);

        expect(shownLater).toHaveBeenCalledOnce();
        expect(shownLater).toHaveBeenCalledWith(files[0], true);
    });

    it("shows files that disagree on how many there are as they are, and takes no more of that send", () => {
        const files = [sendFile(0, 3), sendFile(1, 2), sendFile(2, 3)];

        expect(assembler.addLive(files[0])).toBeUndefined();
        expect(assembler.addLive(files[1])).toBe(files[1]);
        // The one it was holding is shown as it is, not lost
        expect(shownLater).toHaveBeenCalledWith(files[0], true);
        // The send stays out of assembly: this one agrees with the first file, but it is not joined
        expect(assembler.addLive(files[2])).toBe(files[2]);
        vi.advanceTimersByTime(MEDIA_GROUP_MAX_HOLD_MS);
        expect(shownLater).toHaveBeenCalledOnce();
        expect(files.every((file) => file.type === "image")).toBe(true);
    });

    it("does not delete a late file a second time when its deletion was refused", () => {
        const files = [sendFile(0, 3), sendFile(1, 3), sendFile(2, 3)];
        assembler.addLive(files[0]);
        assembler.addLive(files[1]);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        files[0].remove();
        assembler.addLive(files[2]);
        redactEvent.mockClear();

        // The server refused to delete the late file: it is known as one that was dropped, so it can come back
        expect(assembler.undoForget(files[2].id)).toBe(true);
        const again = sendFile(2, 3);

        expect(assembler.addRestored(again)).toBe(again);
        expect(redactEvent).not.toHaveBeenCalled();
    });
});
