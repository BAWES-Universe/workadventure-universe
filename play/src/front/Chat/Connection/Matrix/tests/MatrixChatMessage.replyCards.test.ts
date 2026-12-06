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

const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card: lampShortlist }]);
if (!built.ok) throw new Error("fixture does not build");
const reply = built.reply;

function fakeEvent(sender: string, extra: { edited?: boolean; redacted?: boolean; body?: string } = {}): MatrixEvent {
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
    (window as unknown as { env?: unknown }).env = on === undefined ? undefined : { REPLY_CARDS_ENABLED: on };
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
});
