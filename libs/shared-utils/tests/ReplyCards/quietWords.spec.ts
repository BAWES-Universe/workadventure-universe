import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findLinks } from "../../src/ChatLinks/findLinks";
import {
    buildReplyBlocks,
    parseReplyBlocks,
    plainText,
    wordsOutsideCards,
    type ReplyBlocks,
    type ReplyCard,
} from "../../src/ReplyCards";
import { lampShortlist, lampShortlistAr, oneOfEachKind } from "../../src/ReplyCards/fixtures";

/** What a chat would preview: every link in the words that was not sent as <link>. */
const previewed = (text: string) =>
    findLinks(text)
        .filter((link) => !link.noPreview)
        .map((link) => link.url);

describe("plainText: a chat previews nothing in a card's words", () => {
    it("sends a shop name or a site name anywhere in the words as <link>, which opens the same address", () => {
        const card: ReplyCard = {
            kind: "feature",
            title: "Lamps at shop.com",
            source: "example.com",
            caption: "Also at www-store.co.uk.",
            link: "https://example.com/place",
        };
        const text = plainText(card);
        expect(text).toBe(
            "Lamps at <https://shop.com> · <https://example.com> · Also at <https://www-store.co.uk>. · <https://example.com/place>"
        );
        expect(previewed(text)).toEqual([]);
        expect(findLinks(text).map((link) => link.url)).toEqual([
            "https://shop.com",
            "https://example.com",
            "https://www-store.co.uk",
            "https://example.com/place",
        ]);
        expect(buildReplyBlocks([{ card }]).ok).toBe(true);
    });

    it("holds where the words around pair code marks differently from the card's own", () => {
        const card: ReplyCard = {
            kind: "shortlist",
            items: [{ title: "``` a" }, { title: "amazon.com" }, { title: "b ```" }],
        };
        const built = buildReplyBlocks([{ text: "```\ncode" }, { card }]);
        if (!built.ok) throw new Error("does not build");
        expect(built.reply.body).toContain("<https://amazon.com>");
    });

    it.each([
        ["münchen.de", "<https://münchen.de>"],
        ["mu\u0308nchen.de", "<https://mu\u0308nchen.de>"],
        ["Cafébar.com now", "<https://Cafébar.com> now"],
        // Arabic written against a name is not part of it
        ["بـamazon.com", "بـ<https://amazon.com>"],
        ["بِamazon.com", "بِ<https://amazon.com>"],
        ["a\\amazon.com", "a\\\\<https://amazon.com>"],
    ])("writes %s so that it reads and opens as typed", (title, words) => {
        const card: ReplyCard = { kind: "feature", title };
        expect(plainText(card)).toBe(words);
        expect(buildReplyBlocks([{ card }]).ok).toBe(true);
    });

    it("keeps two site names apart when a letter outside a-z joins them", () => {
        expect(plainText({ kind: "feature", title: "a.ioéshop.com" })).toBe("<https://a.io><https://éshop.com>");
    });

    it("holds for every kind of card", () => {
        for (const card of [...oneOfEachKind, lampShortlist, lampShortlistAr]) {
            expect(previewed(plainText(card))).toEqual([]);
        }
    });

    it("holds however a site name sits among punctuation and other words", () => {
        const pieces = ["shop.com", "a.io", "bbc.co.uk", "(", ")", "-", "_", "*", ".", ",", ":", "!", "?", "@", " "];
        const more = ["'", '"', "/x", "~", "|", "Lamp", "3.5", "متجر", "&", "=", "é", "ü", "`", "\\"];
        let seed = 7;
        const next = (limit: number) => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return Math.floor((seed / 2147483648) * limit);
        };
        const all = [...pieces, ...more];
        let built = 0;
        for (let round = 0; round < 3000; round += 1) {
            const title = Array.from({ length: 1 + next(6) }, () => all[next(all.length)])
                .join("")
                .trim();
            const card: ReplyCard = { kind: "feature", title, source: "shop.com" };
            const result = buildReplyBlocks([{ card }]);
            // Words a card refuses never reach a chat
            if (!result.ok) continue;
            built += 1;
            expect([title, previewed(result.reply.body)]).toEqual([title, []]);
        }
        expect(built).toBeGreaterThan(500);
    });
});

describe("wordsOutsideCards: the only words a preview may come from", () => {
    // A reply already in a chat: bare destinations
    const old = () =>
        JSON.parse(readFileSync(resolve(process.cwd(), "tests/ReplyCards/bareLinksReply.json"), "utf8")) as {
            body: string;
            blocks: ReplyBlocks;
        };

    it("leaves out every card's words, with their bare links, in a reply already in a chat", () => {
        const { body, blocks } = old();
        expect(previewed(body)).not.toEqual([]);
        expect(previewed(wordsOutsideCards(body, blocks))).toEqual([]);
    });

    it("leaves them out when the card cannot be drawn and shows as text", () => {
        const { body, blocks } = old();
        const broken = {
            ...blocks,
            segments: blocks.segments.map((segment) =>
                segment.card ? { text: segment.text, card: { kind: "unknown" } } : segment
            ),
        };
        expect(parseReplyBlocks(body, broken).hasCards).toBe(false);
        expect(previewed(wordsOutsideCards(body, broken))).toEqual([]);
    });

    it("keeps the words around the cards, each piece on its own line", () => {
        const built = buildReplyBlocks([{ text: "See https://a.example" }, { card: lampShortlist }, { text: "Bye" }]);
        if (!built.ok) throw new Error("does not build");
        expect(wordsOutsideCards(built.reply.body, built.reply.blocks)).toBe("See https://a.example\n\n\n\n\nBye");
    });

    it.each([
        ["no object", "x"],
        ["null", null],
        ["no list", { v: 1 }],
        ["a piece that is not words", { segments: [{ text: 1 }] }],
        ["pieces that do not make the body", { segments: [{ text: "other" }] }],
    ])("has no words when the field is %s", (_, blocks) => {
        expect(wordsOutsideCards("https://a.example", blocks)).toBe("");
    });
});
