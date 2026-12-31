import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { EventStatus, MatrixEventEvent } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";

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
        botsChatIds: writable<string[]>([]),
        isAChatRoomIsVisible: () => true,
        navChat: writable("chat"),
        selectedChatMessageToReply: writable(null),
    };
});
vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../MatrixChatUser", () => ({ chatUserFactory: () => undefined }));

import { MatrixChatRoom } from "../MatrixChatRoom";
import type { MatrixChatMessage } from "../MatrixChatMessage";
import { MEDIA_GROUP_QUIET_MS, MediaGroupAssembler } from "../MatrixMediaGroupAssembler";
import { SEND_GROUP_KEY, SEND_TOTAL_KEY } from "../MatrixMediaGroup";
import { currentDeleteState, setDeleteState } from "../MatrixDeleteState";

const ME = "@me:matrix.test";
const FRIEND = "@friend:matrix.test";

const matrixRoom = {
    roomId: "!dm:matrix.test",
    client: {
        getUserId: () => ME,
        getSafeUserId: () => ME,
        getUser: () => null,
        redactEvent: () => Promise.resolve({}),
    },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: (id: string) => events.get(id),
} as unknown as Room;
const events = new Map<string, MatrixEvent>();

function fileEvent(place: number, total: number, options: { group?: string; sender?: string; name?: string } = {}) {
    const name = options.name ?? `shot-${place + 1}.png`;
    const group = options.group ?? "send-1";
    const content = {
        msgtype: "m.image",
        body: name,
        info: { mimetype: "image/png" },
        url: `mxc://matrix.test/${name}`,
        [SEND_GROUP_KEY]: group,
        [SEND_TOTAL_KEY]: total,
    };
    const event = {
        getId: () => `$${group}-${place}`,
        getDate: () => new Date(place * 1000),
        localTimestamp: 5,
        getSender: () => options.sender ?? FRIEND,
        getContent: () => content,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
    events.set(event.getId() ?? "", event);
    return event;
}

function editEvent(targetId: string, body: string, sender = FRIEND) {
    const content = { msgtype: "m.text", body, "m.new_content": { msgtype: "m.text", body } };
    return {
        getRelation: () => ({ rel_type: "m.replace", event_id: targetId }),
        getOriginalContent: () => content,
        getSender: () => sender,
        localTimestamp: 9,
    } as unknown as MatrixEvent;
}

function redactionOf(targetId: string) {
    return { getAssociatedId: () => targetId } as unknown as MatrixEvent;
}

function roomHolding() {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const notifyNewMessage = vi.fn();
    Object.assign(room, {
        matrixRoom,
        type: "direct",
        messages: new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id),
        hasPreviousMessage: writable(false),
        members: writable([]),
        areNotificationsMuted: writable(false),
        mediaGroups: new MediaGroupAssembler((lead, isFresh) => room["showLiveMessage"](lead, isFresh)),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        inMemoryEventsContent: new Map(),
        detachedMessages: new Map(),
        listWork: Promise.resolve(),
        notifyNewMessage,
    });
    return { room, notifyNewMessage };
}

