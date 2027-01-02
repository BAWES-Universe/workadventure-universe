import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { CARD_PICTURES_EVENT, buildCardPictures, buildReplyBlocks } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";

vi.mock("../MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const ALICE = "@alice:matrix.test";

// The Brick's first send: the fixture without its pictures (they come later, in one event of their own)
const bare = JSON.parse(JSON.stringify(lampShortlist)) as typeof lampShortlist;
if (bare.kind === "shortlist") for (const item of bare.items) delete item.picture;
const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: bare }]);
if (!built.ok) throw new Error("fixture does not build");
const reply = built.reply;

/** The Brick's pictures event: one picture for its first item. */
function pictureEvent(
    options: {
        sender?: string;
        media?: string;
        target?: string;
        relType?: string;
        redacted?: boolean;
        id?: string;
        ts?: number;
        type?: string;
    } = {}
): MatrixEvent {
    const content = buildCardPictures("$event", [
        { segment: 1, item: 0, picture: { source: "page", media: options.media ?? "mxc://matrix.test/abc123" } },
    ]);
    return {
        getId: () => options.id ?? "$pictures",
        getType: () => options.type ?? CARD_PICTURES_EVENT,
        getSender: () => options.sender ?? BRICK,
        getTs: () => options.ts ?? 5,
        isRedacted: () => options.redacted === true,
        getRelation: () => ({ rel_type: options.relType ?? "m.reference", event_id: options.target ?? "$event" }),
        getOriginalContent: () => content,
    } as unknown as MatrixEvent;
}

