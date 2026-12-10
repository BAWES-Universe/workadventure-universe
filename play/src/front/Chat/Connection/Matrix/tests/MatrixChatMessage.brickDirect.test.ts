import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({ holdMatrixMedia: vi.fn() }));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const ME = "@me:matrix.test";
const BRICK = "@bot_b1:matrix.test";
const ALICE = "@alice:matrix.test";

function fakeEvent(sender: string): MatrixEvent {
    return {
        getId: () => "$event",
        getDate: () => new Date(0),
        getSender: () => sender,
        getOriginalContent: () => ({ msgtype: "m.text", body: "hi" }),
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

const room = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
    getLiveTimeline: () => ({ getState: () => ({ hasSufficientPowerLevelFor: () => false }) }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

describe("MatrixChatMessage brickDirect (reply cards F9)", () => {
    it("is true only for a Brick's message in a direct chat", () => {
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, true).brickDirect).toBe(true);
    });

    it("is false for a person in a direct chat, so what people write is drawn as before", () => {
        expect(new MatrixChatMessage(fakeEvent(ALICE), room, false, true).brickDirect).toBe(false);
        expect(new MatrixChatMessage(fakeEvent(ME), room, false, true).brickDirect).toBe(false);
    });

    it("is false for a Brick's message in a group chat or when the chat is not known to be direct", () => {
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, false, false).brickDirect).toBe(false);
        expect(new MatrixChatMessage(fakeEvent(BRICK), room).brickDirect).toBe(false);
    });

    it("is true for the quoted copy of a Brick's message in a direct chat", () => {
        expect(new MatrixChatMessage(fakeEvent(BRICK), room, true, true).brickDirect).toBe(true);
    });
});