describe("files sent together, arriving in a chat one by one", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("show as ONE message in the list, once the last file has come, and are told about once", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        // Nothing yet: the send is not whole
        expect(get(room.messages)).toHaveLength(0);
        room["handleNewMessage"](fileEvent(2, 3));

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].type).toBe("gallery");
        expect(list[0].galleryMessages).toHaveLength(3);
        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
        expect(notifyNewMessage).toHaveBeenCalledWith(list[0]);
    });

    it("show with what arrived when the rest never comes, after the short wait, told about once", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].galleryMessages).toHaveLength(2);
        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
    });

    it("never tell about my own files", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 2, { sender: ME }));
        room["handleNewMessage"](fileEvent(1, 2, { sender: ME }));

        expect(get(room.messages)).toHaveLength(1);
        expect(notifyNewMessage).not.toHaveBeenCalled();
    });

    it("ignore a file that comes again after it was put inside the gallery (the list built again after a gap)", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));
        room["handleNewMessage"](fileEvent(1, 2));

        room["handleNewMessage"](fileEvent(1, 2));
        room["handleNewMessage"](fileEvent(0, 2));

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].galleryMessages).toHaveLength(2);
    });

    it("put a file that comes after the gallery was shown inside it, never next to it", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        room["handleNewMessage"](fileEvent(2, 3));

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].galleryMessages).toHaveLength(3);
    });

    it("leave a single file, and every other message, as they are", () => {
        const { room } = roomHolding();
        const alone = fileEvent(0, 2, { group: "" });
        // No send name: an ordinary picture
        alone.getOriginalContent()[SEND_GROUP_KEY] = undefined;

        room["handleNewMessage"](alone);

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0].type).toBe("image");
    });
});

