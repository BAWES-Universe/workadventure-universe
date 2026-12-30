import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const ME = "@me:matrix.test";
const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

function event(sender: string, content: Record<string, unknown>, redactedBy?: string, reason?: string): MatrixEvent {
    return {
        getId: () => "$words",
        getDate: () => new Date(161_000),
        localTimestamp: 101_000,
        getSender: () => sender,
        getOriginalContent: () => (redactedBy ? {} : content),
        getContent: () => (redactedBy ? {} : content),
        getUnsigned: () => (redactedBy ? { redacted_because: { sender: redactedBy, content: { reason } } } : {}),
        isDecryptionFailure: () => false,
        isRedacted: () => redactedBy !== undefined,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
    } as unknown as MatrixEvent;
}

/** A direct chat with the Brick: both have the power to redact, unless it is an older one the person did not start. */
function fakeRoom(mayRedact = true, redactEvent = vi.fn(() => Promise.resolve({}))): Room {
    return {
        roomId: "!dm:matrix.test",
        client: {
            redactEvent,
            getUserId: () => ME,
            getSafeUserId: () => ME,
            getUser: () => null,
        },
        getMember: (userId: string) => ({ userId, powerLevelNorm: 100 }),
        getLiveTimeline: () => ({
            getState: () => ({ hasSufficientPowerLevelFor: () => mayRedact }),
        }),
        getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
        getPendingEvents: () => [],
    } as unknown as Room;
}

describe("MatrixChatMessage: what the person said to the Brick on a linked device", () => {
    const words = { msgtype: "m.notice", body: "What time is it in Kuwait?", "universe.from_device": true };

    it("is drawn as the person's own, theirs to delete but not to edit, reply to or forward", () => {
        const message = new MatrixChatMessage(event(BOT, words), fakeRoom(), false, true);
        expect(message.fromDevice).toBe(true);
        expect(message.isMyMessage).toBe(false);
        expect(message.type).toBe("text");
        expect(get(message.content).body).toBe("What time is it in Kuwait?");
        expect(get(message.canDelete)).toBe(true);
        expect(get(message.canReply)).toBe(false);
        expect(message.forwardable).toBe(false);
    });

    it("offers no delete where the person has no power to redact in the chat", () => {
        const message = new MatrixChatMessage(event(BOT, words), fakeRoom(false), false, true);
        expect(message.fromDevice).toBe(true);
        expect(get(message.canDelete)).toBe(false);
    });

    it("counts only a bot's notice in a direct chat", () => {
        const forged = new MatrixChatMessage(event("@sara:matrix.test", words), fakeRoom(), false, true);
        expect(forged.fromDevice).toBe(false);
        expect(get(forged.canDelete)).toBe(false);
        const grouped = new MatrixChatMessage(event(BOT, words), fakeRoom(), false, false);
        expect(grouped.fromDevice).toBe(false);
        const reply = new MatrixChatMessage(event(BOT, { msgtype: "m.text", body: "Hi" }), fakeRoom(), false, true);
        expect(reply.fromDevice).toBe(false);
        expect(get(reply.canDelete)).toBe(false);
    });

    it("stays on the person's side once they deleted it, when its content and mark are gone", () => {
        const gone = new MatrixChatMessage(event(BOT, words, ME, "universe.from_device"), fakeRoom(), false, true);
        expect(gone.fromDevice).toBe(true);
        const bots = new MatrixChatMessage(event(BOT, words, BOT, "universe.from_device"), fakeRoom(), false, true);
        expect(bots.fromDevice).toBe(false);
    });

    it("does not take a reply of the Brick's that they deleted elsewhere for words of theirs", () => {
        const reply = new MatrixChatMessage(event(BOT, { msgtype: "m.text", body: "Hi" }, ME), fakeRoom(), false, true);
        expect(reply.fromDevice).toBe(false);
    });

    it("says so when it deletes one, and gives no reason for any other message", async () => {
        const redactEvent = vi.fn(() => Promise.resolve({}));
        new MatrixChatMessage(event(BOT, words), fakeRoom(true, redactEvent), false, true).remove();
        new MatrixChatMessage(
            Object.assign(event(ME, { msgtype: "m.text", body: "Hi" }), { getId: () => "$typed" }),
            fakeRoom(true, redactEvent),
            false,
            true
        ).remove();
        await vi.waitFor(() => expect(redactEvent).toHaveBeenCalledTimes(2));
        expect(redactEvent.mock.calls).toEqual([
            ["!dm:matrix.test", "$words", undefined, { reason: "universe.from_device" }],
            ["!dm:matrix.test", "$typed"],
        ]);
    });
});
