import { describe, expect, it, vi } from "vitest";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { MatrixEventEvent } from "matrix-js-sdk";

vi.mock("../MatrixMedia", () => ({
    holdMatrixMedia: vi.fn((_client: unknown, mxc: string) => ({
        url: Promise.resolve(`blob:${mxc}`),
        release: vi.fn(),
    })),
}));
vi.mock("../MatrixChatUser", () => ({
    chatUserFactory: () => undefined,
}));

import { MatrixChatMessage } from "../MatrixChatMessage";
import type { ChatMessageContent } from "../../ChatConnection";

const words = (name: string) => ({
    msgtype: "m.text",
    body: `tea :${name}:`,
    format: "org.matrix.custom.html",
    formatted_body: `tea <img data-mx-emoticon src="mxc://matrix.test/${name}" alt=":${name}:">`,
});

/** An encrypted message whose keys arrive after it is shown. */
function encrypted() {
    let content: Record<string, unknown> = { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "..." };
    const listeners: (() => void)[] = [];
    const event = {
        getId: () => "$late",
        getDate: () => new Date(0),
        localTimestamp: 5,
        getSender: () => "@other:matrix.test",
        getOriginalContent: () => content,
        getUnsigned: () => ({}),
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        replacingEventId: () => undefined,
        replyEventId: undefined,
        getType: () => "m.room.message",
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
    client: { getUserId: () => "@me:matrix.test", getSafeUserId: () => "@me:matrix.test", getUser: () => null },
    getMember: () => null,
    getLiveTimeline: () => ({ getState: () => undefined }),
    getUnfilteredTimelineSet: () => ({ relations: { getChildEventsForEvent: () => undefined } }),
} as unknown as Room;

describe("another app's emoji pictures in a private chat", () => {
    it("load for a message decrypted while it is shown, and again for a live edit", async () => {
        const { event, decrypt } = encrypted();
        const message = new MatrixChatMessage(event, room, false, true);
        let latest: ChatMessageContent | undefined;
        const stop = message.content.subscribe((content) => (latest = content));
        expect(latest?.emoticons).toBeUndefined();

        decrypt(words("karak"));
        await vi.waitFor(() => expect(latest?.emoticons?.karak.url).toBe("blob:mxc://matrix.test/karak"));

        message.modifyContent("tea :rocket:", words("rocket"));
        await vi.waitFor(() => expect(latest?.emoticons?.rocket.url).toBe("blob:mxc://matrix.test/rocket"));
        expect(latest?.emoticons?.karak).toBeUndefined();

        message.modifyContent("just tea", { msgtype: "m.text", body: "just tea" });
        expect(latest?.emoticons).toBeUndefined();
        stop();
    });
});
