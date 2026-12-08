import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(() => ({ url: Promise.resolve("blob:https://play.test/image"), release: vi.fn() })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import { getCopyableText, getMediaCaption } from "../../../Components/Room/MessageActions/messageActions";

function fakeEvent(
    content: Record<string, unknown>,
    options: { decryptionFailure?: boolean; redacted?: boolean } = {}
): MatrixEvent {
    return {
        getId: () => "$event",
        getDate: () => new Date(0),
        getSender: () => "@alice:matrix.test",
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => options.decryptionFailure === true,
        isRedacted: () => options.redacted === true,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        on: () => {},
        off: () => {},
    } as unknown as MatrixEvent;
}

const fakeRoom = {
    client: { getUserId: () => "@me:matrix.test", getSafeUserId: () => "@me:matrix.test", getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
    findEventById: () => undefined,
} as unknown as Room;

const make = (content: Record<string, unknown>, options = {}) =>
    new MatrixChatMessage(fakeEvent(content, options), fakeRoom);

const FIELD = { v: 1, note: "Draft a booking email", words: "Cheapest: Pegasus, 96 KD" };

describe("a forwarded Matrix message", () => {
    it("is drawn from its field: the body holds no words, so the note and the words show once", () => {
        const message = make({
            msgtype: "m.text",
            body: "Forwarded:\n> Cheapest: Pegasus, 96 KD\n\nDraft a booking email",
            "universe.forwarded": FIELD,
        });
        const shown = get(message.content);
        expect(shown.body).toBe("");
        expect(shown.forwarded).toEqual({ note: "Draft a booking email", words: "Cheapest: Pegasus, 96 KD" });
        expect(getCopyableText(message.type, shown)).toBe("Draft a booking email\n\nCheapest: Pegasus, 96 KD");
    });

    it("shows a forwarded picture with no caption under it: its note is drawn by the forward, not as a caption too", () => {
        const message = make({
            msgtype: "m.image",
            body: "For Sara",
            filename: "a.png",
            url: "mxc://matrix.test/a",
            "universe.forwarded": { v: 1, note: "For Sara", words: "Sunset" },
        });
        const shown = get(message.content);
        expect(message.type).toBe("image");
        expect(getMediaCaption(shown)).toBeUndefined();
        expect(shown.forwarded).toEqual({ note: "For Sara", words: "Sunset" });
    });

    it("is an ordinary message when the field is not the shape this game writes", () => {
        const message = make({ msgtype: "m.text", body: "hello", "universe.forwarded": "yes" });
        expect(get(message.content).body).toBe("hello");
        expect(get(message.content).forwarded).toBeUndefined();
    });

    it("can be forwarded again, but a notice, a steps line or a message that could not be read cannot", () => {
        expect(make({ msgtype: "m.text", body: "hello" }).forwardable).toBe(true);
        expect(make({ msgtype: "m.text", body: "hello", "universe.forwarded": FIELD }).forwardable).toBe(true);
        expect(make({ msgtype: "m.notice", body: "Looking things up…" }).forwardable).toBe(false);
        expect(make({ msgtype: "m.text", body: "x" }, { decryptionFailure: true }).forwardable).toBe(false);
        expect(make({ msgtype: "m.text", body: "x" }, { redacted: true }).forwardable).toBe(false);
    });
});