describe("deleting files that were sent together", () => {
    function galleryOfThree() {
        const holder = roomHolding();
        [0, 1, 2].forEach((place) => holder.room["handleNewMessage"](fileEvent(place, 3)));
        return holder.room;
    }

    it("marks the whole gallery deleted when its first file is deleted", () => {
        const room = galleryOfThree();
        const lead = get(room.messages)[0];

        room["handleMessageDeletion"](lead.id);

        expect(get(lead.isDeleted)).toBe(true);
    });

    it("takes a later file out of the gallery when only that file is deleted, and leaves the rest", () => {
        const room = galleryOfThree();
        const lead = get(room.messages)[0];
        const later = lead.galleryMessages?.[1];

        room["handleMessageDeletion"]("$send-1-1");

        expect(later).toBeDefined();
        expect(get(later?.isDeleted ?? writable(false))).toBe(true);
        expect(lead.galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-2"]);
        expect(get(lead.isDeleted)).toBe(false);
    });

    it("lets go of the held files when the chat is closed", () => {
        const { room } = roomHolding();
        const dispose = vi.spyOn(room["mediaGroups"], "dispose");
        room["handleNewMessage"](fileEvent(0, 3));

        room["mediaGroups"].dispose();

        expect(dispose).toHaveBeenCalled();
        expect(get(room.messages)).toHaveLength(0);
    });
});

describe("files of a send deleted, edited or refused while the send is still held", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("never shows a file deleted while it waited for the rest of its send", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));

        room["handleMessageDeletion"]("$send-1-1");
        room["handleNewMessage"](fileEvent(2, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-2"]);
    });

    it("applies an edit of the first file that arrives while it is held, so the gallery is told about with the edited words", () => {
        const { room, notifyNewMessage } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));

        room["handleMessageModification"](editEvent("$send-1-0", "edited words"));
        room["handleNewMessage"](fileEvent(1, 2));

        const lead = get(room.messages)[0];
        expect(get(lead.isModified)).toBe(true);
        expect(notifyNewMessage).toHaveBeenCalledWith(lead);
    });

    it("applies an edit to a file kept inside a shown gallery", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));
        room["handleNewMessage"](fileEvent(1, 2));

        room["handleMessageModification"](editEvent("$send-1-1", "later words"));

        expect(get(get(room.messages)[0].galleryMessages?.[1].isModified ?? writable(false))).toBe(true);
    });

    it("tells the shared files again when a late file joins or a file is deleted, though the list itself did not change", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        let emitted = 0;
        const stop = room.messages.subscribe(() => emitted++);
        const before = emitted;

        room["handleNewMessage"](fileEvent(2, 3));
        const afterLate = emitted;
        room["handleMessageDeletion"]("$send-1-1");

        stop();
        expect(afterLate).toBeGreaterThan(before);
        expect(emitted).toBeGreaterThan(afterLate);
    });

    it("shows the gallery again when the server refused the deletion of its first file", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));
        room["handleNewMessage"](fileEvent(1, 2));
        const lead = get(room.messages)[0];
        let redacted = true;
        (lead as unknown as { event: { isRedacted: () => boolean } }).event.isRedacted = () => redacted;
        room["handleMessageDeletion"](lead.id);
        expect(get(lead.isDeleted)).toBe(true);

        redacted = false;
        room["onRoomRedactionCancelled"](redactionOf(lead.id));

        expect(get(lead.isDeleted)).toBe(false);
    });

    it("puts back a file of the gallery whose deletion the server refused", async () => {
        const { room } = roomHolding();
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        room["handleMessageDeletion"]("$send-1-1");
        const lead = get(room.messages)[0];
        expect(lead.galleryMessages).toHaveLength(2);

        room["onRoomRedactionCancelled"](redactionOf("$send-1-1"));
        await room["listWork"];

        expect(get(room.messages)).toHaveLength(1);
        expect(lead.galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-1", "$send-1-2"]);
    });

    it("puts a file back inside its gallery when the server refuses the deletion of the first file too, as it does for a whole gallery", async () => {
        const { room } = roomHolding();
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        let redacted = true;
        (lead as unknown as { event: { isRedacted: () => boolean } }).event.isRedacted = () => redacted;
        room["handleMessageDeletion"]("$send-1-1");
        room["handleMessageDeletion"]("$send-1-2");
        room["handleMessageDeletion"](lead.id);

        // The SDK's queue gives up on everything at once: the second and third file first, the first file after them in the same turn
        redacted = false;
        room["onRoomRedactionCancelled"](redactionOf("$send-1-1"));
        room["onRoomRedactionCancelled"](redactionOf("$send-1-2"));
        room["onRoomRedactionCancelled"](redactionOf(lead.id));
        await room["listWork"];

        expect(get(room.messages)).toHaveLength(1);
        expect(get(lead.isDeleted)).toBe(false);
        expect(lead.galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-1", "$send-1-2"]);
    });

    it("puts a file that comes back after its gallery's first file went where it was sent, not at the end of the chat", async () => {
        const { room } = roomHolding();
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        // A message sent after the gallery
        room["handleNewMessage"](fileEvent(10, 1, { group: "later" }));
        const lead = get(room.messages)[0];
        // The person deletes the gallery: the first file and the second go from the chat, the deletion of the second is then refused
        lead.remove();
        room["handleMessageDeletion"]("$send-1-1");
        room["handleMessageDeletion"](lead.id);

        room["onRoomRedactionCancelled"](redactionOf("$send-1-1"));
        await room["listWork"];

        expect(Array.from(get(room.messages), (message) => message.id)).toEqual([
            "$send-1-0",
            "$send-1-1",
            "$later-10",
        ]);
    });

    it("puts a file that comes back at the end when it was sent before every loaded message and older ones can still be loaded", async () => {
        const { room } = roomHolding();
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        room["handleNewMessage"](fileEvent(10, 1, { group: "later" }));
        const lead = get(room.messages)[0];
        lead.remove();
        room["handleMessageDeletion"]("$send-1-1");
        room["handleMessageDeletion"](lead.id);
        // Messages older than the loaded ones can still be loaded: the file's place is among them
        room.messages.shift();
        room.hasPreviousMessage.set(true);

        room["onRoomRedactionCancelled"](redactionOf("$send-1-1"));
        await room["listWork"];

        expect(Array.from(get(room.messages), (message) => message.id)).toEqual(["$later-10", "$send-1-1"]);
    });
});

