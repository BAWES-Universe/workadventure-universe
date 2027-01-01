import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MatrixEventEvent } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn(),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
const pillHref = (id: string) => `https://matrix.to/#/${encodeURIComponent(id)}`;

const ME = "@me:matrix.test";
const FIRST = "@khalid1:matrix.test";
const SECOND = "@khalid2:matrix.test";
const OMAR = "@omar:matrix.test";

const names: Record<string, string> = { [ME]: "Me", [FIRST]: "Khalid", [SECOND]: "Khalid", [OMAR]: "Omar" };

const room = {
    client: { getUserId: () => ME, getSafeUserId: () => ME, getUser: () => null },
    getMember: (id: string) => (names[id] ? { name: names[id] } : null),
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

function eventWith(initial: Record<string, unknown>) {
    let content = initial;
    const listeners: (() => void)[] = [];
    const event = {
        getId: () => "$m",
        getDate: () => new Date(0),
        localTimestamp: 5,
        getSender: () => OMAR,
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

describe("a group chat message that mentions people", () => {
    it("tells two people with one name apart by their pills, and leaves the words as written", () => {
        const html = `<a href="${pillHref(FIRST)}">@Khalid</a> and <a href="${pillHref(SECOND)}">@Khalid</a>`;
        const { event } = eventWith({
            msgtype: "m.text",
            body: "@Khalid and @Khalid",
            format: "org.matrix.custom.html",
            formatted_body: html,
            // The list is in no particular order: the pills say which "@Khalid" is which
            "m.mentions": { user_ids: [SECOND, FIRST] },
        });
        const message = new MatrixChatMessage(event, room, false, false);
        const content = get(message.content);
        expect(content.body).toBe("@Khalid and @Khalid");
        expect(content.mentions?.map((mention) => mention.id)).toEqual([FIRST, SECOND]);
    });

    it("keeps line breaks and code in the words, so Markdown and notifications still work", () => {
        const body = "@Khalid look:\n```js\nlet a = 1;\n```";
        const { event } = eventWith({
            msgtype: "m.text",
            body,
            format: "org.matrix.custom.html",
            formatted_body: `<a href="${pillHref(FIRST)}">@Khalid</a> look:<br>...`,
            "m.mentions": { user_ids: [FIRST] },
        });
        expect(get(new MatrixChatMessage(event, room, false, false).content).body).toBe(body);
    });

    it("keeps the plain words when the message has no pill, or no mentions", () => {
        const withoutPill = eventWith({
            msgtype: "m.text",
            body: "hi @Khalid",
            format: "org.matrix.custom.html",
            formatted_body: "hi @Khalid",
            "m.mentions": { user_ids: [FIRST] },
        });
        expect(get(new MatrixChatMessage(withoutPill.event, room, false, false).content).body).toBe("hi @Khalid");
        const none = eventWith({
            msgtype: "m.text",
            body: "hi",
            format: "org.matrix.custom.html",
            formatted_body: `<a href="${pillHref(FIRST)}">@Khalid</a>`,
        });
        expect(get(new MatrixChatMessage(none.event, room, false, false).content).body).toBe("hi");
    });
});

describe("a forwarded message that also carries a list of mentions", () => {
    it("is drawn from its forward field with no chip: the body holds no words for a chip to stand in", () => {
        const field = { v: 1, note: "look @Khalid", words: "Cheapest: Pegasus, 96 KD" };
        const { event } = eventWith({
            msgtype: "m.text",
            body: `Forwarded:\n> ${field.words}\n\n${field.note}`,
            "universe.forwarded": field,
            "m.mentions": { user_ids: [FIRST] },
        });
        const content = get(new MatrixChatMessage(event, room, false, false).content);
        expect(content.forwarded).toEqual({ note: field.note, words: field.words });
        expect(content.body).toBe("");
        expect(content.mentions).toBeUndefined();
    });
});

describe("a mention that arrives encrypted", () => {
    it("lights the row in the content store once the keys come", () => {
        const { event, decrypt } = eventWith({ algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." });
        const message = new MatrixChatMessage(event, room, false, false);
        expect(get(message.content).mentionsMe === true).toBe(false);

        decrypt({ msgtype: "m.text", body: "@Me look", "m.mentions": { user_ids: [ME] } });

        expect(get(message.content).mentionsMe === true).toBe(true);
    });

    it("stays unlit when it mentions someone else", () => {
        const { event, decrypt } = eventWith({ algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." });
        const message = new MatrixChatMessage(event, room, false, false);
        decrypt({ msgtype: "m.text", body: "@Khalid look", "m.mentions": { user_ids: [FIRST] } });
        expect(get(message.content).mentionsMe === true).toBe(false);
    });
});

describe("a mention belongs to the original group message", () => {
    const original = { msgtype: "m.text", body: "hi @Me", "m.mentions": { user_ids: [ME] } };

    it("does not highlight direct or quoted messages", () => {
        for (const [quoted, direct] of [[false, true], [true, false]]) {
            const { event } = eventWith(original);
            const row = get(new MatrixChatMessage(event, room, quoted, direct).content);
            expect(row.mentions).toBeUndefined();
            expect(row.mentionsMe).toBeUndefined();
        }
    });

    it("drops the old metadata on edit, even if the same words remain", () => {
        const { event } = eventWith(original);
        const message = new MatrixChatMessage(event, room, false, false);
        expect(get(message.content).mentionsMe).toBe(true);
        message.modifyContent(original.body);
        expect(get(message.content).mentionsMe).toBeUndefined();
        expect(get(message.content).mentions).toBeUndefined();
    });

    it("does not draw a chip for a group text event with no body", () => {
        const { event } = eventWith({ ...original, body: undefined });
        expect(get(new MatrixChatMessage(event, room, false, false).content).mentions).toBeUndefined();
    });

    it("keeps listed mentions even when the reader comes after many other people", () => {
        const users = Array.from({ length: 120 }, (_, i) => `@member${i}:matrix.test`);
        const { event } = eventWith({ ...original, "m.mentions": { user_ids: [...users, ME, ME] } });
        const row = get(new MatrixChatMessage(event, room, false, false).content);
        expect(row.mentionsMe).toBe(true);
        expect(row.mentions).toEqual([{ id: ME, name: "Me", me: true }]);
    });

    it("never lights the sender's own row", () => {
        const { event } = eventWith(original);
        event.getSender = () => ME;
        const message = new MatrixChatMessage(event, room, false, false);
        expect(get(message.content).mentionsMe).toBeUndefined();
    });
});
