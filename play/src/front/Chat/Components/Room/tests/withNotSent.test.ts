import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../../../Connection/ChatConnection";
import { withNotSent } from "../withNotSent";

const listed = (id: string, at: number) => ({ id, sentHereAt: at, date: new Date(at) } as unknown as ChatMessage);
const row = (id: string, at: number, eventId = id) =>
    ({
        ...listed(id, at),
        unsent: { eventId: () => eventId, retry: () => {}, discard: () => {} },
    } as unknown as ChatMessage);
const ids = (messages: readonly ChatMessage[]) => messages.map((message) => message.id);

describe("messages that were not sent, among the chat's own", () => {
    it("stand where they were sent, in the order they were sent", () => {
        const shown = withNotSent([listed("a", 10), listed("b", 30)], [row("~late", 40), row("~mid", 20)]);
        expect(ids(shown)).toEqual(["a", "~mid", "b", "~late"]);
    });

    it("are not shown twice once the chat lists the server's copy", () => {
        expect(ids(withNotSent([listed("$real", 10)], [row("~local", 10, "$real")]))).toEqual(["$real"]);
    });
});