describe("a deletion left unsent when the page was closed", () => {
    async function settle() {
        // eslint-disable-next-line no-await-in-loop
        for (let i = 0; i < 6; i++) await Promise.resolve();
    }

    function pendingDeletion(targetId: string) {
        return {
            status: EventStatus.NOT_SENT,
            isRedaction: () => true,
            getAssociatedId: () => targetId,
        } as unknown as MatrixEvent;
    }

    function roomResending(pending: MatrixEvent[], resendEvent: () => Promise<unknown>) {
        const holder = roomHolding();
        const cancelPendingEvent = vi.fn();
        Object.assign(holder.room, {
            matrixRoom: {
                ...matrixRoom,
                getPendingEvents: () => pending,
                client: { ...matrixRoom.client, resendEvent, cancelPendingEvent },
            },
        });
        return { ...holder, cancelPendingEvent };
    }

    it("says Couldn't delete on the gallery when it fails again for a file that is kept inside the gallery", async () => {
        const redaction = pendingDeletion("$send-1-1");
        const { room, cancelPendingEvent } = roomResending([redaction], () => Promise.reject(new Error("offline")));
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        setDeleteState(lead.id, undefined);
        setDeleteState("$send-1-1", undefined);
        vi.spyOn(console, "error").mockImplementation(() => {});

        room["resendUnsentEvents"]();
        expect(currentDeleteState("$send-1-1")).toEqual({ kind: "deleting", done: 0, total: 1 });
        await settle();
        await room["listWork"];

        expect(cancelPendingEvent).toHaveBeenCalledWith(redaction);
        expect(currentDeleteState(lead.id)).toEqual({ kind: "failed", failed: 1, total: 3 });
        vi.restoreAllMocks();
    });

    it("counts every file of the gallery that fails again, the first file among them (it is sent last, so it fails last), once each", async () => {
        const redactions = ["$send-1-1", "$send-1-2", "$send-1-0"].map(pendingDeletion);
        const { room } = roomResending(redactions, () => Promise.reject(new Error("offline")));
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        vi.spyOn(console, "error").mockImplementation(() => {});

        room["resendUnsentEvents"]();
        await settle();
        await room["listWork"];

        expect(currentDeleteState(lead.id)).toEqual({ kind: "failed", failed: 3, total: 3 });
        expect(currentDeleteState("$send-1-1")).toBeUndefined();
        vi.restoreAllMocks();
    });

    it("keeps the line another file of the gallery set when the gallery's first file goes through", async () => {
        const redactions = ["$send-1-0", "$send-1-1"].map(pendingDeletion);
        let calls = 0;
        const { room } = roomResending(redactions, () => {
            calls += 1;
            return calls === 1 ? Promise.resolve({}) : Promise.reject(new Error("offline"));
        });
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        vi.spyOn(console, "error").mockImplementation(() => {});

        room["resendUnsentEvents"]();
        await settle();
        await room["listWork"];

        expect(currentDeleteState(lead.id)).toEqual({ kind: "failed", failed: 1, total: 3 });
        vi.restoreAllMocks();
    });

    it("counts the files of a gallery that are sent again as one deletion on the gallery, until every one has gone", async () => {
        const redactions = ["$send-1-1", "$send-1-2", "$send-1-0"].map(pendingDeletion);
        const answers: (() => void)[] = [];
        const { room } = roomResending(
            redactions,
            () =>
                new Promise((resolve) => {
                    answers.push(() => resolve({}));
                })
        );
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];

        room["resendUnsentEvents"]();
        await room["listWork"];
        expect(currentDeleteState(lead.id)).toEqual({ kind: "deleting", done: 0, total: 3 });

        answers[0]();
        await settle();
        await room["listWork"];
        expect(currentDeleteState(lead.id)).toEqual({ kind: "deleting", done: 1, total: 3 });

        answers[1]();
        answers[2]();
        await settle();
        await room["listWork"];
        expect(currentDeleteState(lead.id)).toBeUndefined();
        // A file that went keeps no line of its own, drawn or not
        expect(currentDeleteState("$send-1-1")).toBeUndefined();
        expect(currentDeleteState("$send-1-2")).toBeUndefined();
    });

    it("keeps counting a file whose deletion went through on its gallery after the echo took it out of the gallery", async () => {
        const redactions = ["$send-1-1", "$send-1-2", "$send-1-0"].map(pendingDeletion);
        const answers: (() => void)[] = [];
        const { room } = roomResending(
            redactions,
            () =>
                new Promise((resolve) => {
                    answers.push(() => resolve({}));
                })
        );
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        room["resendUnsentEvents"]();
        await room["listWork"];

        answers[0]();
        await settle();
        room["handleMessageDeletion"]("$send-1-1");
        answers[1]();
        await settle();
        await room["listWork"];

        // Two of the three files have gone (the first is still on its way): "2 of 3", not "1 of 2"
        expect(currentDeleteState(lead.id)).toEqual({ kind: "deleting", done: 2, total: 3 });
    });

    it("shows the file that could not be deleted on its own, not inside a gallery whose first file was deleted", async () => {
        const { room, cancelPendingEvent } = roomResending([pendingDeletion("$send-1-1")], () =>
            Promise.reject(new Error("offline"))
        );
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        room["handleMessageDeletion"](lead.id);
        setDeleteState(lead.id, undefined);
        vi.spyOn(console, "error").mockImplementation(() => {});
        // What the SDK does when the deletion is given up: the pending deletion is cancelled, which says so
        cancelPendingEvent.mockImplementation(() => room["onRoomRedactionCancelled"](redactionOf("$send-1-1")));

        room["resendUnsentEvents"]();
        await settle();
        await room["listWork"];

        // Drawn: the deleted gallery, and the file on its own, with its own line, not deleted
        const drawn = Array.from(get(room.messages));
        expect(drawn.map((message) => message.id)).toEqual([lead.id, "$send-1-1"]);
        expect(lead.galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-2"]);
        const file = drawn[1];
        expect(get(file.isDeleted)).toBe(false);
        expect(get(file.deleteState ?? writable(undefined))).toEqual({ kind: "failed", failed: 1, total: 1 });
        expect(currentDeleteState(lead.id)).toBeUndefined();
        vi.restoreAllMocks();
    });

    it("lets the gallery go when the server's echo took every file with a deletion out of it before they all settled", async () => {
        const redactions = ["$send-1-1", "$send-1-2"].map(pendingDeletion);
        const answers: (() => void)[] = [];
        const { room } = roomResending(
            redactions,
            () =>
                new Promise((resolve) => {
                    answers.push(() => resolve({}));
                })
        );
        [0, 1, 2].forEach((place) => room["handleNewMessage"](fileEvent(place, 3, { name: `p${place}.png` })));
        const lead = get(room.messages)[0];
        room["resendUnsentEvents"]();
        await room["listWork"];
        expect(currentDeleteState(lead.id)).toEqual({ kind: "deleting", done: 0, total: 2 });

        // The echoes of the deletions arrive, then the sends answer
        room["handleMessageDeletion"]("$send-1-1");
        room["handleMessageDeletion"]("$send-1-2");
        answers.forEach((answer) => answer());
        await settle();
        await room["listWork"];

        expect(currentDeleteState(lead.id)).toBeUndefined();
    });

    it("says Couldn't delete on the file itself when it is drawn on its own, and nothing when the deletion goes through", async () => {
        const { room } = roomResending([pendingDeletion("$a")], () => Promise.reject(new Error("offline")));
        vi.spyOn(console, "error").mockImplementation(() => {});
        setDeleteState("$a", undefined);
        room["resendUnsentEvents"]();
        await settle();
        expect(currentDeleteState("$a")).toEqual({ kind: "failed", failed: 1, total: 1 });
        vi.restoreAllMocks();

        const sent = roomResending([pendingDeletion("$b")], () => Promise.resolve({}));
        setDeleteState("$b", undefined);
        sent.room["resendUnsentEvents"]();
        await settle();
        expect(currentDeleteState("$b")).toBeUndefined();
    });
});

