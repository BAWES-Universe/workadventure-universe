import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MatrixEventEvent } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";

const ME = "@me:matrix.test";
const BRICK = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";

/** An encrypted Brick message whose keys arrive after the message is made: its content is the cipher until then. */
function encryptedFromBrick() {
    let content: Record<string, unknown> = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." };
    const listeners: (() => void)[] = [];
    const event = {
        getId: () => "$late",
        getDate: () => new Date(0),
        localTimestamp: 5,
        getSender: () => BRICK,
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: (name: string, listener: () => void) => {
            if (name === MatrixEventEvent.Decrypted) listeners.push(listener);
        },
        off: () => {},
    } as unknown as MatrixEvent;
    return {
        event,
        decrypt: (clear: Record<string, unknown>) => {
            content = clear;
            listeners.forEach((listener) => listener());
        },
    };
}

const room = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

describe("a Brick's message decrypted after it was made", () => {
    it("recognizes a task event on late decryption", () => {
        const { event, decrypt } = encryptedFromBrick();
        const message = new MatrixChatMessage(event, room, false, true);
        expect(message.isTaskUpdate).toBe(false);
        decrypt({ msgtype: "m.text", body: "Done.", "universe.task": "en" });
        expect(message.isTaskUpdate).toBe(true);
    });

    it("reads what it carries (ideas, answered nearby, a guest's chat) from the decrypted content", () => {
        const { event, decrypt } = encryptedFromBrick();
        const message = new MatrixChatMessage(event, room, false, true);
        expect(message.brickIdeas).toBe(false);
        expect(message.guestChat).toEqual([]);

        decrypt({
            msgtype: "m.text",
            body: "A few things I could take off your plate.",
            "universe.brick_ideas": true,
            "universe.guest_chat": [{ from: "guest", text: "Hello" }],
        });

        expect(message.brickIdeas).toBe(true);
        expect(message.guestChat).toEqual([expect.objectContaining({ from: "guest", text: "Hello" })]);
    });

    it("attaches check item labels to the original direct message even on late decryption", () => {
        const { event, decrypt } = encryptedFromBrick();
        const message = new MatrixChatMessage(event, room, false, true);
        const changed = vi.fn();
        message.onCardsChanged = changed;
        expect(message.check).toBeUndefined();
        decrypt({
            msgtype: "m.text",
            body: "A new item.",
            "net.bawes.universe.alone": true,
            "universe.check": {
                v: 1,
                itemId: "0b7c1d2e-1111-4222-8333-944455556667",
                runId: "0b7c1d2e-1111-4222-8333-944455556668",
                items: [{ name: "Postline key alert" }],
            },
        });
        expect(message.check?.names).toEqual(["Postline key alert"]);
        expect(changed).toHaveBeenCalledOnce();
        expect(new MatrixChatMessage(event, room, false, true).check).toEqual(message.check);
        expect(new MatrixChatMessage(event, room, false, false).check).toBeUndefined();
    });

    it("keeps a room card in its direct chat, including on late decryption", () => {
        const { event, decrypt } = encryptedFromBrick();
        const direct = new MatrixChatMessage(event, room, false, true);
        const group = new MatrixChatMessage(event, room, false, false);
        const roomLink = { url: window.location.origin + "/@/a/b/c", room: "Lounge", world: "HQ", universe: "Universe" };
        decrypt({ msgtype: "m.text", body: "Here it is.", "universe.room_link": roomLink });
        expect(direct.roomLink).toEqual(roomLink);
        expect(group.roomLink).toBeUndefined();
        expect(new MatrixChatMessage(event, room, false, false).roomLink).toBeUndefined();
    });

    it("reads that it is the one private copy of an answer given nearby", () => {
        const { event, decrypt } = encryptedFromBrick();
        const message = new MatrixChatMessage(event, room, false, true);
        expect(message.answeredNearby).toBe(false);

        decrypt({ msgtype: "m.notice", body: "Here it is", "universe.answered_nearby": true });

        expect(message.answeredNearby).toBe(true);
    });

    it("keeps an owner summary on the original direct event and signals a late decryption exactly once", () => {
        const { event, decrypt } = encryptedFromBrick();
        const direct = new MatrixChatMessage(event, room, false, true);
        const group = new MatrixChatMessage(event, room, false, false);
        const changed = vi.fn();
        direct.onCardsChanged = changed;
        const content = { msgtype: "m.text", body: "Here you are.", "universe.brick_usage": { at: 123 } };
        decrypt(content);
        decrypt(content);
        expect(changed).toHaveBeenCalledOnce();
        expect(group.brickSummary).toBeUndefined();
        expect(direct.brickSummary?.usage).toBe(123);
        expect(new MatrixChatMessage(event, room, false, true).brickSummary?.usage).toBe(123);
    });
});
