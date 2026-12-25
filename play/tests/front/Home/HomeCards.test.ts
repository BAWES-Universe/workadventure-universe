import { describe, expect, it } from "vitest";
import type { CardsContext } from "../../../src/front/Home/HomeCards";
import { CARD_GAP_PX, LIST_CARD_PX, cardsWidth } from "../../../src/front/Home/HomeCards";

const chats: CardsContext = { tab: "chats", conversation: false, conversationWidth: 424, room: 1300 };

describe("cardsWidth", () => {
    it("is one card for the list, however large the screen", () => {
        expect(cardsWidth(chats)).toBe(LIST_CARD_PX);
        expect(cardsWidth({ ...chats, tab: "space", conversation: true })).toBe(LIST_CARD_PX);
    });

    it("puts a conversation beside the list where both fit", () => {
        expect(cardsWidth({ ...chats, conversation: true })).toBe(LIST_CARD_PX + CARD_GAP_PX + 424);
    });

    it("gives a conversation the place of the list where they don't", () => {
        expect(cardsWidth({ ...chats, conversation: true, room: 900 })).toBe(424);
    });

    it("never lets one card become so wide that it shows both by itself", () => {
        expect(cardsWidth({ ...chats, conversation: true, conversationWidth: 900, room: 1000 })).toBe(660);
    });

    it("stays on the screen", () => {
        expect(cardsWidth({ ...chats, tab: "discover", room: 480 })).toBe(480);
        expect(cardsWidth({ ...chats, conversation: true, conversationWidth: 5000 })).toBe(1300);
        expect(cardsWidth({ ...chats, room: 300, compact: true })).toBe(300);
    });

    it("is narrower beside the rail of a small screen", () => {
        expect(cardsWidth({ ...chats, compact: true, room: 700 })).toBeLessThan(LIST_CARD_PX);
    });
});