describe("the list built again after a gap", () => {
    it("keeps the galleries it shows deletable and editable when it cannot be built", async () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 2));
        room["handleNewMessage"](fileEvent(1, 2));
        const lead = get(room.messages)[0];
        Object.assign(room, {
            previousMessagesLoad: undefined,
            timelineWindow: {},
            matrixRoom: {
                ...matrixRoom,
                getLiveTimeline: () => ({ getTimelineSet: () => ({}), getState: () => undefined }),
                client: matrixRoom.client,
            },
            initMatrixRoomMessagesAndReactions: () => Promise.reject(new Error("no connection")),
        });
        vi.spyOn(console, "error").mockImplementation(() => {});

        room["onRoomTimelineReset"]();
        await room["listWork"];

        expect(get(room.messages)).toHaveLength(1);
        expect(get(room.messages)[0]).toBe(lead);
        room["handleMessageDeletion"]("$send-1-1");
        expect(lead.galleryMessages).toHaveLength(1);
    });
});

describe("who can edit the files of a send", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("ignores an edit by someone else of a file that waits for its gallery, or is kept inside one", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));

        // The sender of the files is FRIEND: Mallory's edits change nothing, held or shown
        room["handleMessageModification"](editEvent("$send-1-0", "mine now", "@mallory:matrix.test"));
        room["handleMessageModification"](editEvent("$send-1-1", "mine too", "@mallory:matrix.test"));
        room["handleNewMessage"](fileEvent(2, 3));
        room["handleMessageModification"](editEvent("$send-1-2", "and this", "@mallory:matrix.test"));

        const lead = get(room.messages)[0];
        expect(get(lead.isModified)).toBe(false);
        lead.galleryMessages?.forEach((file) => expect(get(file.isModified)).toBe(false));
    });

    it("ignores an edit by someone else of a plain message in the list", () => {
        const { room } = roomHolding();
        const alone = fileEvent(0, 2, { group: "" });
        alone.getOriginalContent()[SEND_GROUP_KEY] = undefined;
        room["handleNewMessage"](alone);
        const message = get(room.messages)[0];

        room["handleMessageModification"](editEvent(message.id, "not yours", "@mallory:matrix.test"));
        expect(get(message.isModified)).toBe(false);

        room["handleMessageModification"](editEvent(message.id, "mine", FRIEND));
        expect(get(message.isModified)).toBe(true);
    });
});

