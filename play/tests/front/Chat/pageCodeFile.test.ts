import { describe, expect, it } from "vitest";
import {
    pageCardStandsAlone,
    pageCodeFile,
    showsPageAsCard,
} from "../../../src/front/Chat/Components/Room/MessageActions/messageActions";
import type { ChatMessageContent } from "../../../src/front/Chat/Connection/ChatConnection";

type Message = Parameters<typeof showsPageAsCard>[0];

const from = (sender: Partial<NonNullable<Message["sender"]>>, more: Partial<Message> = {}): Message =>
    ({ isMyMessage: false, sender, ...more } as Message);

const file: ChatMessageContent = {
    body: "week.html",
    filename: "week.html",
    url: "blob:http://play/week",
    urls: undefined,
    fileNames: undefined,
};

describe("a web page file that is a card", () => {
    it("is one from a Brick in any chat, and from a nearby sender nobody knows any more", () => {
        expect(showsPageAsCard(from({ uuid: "sara" }, { brickDirect: true }))).toBe(true);
        expect(showsPageAsCard(from({ uuid: "bot-scout", isBot: true }))).toBe(true);
        expect(showsPageAsCard(from({ chatId: "0", uuid: "0" }))).toBe(true);
    });

    it("is not one from a person, or your own", () => {
        expect(showsPageAsCard(from({ uuid: "sara", chatId: "@sara:matrix.test", isBot: false }))).toBe(false);
        expect(showsPageAsCard(from({ uuid: "bot-scout", isBot: true }, { isMyMessage: true }))).toBe(false);
    });

    it("offers its code, at the address its card uses", () => {
        const brick = from({ isBot: true });
        expect(pageCodeFile(brick, "file", file)).toEqual({ url: "blob:http://play/week", name: "week.html" });
        expect(
            pageCodeFile(brick, "file", {
                ...file,
                url: undefined,
                deferred: { size: 1, address: "later-file:$week", load: () => undefined },
            })
        ).toEqual({ url: "later-file:$week", name: "week.html" });
    });

    it("offers no code for a person's page, another file, or a file that is gone", () => {
        const brick = from({ isBot: true });
        expect(pageCodeFile(from({ uuid: "sara" }), "file", file)).toBeUndefined();
        expect(pageCodeFile(brick, "file", { ...file, filename: "week.pdf", body: "week.pdf" })).toBeUndefined();
        expect(pageCodeFile(brick, "file", { ...file, url: undefined, mediaGone: true })).toBeUndefined();
    });

    it("has no bubble behind it when the card is the whole message", () => {
        const brick = from({ isBot: true });
        expect(pageCardStandsAlone(brick, "file", file)).toBe(true);
        expect(pageCardStandsAlone(brick, "file", { ...file, body: "This week so far" })).toBe(false);
        expect(pageCardStandsAlone(from({ uuid: "sara" }), "file", file)).toBe(false);
        expect(pageCardStandsAlone(brick, "file", { ...file, url: undefined, mediaGone: true })).toBe(false);
    });
});
