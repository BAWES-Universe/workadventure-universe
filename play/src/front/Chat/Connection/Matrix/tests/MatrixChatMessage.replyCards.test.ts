import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { buildReplyBlocks } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist } from "@workadventure/shared-utils/src/ReplyCards/fixtures";

vi.mock("../MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const ALICE = "@alice:matrix.test";

// The Brick's first send: the fixture without its pictures (they come later, in one quiet update)
const bare = JSON.parse(JSON.stringify(lampShortlist)) as typeof lampShortlist;
if (bare.kind === "shortlist") for (const item of bare.items) delete item.picture;
const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: bare }]);
if (!built.ok) throw new Error("fixture does not build");
const reply = built.reply;

/** The Brick's picture update: the same reply with a picture added to its first item. */
function withPicture(media = "mxc://matrix.test/abc123") {
    const blocks = JSON.parse(JSON.stringify(reply.blocks)) as typeof reply.blocks;
    const card = blocks.segments.find((segment) => segment.card)?.card;
    if (card?.kind !== "shortlist") throw new Error("shortlist expected");
    for (const item of card.items) delete item.picture;
    card.items[0].picture = { source: "page", media };
    return { msgtype: "m.text", body: reply.body, "universe.blocks": blocks };
}

function fakeEvent(
    sender: string,
    extra: {
        edited?: boolean;
        redacted?: boolean;
        body?: string;
        edit?: { sender: string; content: Record<string, unknown> };
        /** The edit the server bundled into the original event (unsigned m.relations) */
        bundle?: Record<string, unknown>;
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
        getUnsigned: () =>
            extra.bundle
                ? {
                      "m.relations": {
                          "m.replace": { content: { "m.new_content": extra.bundle }, origin_server_ts: 2 },
                      },
                  }
                : {},
        isDecryptionFailure: () => false,
        isRedacted: () => extra.redacted === true,
        replacingEventId: () => (extra.edited || extra.edit ? "$edit" : undefined),
        replacingEvent: () =>
            extra.edit
                ? {
                      getSender: () => extra.edit?.sender,
                      getOriginalContent: () => ({ "m.new_content": extra.edit?.content }),
                      getTs: () => 1,
                  }
                : undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

const room = {
    client: {
        getUserId: () => "@me:matrix.test",
        getSafeUserId: () => "@me:matrix.test",
        getUser: () => null,
        getDomain: () => "matrix.test",
    },
    getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
    getLiveTimeline: () => ({ getState: () => ({ hasSufficientPowerLevelFor: () => false }) }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

const setSwitch = (on: boolean | undefined) => {
    (window as unknown as { env?: unknown }).env =
        on === undefined ? undefined : { REPLY_CARDS_ENABLED: on, MATRIX_DOMAIN: "matrix.test" };
};
afterEach(() => setSwitch(undefined));

describe("MatrixChatMessage replyCards", () => {
    it("reads a Brick's cards in a direct chat when the game's switch is on", () => {
        setSwitch(true);
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        expect(message.replyCards?.hasCards).toBe(true);
        expect(message.replyCards?.segments.map((segment) => segment.text).join("")).toBe(reply.body);
    });

    it("reads nothing while the game's switch is off or missing, so the reply is the words it always was", () => {
        setSwitch(false);
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, true).replyCards).toBeUndefined();
        setSwitch(undefined);
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, true).replyCards).toBeUndefined();
    });

    it("draws nothing from a person who sends the field (a spoofed sender), outside a direct chat, or after an edit or removal", () => {
        setSwitch(true);
        expect(new MatrixChatMessage(fakeEvent(ALICE), room, false, true).replyCards).toBeUndefined();
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, false).replyCards).toBeUndefined();
        expect(new MatrixChatMessage(fakeEvent(BRICK, { edited: true }), room, false, true).replyCards).toBeUndefined();
        expect(
            new MatrixChatMessage(fakeEvent(BRICK, { redacted: true }), room, false, true).replyCards
        ).toBeUndefined();
    });

    it("draws nothing when the body is not the one the cards were written for", () => {
        setSwitch(true);
        expect(
            new MatrixChatMessage(fakeEvent(BRICK, { body: `${reply.body} (changed)` }), room, false, true).replyCards
        ).toBeUndefined();
    });

    it("keeps the cards and shows no edited mark after the Brick's quiet picture update (only pictures added)", () => {
        setSwitch(true);
        const message = new MatrixChatMessage(
            fakeEvent(BRICK, { edit: { sender: BRICK, content: withPicture() } }),
            room,
            false,
            true
        );
        expect(message.replyCards?.hasCards).toBe(true);
        const card = message.replyCards?.segments.find((segment) => segment.card)?.card;
        expect(card?.kind === "shortlist" && card.items[0].picture?.media).toBe("mxc://matrix.test/abc123");
        let modified = true;
        message.isModified.subscribe((value) => (modified = value))();
        expect(modified).toBe(false);
    });

    it("treats any other edit as a real edit: no cards, marked edited", () => {
        setSwitch(true);
        const changed = withPicture();
        changed.body = `${reply.body} (changed)`;
        for (const edit of [
            { sender: BRICK, content: changed },
            // The same picture edit made by anyone else is not the Brick's update
            { sender: ALICE, content: withPicture() },
            // Not a picture edit: a link changed
            {
                sender: BRICK,
                content: {
                    ...withPicture(),
                    body: reply.body.replace("lumo-store.example", "evil.example"),
                },
            },
        ]) {
            const message = new MatrixChatMessage(fakeEvent(BRICK, { edit }), room, false, true);
            expect(message.replyCards).toBeUndefined();
            let modified = false;
            message.isModified.subscribe((value) => (modified = value))();
            expect(modified).toBe(true);
        }
    });

    it("takes the Brick's picture update as it arrives, and refuses anything else from anyone else", () => {
        setSwitch(true);
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        let changed = 0;
        message.onCardsChanged = () => changed++;
        expect(message.takeQuietPictureUpdate(ALICE, withPicture())).toBe(false);
        expect(message.takeQuietPictureUpdate(BRICK, { ...withPicture(), body: "other words" })).toBe(false);
        expect(changed).toBe(0);
        expect(message.takeQuietPictureUpdate(BRICK, withPicture())).toBe(true);
        expect(changed).toBe(1);
        const card = message.replyCards?.segments.find((segment) => segment.card)?.card;
        expect(card?.kind === "shortlist" && card.items[0].picture?.media).toBe("mxc://matrix.test/abc123");
    });

    it("checks the bundled edit too: one that says something else than the Brick's own edit event is another edit, and the words win", () => {
        setSwitch(true);
        const edit = { sender: BRICK, content: withPicture() };
        const same = new MatrixChatMessage(fakeEvent(BRICK, { edit, bundle: withPicture() }), room, false, true);
        expect(same.replyCards?.hasCards).toBe(true);
        // The bundle says other words (an edit by someone the sender check never saw)
        const other = new MatrixChatMessage(
            fakeEvent(BRICK, { edit, bundle: { ...withPicture(), body: "other words" } }),
            room,
            false,
            true
        );
        expect(other.replyCards).toBeUndefined();
        let modified = false;
        other.isModified.subscribe((value) => (modified = value))();
        expect(modified).toBe(true);
    });

    it("a picture-only edit after a real edit never clears the edited mark", () => {
        setSwitch(true);
        const message = new MatrixChatMessage(fakeEvent(BRICK), room, false, true);
        message.modifyContent("changed words");
        expect(message.takeQuietPictureUpdate(BRICK, withPicture())).toBe(false);
        let modified = false;
        message.isModified.subscribe((value) => (modified = value))();
        expect(modified).toBe(true);
    });
});