describe("files sent together: what the review of the first build asked for", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function reactionTo(targetId: string, key = "👍") {
        return {
            getRelation: () => ({ rel_type: "m.annotation", event_id: targetId, key }),
            getSender: () => FRIEND,
            getId: () => "$reaction-1",
            getContent: () => ({ "m.relates_to": { rel_type: "m.annotation", event_id: targetId, key } }),
        } as unknown as MatrixEvent;
    }

    it("puts a reaction on a file kept inside a gallery, or held for one", () => {
        const { room } = roomHolding();
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        // Held: nothing is in the list yet
        room["handleNewMessageReaction"](reactionTo("$send-1-1"), room.messages);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        const lead = get(room.messages)[0];
        expect(lead.galleryMessages?.[1].reactions.get("👍")).toBeDefined();

        // Shown now, inside the gallery
        room["handleNewMessageReaction"](reactionTo("$send-1-0", "🎉"), room.messages);
        expect(lead.reactions.get("🎉")).toBeDefined();
    });

    it("takes back a reaction that is removed while its file waits for the rest of its send", () => {
        const { room } = roomHolding();
        vi.spyOn(matrixRoom.client, "getUser").mockReturnValue({ userId: FRIEND } as never);
        room["handleNewMessage"](fileEvent(0, 3));
        room["handleNewMessage"](fileEvent(1, 3));
        room["handleNewMessageReaction"](reactionTo("$send-1-0"), room.messages);
        const held = room["mediaGroups"].find("$send-1-0");
        expect(held?.reactions.get("👍")?.users.get(FRIEND)).toBeDefined();

        room["handleReactionDeletion"]({ getSender: () => FRIEND } as unknown as MatrixEvent, "$reaction-1");

        expect(held?.reactions.get("👍")?.users.get(FRIEND)).toBeUndefined();
    });

    it("tells of a gallery when a later file was fresh, though the first one was old", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 2), false);
        room["handleNewMessage"](fileEvent(1, 2), true);

        expect(get(room.messages)).toHaveLength(1);
        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
    });

    it("says the same when the wait ends before the last file comes", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 3), false);
        room["handleNewMessage"](fileEvent(1, 3), true);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);

        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
    });

    it("does not tell of a gallery whose files were all old", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 2), false);
        room["handleNewMessage"](fileEvent(1, 2), false);

        expect(notifyNewMessage).not.toHaveBeenCalled();
    });

    /** A file that arrives encrypted: listed on its own until it is decrypted and found to belong to a send. */
    function encryptedFile(place: number, total: number) {
        const listeners: (() => void)[] = [];
        let content: Record<string, unknown> = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." };
        const event = {
            getId: () => `$send-1-${place}`,
            getDate: () => new Date(place * 1000),
            localTimestamp: 5,
            getSender: () => FRIEND,
            getContent: () => content,
            getOriginalContent: () => content,
            getUnsigned: () => ({}),
            isDecryptionFailure: () => false,
            isRedacted: () => false,
            replacingEventId: () => undefined,
            on: (name: string, listener: () => void) => {
                if (name === MatrixEventEvent.Decrypted) listeners.push(listener);
            },
            off: () => {},
        } as unknown as MatrixEvent;
        return {
            event,
            decrypt: () => {
                content = {
                    msgtype: "m.image",
                    body: `shot-${place + 1}.png`,
                    info: { mimetype: "image/png" },
                    url: `mxc://matrix.test/shot-${place + 1}.png`,
                    [SEND_GROUP_KEY]: "send-1",
                    [SEND_TOTAL_KEY]: total,
                };
                listeners.forEach((listener) => listener());
            },
        };
    }

    it("takes a file that was decrypted late out of the list, and into the send it belongs to", () => {
        const { room } = roomHolding();
        const late = encryptedFile(1, 2);
        room["handleNewMessage"](late.event, false);
        room["handleNewMessage"](fileEvent(0, 2), false);
        expect(get(room.messages)).toHaveLength(1);

        late.decrypt();

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].type).toBe("gallery");
        expect(list[0].galleryMessages).toHaveLength(2);
    });

    it("keeps the first file in the list, as the gallery, when it decrypts after the later files were shown", () => {
        const { room } = roomHolding();
        const late = encryptedFile(0, 2);
        room["handleNewMessage"](late.event, false);
        room["handleNewMessage"](fileEvent(1, 2), false);
        vi.advanceTimersByTime(MEDIA_GROUP_QUIET_MS);
        // The later file and the one that is not read yet are two rows
        expect(get(room.messages)).toHaveLength(2);

        late.decrypt();

        const list = get(room.messages);
        expect(list).toHaveLength(1);
        expect(list[0].id).toBe("$send-1-0");
        expect(list[0].galleryMessages?.map((file) => file.id)).toEqual(["$send-1-0", "$send-1-1"]);
    });

    it("remembers that it told of a message, so that file is not told of twice", () => {
        const { room, notifyNewMessage } = roomHolding();

        room["handleNewMessage"](fileEvent(0, 1, { group: "single" }));

        expect(notifyNewMessage).toHaveBeenCalledTimes(1);
        expect(get(room.messages)[0].notified).toBe(true);
    });

    it("does not add what it was decrypting when the chat was closed meanwhile", async () => {
        vi.useRealTimers();
        const { room } = roomHolding();
        let finishDecrypting: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            finishDecrypting = resolve;
        });
        Object.assign(room, {
            matrixRoom: {
                ...matrixRoom,
                off: vi.fn(),
                client: { ...matrixRoom.client, decryptEventIfNeeded: () => gate },
            },
            members: writable([]),
            detachedMessages: new Map(),
            hasUnreadMessages: writable(false),
            unreadNotificationCount: writable(0),
        });
        const event = {
            ...fileEvent(0, 1, { group: "gone" }),
            isEncrypted: () => true,
            getAge: () => 0,
            getType: () => "m.room.message",
            getRelation: () => null,
            status: null,
        } as unknown as MatrixEvent;
        const roomOfEvent = { getUnreadNotificationCount: () => 0 } as unknown as Room;

        const handle = vi.spyOn(room as unknown as { handleNewMessage: () => void }, "handleNewMessage");

        room["onRoomTimeline"](event, roomOfEvent, false, false, { liveEvent: true } as never);
        room.destroy();
        finishDecrypting();
        await room["listWork"];

        expect(handle).not.toHaveBeenCalled();
        expect(get(room.messages)).toHaveLength(0);
    });
});

