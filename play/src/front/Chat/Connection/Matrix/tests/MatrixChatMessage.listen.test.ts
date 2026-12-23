import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: (member: { userId: string } | null) => (member ? { chatId: member.userId } : undefined),
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const ME = "@me:matrix.test";
const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

function event(sender: string, content: Record<string, unknown>): MatrixEvent {
    return {
        getId: () => "$reply",
        getDate: () => new Date(161_000),
        localTimestamp: 101_000,
        getSender: () => sender,
        getOriginalContent: () => content,
        getContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

function fakeRoom(): Room {
    return {
        roomId: "!dm:matrix.test",
        client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
        getMember: (userId: string) => ({ userId, powerLevelNorm: 0 }),
        getLiveTimeline: () => ({ getState: () => ({ hasSufficientPowerLevelFor: () => false }) }),
        getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    } as unknown as Room;
}

describe("MatrixChatMessage: a Brick's reply that can be listened to", () => {
    const page = window as unknown as { env?: { MATRIX_DOMAIN?: string } };
    let before: typeof page.env;
    beforeAll(() => {
        before = page.env;
        page.env = { MATRIX_DOMAIN: "matrix.test" };
    });
    afterAll(() => {
        page.env = before;
    });

    const reply = { msgtype: "m.text", body: "Sure.", "universe.listen": { v: 1 } };

    it("carries the message's address in the person's direct chat only", () => {
        const direct = new MatrixChatMessage(event(BOT, reply), fakeRoom(), false, true);
        expect(direct.listenable).toEqual({
            botId: "0b7c1d2e-1111-4222-8333-944455556666",
            chatId: ME,
            roomId: "!dm:matrix.test",
            eventId: "$reply",
        });
        expect(new MatrixChatMessage(event(BOT, reply), fakeRoom(), false, false).listenable).toBeUndefined();
    });

    it("is not offered on an ordinary reply, or on a person's message with the same field", () => {
        const plain = { msgtype: "m.text", body: "Sure." };
        expect(new MatrixChatMessage(event(BOT, plain), fakeRoom(), false, true).listenable).toBeUndefined();
        const forged = new MatrixChatMessage(event("@sara:matrix.test", reply), fakeRoom(), false, true);
        expect(forged.listenable).toBeUndefined();
    });
});