function fakeEvent(
    sender: string,
    extra: {
        edited?: boolean;
        redacted?: boolean;
        body?: string;
    } = {}
): MatrixEvent {
    return {
        getId: () => "$event",
        getDate: () => new Date(0),
        getSender: () => sender,
        getOriginalContent: () => ({
            msgtype: "m.text",
            body: extra.body ?? reply.body,
            "universe.blocks": reply.blocks,
        }),
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => extra.redacted === true,
        replacingEventId: () => (extra.edited ? "$edit" : undefined),
        replacingEvent: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

let timelinePictures: MatrixEvent[] = [];
/** A chat object for each test: what a message keeps about its chat (the pictures event it drew) must not carry over between tests. */
const makeRoom = () =>
    ({
        client: {
            getUserId: () => "@me:matrix.test",
            getSafeUserId: () => "@me:matrix.test",
            getUser: () => null,
            getDomain: () => "matrix.test",
        },
        getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
        getLiveTimeline: () => ({ getState: () => ({ hasSufficientPowerLevelFor: () => false }) }),
        getUnfilteredTimelineSet: () => ({
            relations: {
                getChildEventsForEvent: (_id: string, relType: string, type: string) =>
                    relType === "m.reference" && type === CARD_PICTURES_EVENT && timelinePictures.length > 0
                        ? { getRelations: () => timelinePictures }
                        : undefined,
            },
        }),
    } as unknown as Room);
let room: Room = makeRoom();
beforeEach(() => {
    room = makeRoom();
});

const setEnv = () => {
    (window as unknown as { env?: unknown }).env = { MATRIX_DOMAIN: "matrix.test" };
};
afterEach(() => {
    timelinePictures = [];
    (window as unknown as { env?: unknown }).env = undefined;
});

describe("MatrixChatMessage replyCards", () => {
    it("reads a Brick's cards in a direct chat", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(message.replyCards?.hasCards).toBe(true);
        expect(message.replyCards?.segments.map((segment) => segment.text).join("")).toBe(reply.body);
    });

    it("draws nothing from a person who sends the field (a spoofed sender), outside a direct chat, or after an edit or removal", () => {
        setEnv();
        expect(new MatrixChatMessage(fakeEvent(ALICE), room, false, true).replyCards).toBeUndefined();
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, false).replyCards).toBeUndefined();
        expect(new MatrixChatMessage(fakeEvent(BRICK, { edited: true }), room, false, true).replyCards).toBeUndefined();
        expect(
            new MatrixChatMessage(fakeEvent(BRICK, { redacted: true }), room, false, true).replyCards
        ).toBeUndefined();
    });

    it("lets a preview come only from the words around the cards, drawn or not", () => {
        setEnv();
        for (const [sender, direct] of [
            [BRICK, true],
            [BRICK, false],
            [ALICE, true],
        ] as const) {
            const message = new MatrixChatMessage(fakeEvent(sender), room, false, direct);
            expect(message.wordsOutsideCards).toBe("Three warm lamps.\n\n");
        }
        const changed = new MatrixChatMessage(fakeEvent(BRICK, { body: "https://a.example" }), room, false, true);
        expect(changed.wordsOutsideCards).toBe("");
    });

    it("draws nothing when the body is not the one the cards were written for", () => {
        setEnv();
        expect(
            new MatrixChatMessage(fakeEvent(BRICK, { body: `${reply.body} (changed)` }), room, false, true).replyCards
        ).toBeUndefined();
    });

    const firstPicture = (message: MatrixChatMessage) => {
        const card = message.replyCards?.segments.find((segment) => segment.card)?.card;
        return card?.kind === "shortlist" ? card.items.map((item) => item.picture?.media) : undefined;
    };
    const isMarkedEdited = (message: MatrixChatMessage) => {
        let modified = false;
        message.isModified.subscribe((value) => (modified = value))();
        return modified;
    };

    it("draws the pictures of a Brick's pictures event found in the chat's history, and shows no edited mark (the words were never touched)", () => {
        setEnv();
        timelinePictures = [pictureEvent()];
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(message.replyCards?.hasCards).toBe(true);
        expect(firstPicture(message)).toEqual(["mxc://matrix.test/abc123", undefined, undefined]);
        expect(isMarkedEdited(message)).toBe(false);
    });

    it("takes the Brick's pictures event as it arrives and tells the room once", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(firstPicture(message)).toEqual([undefined, undefined, undefined]);
        let changed = 0;
        message.onCardsChanged = () => changed++;
        expect(message.takePicturesEvent(pictureEvent())).toBe(true);
        expect(changed).toBe(1);
        expect(firstPicture(message)).toEqual(["mxc://matrix.test/abc123", undefined, undefined]);
        // the same event again changes nothing
        expect(message.takePicturesEvent(pictureEvent())).toBe(false);
        expect(changed).toBe(1);
        expect(isMarkedEdited(message)).toBe(false);
    });

    it("ignores a pictures event from anyone else, one that points at another message, one that is not a reference, or another type of event", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        let changed = 0;
        message.onCardsChanged = () => changed++;
        expect(message.takePicturesEvent(pictureEvent({ sender: ALICE }))).toBe(false);
        expect(message.takePicturesEvent(pictureEvent({ target: "$other" }))).toBe(false);
        expect(message.takePicturesEvent(pictureEvent({ relType: "m.replace" }))).toBe(false);
        expect(message.takePicturesEvent(pictureEvent({ type: "m.room.message" }))).toBe(false);
        expect(message.takePicturesEvent(pictureEvent({ redacted: true }))).toBe(false);
        expect(changed).toBe(0);
        expect(firstPicture(message)).toEqual([undefined, undefined, undefined]);
        // also when it sits in the timeline's own relations
        timelinePictures = [pictureEvent({ sender: ALICE }), pictureEvent({ target: "$other", id: "$p2" })];
        expect(firstPicture(new MatrixChatMessage(fakeEvent(BRICK), room, false, true))).toEqual([
            undefined,
            undefined,
            undefined,
        ]);
    });

    it("the first event that passes counts: a later one cannot replace its pictures", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(message.takePicturesEvent(pictureEvent({ id: "$p1", ts: 5 }))).toBe(true);
        message.takePicturesEvent(pictureEvent({ id: "$p2", ts: 9, media: "mxc://matrix.test/other" }));
        expect(firstPicture(message)).toEqual(["mxc://matrix.test/abc123", undefined, undefined]);
    });

    it("goes back to the tiles when its pictures event is removed", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        let removed = false;
        const event = pictureEvent();
        (event as unknown as { isRedacted: () => boolean }).isRedacted = () => removed;
        message.takePicturesEvent(event);
        expect(firstPicture(message)).toEqual(["mxc://matrix.test/abc123", undefined, undefined]);
        removed = true;
        expect(message.refreshPictures()).toBe(true);
        expect(firstPicture(message)).toEqual([undefined, undefined, undefined]);
    });

    it("does not promote a second pictures event when the first one that was drawn is removed", () => {
        setEnv();
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        let removed = false;
        const first = pictureEvent({ id: "$p1", ts: 5 });
        (first as unknown as { isRedacted: () => boolean }).isRedacted = () => removed;
        expect(message.takePicturesEvent(first)).toBe(true);
        // a second one that would pass is told while the first still counts: nothing changes
        expect(message.takePicturesEvent(pictureEvent({ id: "$p2", ts: 9, media: "mxc://matrix.test/other" }))).toBe(
            false
        );
        removed = true;
        expect(message.refreshPictures()).toBe(true);
        expect(firstPicture(message)).toEqual([undefined, undefined, undefined]);
        // and it stays on the tiles when the room tells it again
        expect(message.refreshPictures()).toBe(false);
        expect(firstPicture(message)).toEqual([undefined, undefined, undefined]);
    });

    it("keeps the first drawn pictures event across a timeline reset: a message built again does not pick another event that is still there after the first was removed", () => {
        setEnv();
        const first = pictureEvent({ id: "$p1", ts: 5 });
        const second = pictureEvent({ id: "$p2", ts: 9, media: "mxc://matrix.test/other" });
        timelinePictures = [first, second];
        const before = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(firstPicture(before)).toEqual(["mxc://matrix.test/abc123", undefined, undefined]);
        // the first is removed (the timeline no longer lists it), the second is still listed; the message is built again, as a reset does
        timelinePictures = [second];
        const after = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(firstPicture(after)).toEqual([undefined, undefined, undefined]);
        // a reply nobody drew pictures for yet takes the first event that passes, as before
        const other = { ...room } as unknown as Room;
        expect(firstPicture(new MatrixChatMessage(fakeEvent(BRICK), other, false, true))).toEqual([
            "mxc://matrix.test/other",
            undefined,
            undefined,
        ]);
    });

    it("draws nothing, pictures or not, once the words are edited (a real edit: the words win)", () => {
        setEnv();
        timelinePictures = [pictureEvent()];
        const edited = new MatrixChatMessage(fakeEvent(BRICK, { edited: true }), room, false, true);
        expect(edited.replyCards).toBeUndefined();
        expect(isMarkedEdited(edited)).toBe(true);
        const live = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        live.modifyContent("changed words");
        expect(isMarkedEdited(live)).toBe(true);
    });

    it("tells the room when a late decryption shows a reply was written live, so its preview goes", () => {
        setEnv();
        let content: Record<string, unknown> = { msgtype: "m.bad.encrypted", body: "" };
        let decrypted = () => {};
        const event = Object.assign(fakeEvent(BRICK), {
            getOriginalContent: () => content,
            on: (_name: string, handler: () => void) => (decrypted = handler),
        }) as unknown as MatrixEvent;
        const message = new MatrixChatMessage(event, room, false, true);
        let told = 0;
        message.onCardsChanged = () => told++;
        content = { msgtype: "m.text", body: "Done.", "universe.live_reply": "r1" };
        decrypted();
        expect(message.liveReplyId).toBe("r1");
        expect(told).toBe(1);
    });

    it("reads a live reply in a chat of two that is not typed as direct, and in no group", () => {
        setEnv();
        const event = Object.assign(fakeEvent(BRICK), {
            getOriginalContent: () => ({ msgtype: "m.text", body: "Done.", "universe.live_reply": "r1" }),
        }) as unknown as MatrixEvent;
        const of = (members: number) =>
            Object.assign(Object.create(room) as typeof room, {
                getJoinedMemberCount: () => members,
                getInvitedMemberCount: () => 0,
            });
        expect(new MatrixChatMessage(event, of(2), false, false).liveReplyId).toBe("r1");
        expect(new MatrixChatMessage(event, of(3), false, false).liveReplyId).toBeUndefined();
    });

    it("gives pictures to no message that is not a Brick's own direct reply", () => {
        setEnv();
        timelinePictures = [pictureEvent({ sender: ALICE })];
        expect(new MatrixChatMessage(fakeEvent(ALICE), room, false, true).replyCards).toBeUndefined();
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, false).replyCards).toBeUndefined();
        const person = new MatrixChatMessage(fakeEvent(ALICE), room, false, true);
        expect(person.takePicturesEvent(pictureEvent({ sender: ALICE }))).toBe(false);
        expect(person.replyCards).toBeUndefined();
    });
});