describe("saving a new note from an Ask to meet card", () => {
    it("sends it the way that leaves no stuck copy behind when it fails", async () => {
        const sendOrDrop = vi.fn(() => Promise.reject(new Error("offline")));
        const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
        Object.assign(room, { sendOrDrop });
        const tap = { uuid: "uuid-lina", name: "Lina", hello: "My words" };
        await expect(room.sendMeet("Change my note", tap)).rejects.toThrow("offline");
        expect(sendOrDrop).toHaveBeenCalledWith(
            expect.objectContaining({ body: "Change my note", "universe.meet": { v: 1, ...tap } })
        );
    });
});

describe("the parts of a file review's answer", () => {
    const bot = "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain";
    const told = (content: Record<string, unknown>) => {
        const { room, notifyNewMessage } = roomHolding();
        const event = { getSender: () => bot, getContent: () => content } as unknown as MatrixEvent;
        room["showLiveMessage"]({ id: "$part", senderId: bot } as unknown as MatrixChatMessage, true, false, event);
        return notifyNewMessage;
    };

    it("ring nobody on their own: neither a review card nor its notes file", () => {
        const card = {
            v: 1,
            card: "finished",
            review: "rev-1",
            file: { name: "pack.zip", bytes: 1, archive: true },
            state: "finished",
            found: 1,
            readHere: 1,
            reviewed: 1,
            cantRead: [],
            cantReadMore: 0,
            flagged: 0,
            toLook: 0,
            notYet: [],
            notYetMore: 0,
            problems: [],
            problemsMore: 0,
        };
        expect(told({ msgtype: "m.notice", body: "x", "universe.review": card })).not.toHaveBeenCalled();
        expect(
            told({ msgtype: "m.file", body: "review-notes.md", "universe.review.notes": true })
        ).not.toHaveBeenCalled();
    });
});

describe("a file review's card arriving", () => {
    const BOT_ID = "@bot_0b7c1d2e-1111-4222-8333-944455556666:domain";
    const card = (alone: boolean) => ({
        msgtype: "m.notice",
        body: "pack.zip 2 / 2",
        "universe.review": {
            v: 1,
            card: "finished",
            review: "rev-1",
            file: { name: "pack.zip", bytes: 100, archive: true },
            state: "finished",
            found: 2,
            readHere: 2,
            reviewed: 2,
            cantRead: [],
            cantReadMore: 0,
            flagged: 0,
            toLook: 0,
            notYet: [],
            notYetMore: 0,
            problems: [],
            problemsMore: 0,
            ...(alone ? { alone: true } : {}),
        },
    });

    it("is told about only when no words came with it", () => {
        for (const alone of [false, true]) {
            const { room, notifyNewMessage } = roomHolding();
            const message = { id: `$card${String(alone)}`, senderId: BOT_ID } as unknown as MatrixChatMessage;
            const event = { getSender: () => BOT_ID, getContent: () => card(alone) } as unknown as MatrixEvent;
            room["showLiveMessage"](message, true, true, event);
            expect(notifyNewMessage).toHaveBeenCalledTimes(alone ? 1 : 0);
        }
    });
});
