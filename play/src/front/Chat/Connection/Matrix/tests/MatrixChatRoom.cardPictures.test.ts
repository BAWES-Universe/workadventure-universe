import { describe, expect, it, vi } from "vitest";
import { get, writable } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { SearchableArrayStore } from "@workadventure/store-utils";
import { CARD_PICTURES_EVENT, buildCardPictures, buildReplyBlocks } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";

vi.mock("../../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../../Phaser/Entity/CharacterLayerManager", () => ({ CharacterLayerManager: {} }));
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        MATRIX_ADMIN_USER: "admin",
        MATRIX_DOMAIN: "matrix.test",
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
vi.mock("../MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { MatrixChatRoom } from "../MatrixChatRoom";
import { MatrixChatMessage } from "../MatrixChatMessage";

const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const ME = "@me:matrix.test";

const bare = JSON.parse(JSON.stringify(lampShortlist)) as typeof lampShortlist;
if (bare.kind === "shortlist") for (const item of bare.items) delete item.picture;
const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: bare }]);
if (!built.ok) throw new Error("fixture does not build");
const reply = built.reply;

const events = new Map<string, MatrixEvent>();
const matrixRoom = {
    roomId: "!dm:matrix.test",
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null, getDomain: () => "matrix.test" },
    getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
    getLiveTimeline: () => ({ getState: () => ({ hasSufficientPowerLevelFor: () => false }) }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: (id: string) => events.get(id),
} as unknown as Room;

function wordsEvent() {
    return {
        getId: () => "$words",
        getDate: () => new Date(0),
        getSender: () => BRICK,
        getOriginalContent: () => ({
            msgtype: "m.text",
            body: reply.body,
            "universe.blocks": reply.blocks,
        }),
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

function picturesEvent(options: { id?: string; target?: string; redacted?: { value: boolean } } = {}) {
    const content = buildCardPictures("$words", [
        { segment: 1, item: 0, picture: { source: "page", media: "mxc://matrix.test/abc" } },
    ]);
    const event = {
        getId: () => options.id ?? "$pictures",
        getType: () => CARD_PICTURES_EVENT,
        getSender: () => BRICK,
        getTs: () => 5,
        isRedacted: () => options.redacted?.value === true,
        getRelation: () => ({ rel_type: "m.reference", event_id: options.target ?? "$words" }),
        getOriginalContent: () => content,
    } as unknown as MatrixEvent;
    events.set(event.getId() ?? "", event);
    return event;
}

function roomHolding() {
    const room = Object.create(MatrixChatRoom.prototype) as MatrixChatRoom;
    const messages = new SearchableArrayStore<string, MatrixChatMessage>((item) => item.id);
    Object.assign(room, {
        matrixRoom,
        type: "direct",
        messages,
        hasPreviousMessage: writable(false),
        members: writable([]),
        detachedMessages: new Map(),
        noteBubbles: new Map(),
        noteTranscripts: new Map(),
        inMemoryEventsContent: new Map(),
        listWork: Promise.resolve(),
    });
    const message = new MatrixChatMessage(wordsEvent(), matrixRoom, false, true);
    messages.push(message);
    return { room, message };
}

const pictures = (message: MatrixChatMessage) => {
    const card = message.replyCards?.segments.find((segment) => segment.card)?.card;
    return card?.kind === "shortlist" ? card.items.map((item) => item.picture?.media) : undefined;
};

describe("a Brick's pictures event arriving in a chat", () => {
    it("gives the pictures to the words it points at, as ONE change of the list, and never marks them edited", () => {
        const { room, message } = roomHolding();
        const changed = vi.fn();
        message.onCardsChanged = changed;
        room["handleCardPictures"](picturesEvent());
        expect(pictures(message)).toEqual(["mxc://matrix.test/abc", undefined, undefined]);
        expect(changed).toHaveBeenCalledTimes(1);
        expect(get(message.isModified)).toBe(false);
        expect(get(room.messages)).toHaveLength(1);
    });

    it("leaves every message alone when the event points at one the list does not hold, or is not a reference", () => {
        const { room, message } = roomHolding();
        room["handleCardPictures"](picturesEvent({ target: "$unknown" }));
        const other = picturesEvent();
        (other as unknown as { getRelation: () => unknown }).getRelation = () => ({
            rel_type: "m.replace",
            event_id: "$words",
        });
        room["handleCardPictures"](other);
        expect(pictures(message)).toEqual([undefined, undefined, undefined]);
    });

    it("goes back to the tiles when the pictures event is removed", () => {
        const { room, message } = roomHolding();
        const removed = { value: false };
        room["handleCardPictures"](picturesEvent({ redacted: removed }));
        expect(pictures(message)).toEqual(["mxc://matrix.test/abc", undefined, undefined]);
        removed.value = true;
        room["handleDeletion"]({ getAssociatedId: () => "$pictures" } as unknown as MatrixEvent);
        expect(pictures(message)).toEqual([undefined, undefined, undefined]);
    });
});
