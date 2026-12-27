import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { EventStatus } from "matrix-js-sdk";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string | undefined) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { SEND_GROUP_KEY, SEND_TOTAL_KEY } from "../MatrixMediaGroup";
import { currentDeleteState, setDeleteState } from "../MatrixDeleteState";

function fakeEvent(content: Record<string, unknown>, id: string): MatrixEvent {
    return {
        getId: () => id,
        getDate: () => new Date(0),
        getSender: () => "@me:matrix.test",
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

/** A redaction the chat server has not taken, as the SDK keeps it in the room's pending list. */
function pendingRedaction(target: string, status: EventStatus = EventStatus.NOT_SENT): MatrixEvent {
    return {
        status,
        isRedaction: () => true,
        getAssociatedId: () => target,
    } as unknown as MatrixEvent;
}

interface Pending {
    resolve: () => void;
    reject: (error: Error) => void;
}

let pending = new Map<string, Pending>();
let pendingEvents: MatrixEvent[] = [];
const redactEvent = vi.fn((_roomId: string, id: string) => {
    return new Promise<object>((resolve, reject) => {
        pending.set(id, { resolve: () => resolve({}), reject });
    });
});
const cancelPendingEvent = vi.fn();
const room = {
    roomId: "!dm:matrix.test",
    client: {
        getUserId: () => "@me:matrix.test",
        getSafeUserId: () => "@me:matrix.test",
        getUser: () => null,
        redactEvent,
        cancelPendingEvent,
    },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
    getPendingEvents: () => pendingEvents,
} as unknown as Room;

function textMessage(id: string) {
    return new MatrixChatMessage(fakeEvent({ msgtype: "m.text", body: "hello" }, id), room);
}

function gallery(total: number) {
    const files = Array.from(
        { length: total },
        (_, place) =>
            new MatrixChatMessage(
                fakeEvent(
                    {
                        msgtype: "m.image",
                        body: `beach-${place + 1}.jpg`,
                        info: { mimetype: "image/jpeg" },
                        url: `mxc://matrix.test/beach-${place + 1}.jpg`,
                        [SEND_GROUP_KEY]: "g1",
                        [SEND_TOTAL_KEY]: total,
                    },
                    `$g1-${place}`
                ),
                room
            )
    );
    files[0].joinGroup(files);
    return files;
}

/** Lets the delete code run on: its answers come back through promises. */
async function flush() {
    // eslint-disable-next-line no-await-in-loop
    for (let i = 0; i < 6; i++) await Promise.resolve();
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    pending = new Map();
    pendingEvents = [];
    redactEvent.mockClear();
    cancelPendingEvent.mockClear();
    for (const id of ["$one", "$g1-0", "$g1-1", "$g1-2"]) setDeleteState(id, undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("a delete that is on its way", () => {
    it("says Deleting… until the chat server has taken it, then says nothing", async () => {
        const message = textMessage("$one");
        expect(get(message.deleteState)).toBeUndefined();
        message.remove();
        expect(get(message.deleteState)).toEqual({ kind: "deleting", done: 0, total: 1 });
        pending.get("$one")?.resolve();
        await flush();
        expect(get(message.deleteState)).toBeUndefined();
        expect(cancelPendingEvent).not.toHaveBeenCalled();
    });

    it("does not send the deletion twice when it is asked again while it is on its way", () => {
        const message = textMessage("$one");
        message.remove();
        message.remove();
        expect(redactEvent).toHaveBeenCalledTimes(1);
    });

    it("counts the files of a gallery that went", async () => {
        const files = gallery(3);
        files[0].remove();
        expect(get(files[0].deleteState)).toEqual({ kind: "deleting", done: 0, total: 3 });
        pending.get("$g1-1")?.resolve();
        await flush();
        expect(get(files[0].deleteState)).toEqual({ kind: "deleting", done: 1, total: 3 });
        pending.get("$g1-2")?.resolve();
        pending.get("$g1-0")?.resolve();
        await flush();
        expect(get(files[0].deleteState)).toBeUndefined();
    });
});

describe("a delete that did not go through", () => {
    it("takes the deletion back at once and says Couldn't delete, so the message is shown again", async () => {
        const message = textMessage("$one");
        const redaction = pendingRedaction("$one");
        pendingEvents = [redaction];
        message.remove();
        pending.get("$one")?.reject(new Error("offline"));
        await flush();
        expect(get(message.deleteState)).toEqual({ kind: "failed", failed: 1, total: 1 });
        expect(cancelPendingEvent).toHaveBeenCalledTimes(1);
        expect(cancelPendingEvent).toHaveBeenCalledWith(redaction);
    });

    it("only takes back the deletions that failed, and only those not sent", async () => {
        const files = gallery(3);
        const failed = pendingRedaction("$g1-0");
        pendingEvents = [
            failed,
            pendingRedaction("$g1-1", EventStatus.SENDING),
            pendingRedaction("$somewhere-else"),
            {
                status: EventStatus.NOT_SENT,
                isRedaction: () => false,
                getAssociatedId: () => "$g1-0",
            } as unknown as MatrixEvent,
        ];
        files[0].remove();
        pending.get("$g1-1")?.resolve();
        pending.get("$g1-2")?.resolve();
        pending.get("$g1-0")?.reject(new Error("429"));
        await flush();
        expect(cancelPendingEvent.mock.calls).toEqual([[failed]]);
    });

    it("keeps the failed line on the gallery when its first file is one that failed, counting the files that stayed", async () => {
        const files = gallery(3);
        pendingEvents = [pendingRedaction("$g1-2"), pendingRedaction("$g1-0")];
        files[0].remove();
        // The chat server's queue gives up on a deletion and on everything behind it: the first file is sent last, so it is among them
        pending.get("$g1-1")?.resolve();
        pending.get("$g1-2")?.reject(new Error("429"));
        pending.get("$g1-0")?.reject(new Error("429"));
        await flush();
        expect(get(files[0].deleteState)).toEqual({ kind: "failed", failed: 2, total: 3 });
        // The file that stayed comes back inside the gallery: it has no line of its own
        expect(currentDeleteState("$g1-2")).toBeUndefined();
        expect(cancelPendingEvent).toHaveBeenCalledTimes(2);
    });

    it("gives each file that stayed its own line when the first file went anyway (the gallery is then the deleted tile)", async () => {
        const files = gallery(3);
        pendingEvents = [pendingRedaction("$g1-1"), pendingRedaction("$g1-2")];
        files[0].remove();
        pending.get("$g1-0")?.resolve();
        pending.get("$g1-1")?.reject(new Error("429"));
        pending.get("$g1-2")?.reject(new Error("429"));
        await flush();
        expect(get(files[0].deleteState)).toBeUndefined();
        expect(currentDeleteState("$g1-1")).toEqual({ kind: "failed", failed: 1, total: 1 });
        expect(currentDeleteState("$g1-2")).toEqual({ kind: "failed", failed: 1, total: 1 });
        // A message built again for a file that came back shows it
        const again = new MatrixChatMessage(fakeEvent({ msgtype: "m.image", body: "beach-2.jpg" }, "$g1-1"), room);
        expect(get(again.deleteState)).toEqual({ kind: "failed", failed: 1, total: 1 });
    });

    it("Try again sends the deletion again and says Deleting… in place of the failed line", async () => {
        const message = textMessage("$one");
        pendingEvents = [pendingRedaction("$one")];
        message.remove();
        pending.get("$one")?.reject(new Error("offline"));
        await flush();
        expect(get(message.deleteState)?.kind).toBe("failed");
        pendingEvents = [];
        message.remove();
        expect(redactEvent).toHaveBeenCalledTimes(2);
        expect(get(message.deleteState)).toEqual({ kind: "deleting", done: 0, total: 1 });
        pending.get("$one")?.resolve();
        await flush();
        expect(get(message.deleteState)).toBeUndefined();
    });

    it("Try again on a gallery deletes the files that are in it now (the ones that stayed)", async () => {
        const files = gallery(3);
        pendingEvents = [pendingRedaction("$g1-0"), pendingRedaction("$g1-1"), pendingRedaction("$g1-2")];
        files[0].remove();
        pending.get("$g1-0")?.reject(new Error("offline"));
        pending.get("$g1-1")?.reject(new Error("offline"));
        pending.get("$g1-2")?.reject(new Error("offline"));
        await flush();
        expect(get(files[0].deleteState)).toEqual({ kind: "failed", failed: 3, total: 3 });
        redactEvent.mockClear();
        pendingEvents = [];
        files[0].remove();
        expect(redactEvent.mock.calls.map((call) => call[1])).toEqual(["$g1-1", "$g1-2", "$g1-0"]);
        expect(get(files[0].deleteState)).toEqual({ kind: "deleting", done: 0, total: 3 });
    });
});

describe("a leftover Couldn't delete", () => {
    it("is gone once the message is deleted after all (the chat server took the deletion, or someone else deleted it)", () => {
        const message = textMessage("$one");
        setDeleteState("$one", { kind: "failed", failed: 1, total: 1 });
        message.markAsRemoved();
        expect(get(message.deleteState)).toBeUndefined();
    });

    it("leaves a delete that is on its way alone when the local echo marks the message deleted", () => {
        const message = textMessage("$one");
        message.remove();
        message.markAsRemoved();
        expect(get(message.deleteState)).toEqual({ kind: "deleting", done: 0, total: 1 });
    });
});
