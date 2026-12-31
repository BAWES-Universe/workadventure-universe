import { describe, expect, it, vi } from "vitest";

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
    resolveMatrixMediaUrl: (_client: unknown, url: string) => Promise.resolve(`blob:${url}`),
    changingMatrixAvatarStore: () => ({ subscribe: () => () => {} }),
}));
vi.mock("../MatrixSecurity", () => ({
    matrixSecurity: { restoreRoomsMessages: () => Promise.resolve() },
}));
vi.mock("../MatrixChatRoomMember", () => ({ MatrixChatRoomMember: class {} }));
vi.mock("../MatrixChatMessage", () => ({ MatrixChatMessage: class {} }));
vi.mock("../MatrixChatMessageReaction", () => ({ MatrixChatMessageReaction: class {} }));

import { MatrixChatRoom } from "../MatrixChatRoom";

const file = (id: string, ts: number, url: string) => ({
    getId: () => id,
    getTs: () => ts,
    getType: () => "m.room.message",
    getSender: () => "@me:matrix.test",
    isRedacted: () => false,
    getOriginalContent: () => ({ body: "a.zip", url, info: { size: 9 } }),
});
const card = { ...file("$card", 20, ""), getOriginalContent: () => ({ body: "card" }) };

const stretch = (
    events: unknown[],
    before: unknown[][] = []
): { getEvents: () => unknown[]; getNeighbouringTimeline: () => unknown } => ({
    getEvents: () => events,
    getNeighbouringTimeline: () => (before.length ? stretch(before[0], before.slice(1)) : null),
});

/** Only what `reviewedFile` reads of a room: the live stretch of the chat, and the stretch that holds a message. */
function room(live: unknown[], older: unknown[] = [], before: unknown[][] = []) {
    return {
        matrixRoom: {
            client: { getUserId: () => "@me:matrix.test" },
            getMember: () => undefined,
            getLiveTimeline: () => stretch(live),
            getUnfilteredTimelineSet: () => ({
                getTimelineForEvent: (id: string) =>
                    [live, older]
                        .filter((events) => events.some((event) => (event as typeof card).getId() === id))
                        .map((events) => stretch(events, events === older ? before : []))[0] ?? null,
            }),
        },
    };
}

const reviewed = async (from: ReturnType<typeof room>, source?: string) =>
    (await MatrixChatRoom.prototype.reviewedFile.call(from as unknown as MatrixChatRoom, "a.zip", 9, "$card", source))
        ?.url;

describe("the file a review card's links read", () => {
    it("is the message the card names, also after the same name was sent again while it was reviewed", async () => {
        const live = [file("$1", 10, "first"), file("$2", 15, "replacement"), card];
        expect(await reviewed(room(live), "$1")).toBe("blob:first");
    });

    it("is never another file when the named message is gone", async () => {
        const gone = { ...file("$1", 10, "first"), isRedacted: () => true };
        expect(await reviewed(room([gone, file("$2", 15, "other"), card]), "$1")).toBeUndefined();
    });

    it("is not guessed between two files of the same name and size when the card names none", async () => {
        expect(await reviewed(room([file("$1", 10, "first"), file("$2", 15, "second"), card]))).toBeUndefined();
    });

    it("is the one that was there when the card came", async () => {
        expect(await reviewed(room([file("$1", 10, "first"), card, file("$2", 30, "later")]))).toBe("blob:first");
    });

    it("is found beside the card after a gap, not among the newer messages", async () => {
        expect(await reviewed(room([file("$2", 30, "later")], [file("$1", 10, "first"), card]))).toBe("blob:first");
    });

    it("is found in an earlier stretch linked to the card's", async () => {
        const linked = room([], [card], [[file("$2", 15, "nearer")], [file("$1", 10, "first")]]);
        expect(await reviewed(linked, "$2")).toBe("blob:nearer");
        expect(await reviewed(room([], [card], [[], [file("$1", 10, "first")]]))).toBe("blob:first");
    });

    it("is not guessed when the card is not loaded", async () => {
        expect(await reviewed(room([file("$2", 30, "later")]))).toBeUndefined();
    });
});
