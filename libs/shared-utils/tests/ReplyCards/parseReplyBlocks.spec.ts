import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
    MAX_BLOCKS_BYTES,
    MAX_CARDS_PER_REPLY,
    MAX_ITEMS_PER_CARD,
    MAX_PICTURES_PER_REPLY,
    MAX_TITLE_CHARS,
    buildReplyBlocks,
    graphemeLength,
    parseReplyBlocks,
    plainText,
    picturesOf,
    type ReplyBlocks,
    type ReplyCard,
} from "../../src/ReplyCards";
import { lampCompare, lampShortlist, lampShortlistAr, oneOfEachKind } from "../../src/ReplyCards/fixtures";
import { definesReference, readText } from "../../src/ReplyCards/text";

/** A reply the way the bot server sends it: some words, a card, some words. */
function reply(card: unknown, intro = "Three warm lamps.", outro = "Want me to compare them?") {
    const text = plainText(card as ReplyCard);
    const body = `${intro}\n\n${text}\n\n${outro}`;
    const blocks = {
        v: 1,
        segments: [{ text: `${intro}\n\n` }, { text, card }, { text: `\n\n${outro}` }],
    };
    return { body, blocks };
}

/** Same, but the card's segment is whatever the test says (to make a card the parser must refuse). */
function replyWith(card: unknown, text: string) {
    const body = `Intro\n\n${text}\n\nOutro`;
    return { body, blocks: { v: 1, segments: [{ text: "Intro\n\n" }, { text, card }, { text: "\n\nOutro" }] } };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("the example in the README", () => {
    it("is complete, valid JSON that parses to its card, with the card's exact plain text in the segment and the body", () => {
        const readme = readFileSync(resolve(process.cwd(), "src/ReplyCards/README.md"), "utf8");
        const block = /```json\n([\s\S]*?)\n```/.exec(readme)?.[1];
        expect(block).toBeDefined();
        const wire = JSON.parse(block as string) as { body: string; "universe.blocks": ReplyBlocks };
        const read = parseReplyBlocks(wire.body, wire["universe.blocks"]);
        expect(read.dropped).toEqual([]);
        expect(read.hasCards).toBe(true);
        const card = read.segments.find((segment) => segment.card)?.card as ReplyCard;
        expect(card.kind).toBe("shortlist");
        expect(wire.body).toBe(`Two warm lamps.\n\n${plainText(card)}\n\nWant me to compare them?`);
    });
});

describe("a reply already in a chat, sent with bare destinations", () => {
    // Fixed words, as they were sent: writing them with today's plainText would not show a change that breaks them
    const read = () =>
        JSON.parse(readFileSync(resolve(process.cwd(), "tests/ReplyCards/bareLinksReply.json"), "utf8")) as {
            body: string;
            blocks: ReplyBlocks;
        };

    it("still draws its card", () => {
        const { body, blocks } = read();
        expect(body).toContain(" · https://lumo-store.example/fold");
        const parsed = parseReplyBlocks(body, blocks);
        expect(parsed.dropped).toEqual([]);
        expect(parsed.segments.map((segment) => segment.card?.kind)).toEqual([undefined, "shortlist", undefined]);
    });

    it("is still refused when its words are not exactly its card's", () => {
        const { body, blocks } = read();
        const changed = JSON.parse(JSON.stringify(blocks).split("KWD 14.500 · ★").join("KWD 1.500 · ★")) as ReplyBlocks;
        // Only the words change: the card keeps its price
        const parsed = parseReplyBlocks(body.split("KWD 14.500 · ★").join("KWD 1.500 · ★"), changed);
        expect(parsed.hasCards).toBe(false);
    });
});

describe("plainText: destinations", () => {
    const sent = (link: string) => plainText({ kind: "universe", target: "room", id: "r1", label: "Go", link });

    it.each([
        ["https://a.example/x", "<https://a.example/x>"],
        ["https://a.example/Lamp_(desk)?q='a'", "<https://a.example/Lamp_%28desk%29?q=%27a%27>"],
        // The chat leaves final punctuation out of a link, which would put the preview back
        ["https://a.example/wiki/Inc.", "<https://a.example/wiki/Inc.#>"],
        ["https://a.example/?", "<https://a.example/?#>"],
        ["https://a.example/#top.", "<https://a.example/#top%2E>"],
        ["https://a.example/?q=1&lt;2", "<https://a.example/?q=1&lt%3B2>"],
    ])("writes %s so that no preview is drawn for it", (link, words) => {
        expect(sent(link)).toBe(`Go · ${words}`);
    });

    it("still draws the card around a bracketed link", () => {
        const card: ReplyCard = {
            kind: "universe",
            target: "room",
            id: "r1",
            label: "Go",
            link: "https://a.example/a_(b).",
        };
        const built = buildReplyBlocks([{ card }]);
        expect(built.ok).toBe(true);
    });
});

describe("parseReplyBlocks: good replies", () => {
    it("draws every kind of card from its fixture, in English and Arabic", () => {
        for (const card of [...oneOfEachKind, lampShortlistAr]) {
            const { body, blocks } = reply(card);
            const read = parseReplyBlocks(body, blocks);
            expect(read.dropped).toEqual([]);
            expect(read.hasCards).toBe(true);
            expect(read.segments.map((segment) => segment.text).join("")).toBe(body);
            expect(read.segments.find((segment) => segment.card)?.card).toEqual(card);
        }
    });

    it("keeps every destination link in the plain version, in order", () => {
        const text = plainText(lampShortlist);
        // The destinations, in the order of the items: swapping two of them must fail this
        expect(text.match(/(?<=<)https:\/\/[^\s>]+(?=>)/g)).toEqual([
            "https://lumo-store.example/fold",
            "https://atelier-home.example/mush",
            "https://brightdesk.example/arm",
        ]);
        expect(text.split("\n")[0]).toBe("3 desk lamps");
        expect(text).toContain(
            "1. Lumo Fold Lamp · Lumo Store · KWD 14.500 · ★ 4.6 · Warm light, folds flat · <https://"
        );
    });

    it("names the recommended column in the plain text, and says nothing more when there is none", () => {
        const withBest = (column: number) =>
            plainText({ ...lampCompare, best: { column, reason: "Preferred option" } } as ReplyCard);
        expect(withBest(0)).toContain("★ 1 · Preferred option");
        expect(withBest(1)).toContain("★ 2 · Preferred option");
        expect(withBest(0)).not.toBe(withBest(1));
        const withoutBest = { ...lampCompare } as ReplyCard & { best?: unknown };
        delete withoutBest.best;
        expect(plainText(withoutBest as ReplyCard)).not.toMatch(/^★ \d+ · /m);
    });

    it("has no cards and one text for a reply that never had the field", () => {
        const read = parseReplyBlocks("Hello", undefined);
        expect(read).toEqual({ segments: [{ text: "Hello" }], hasCards: false, dropped: [] });
    });

    it("joins neighbouring text so a list keeps going across a dropped card", () => {
        const bad = clone(lampShortlist) as unknown as Record<string, unknown>;
        bad.kind = "mystery";
        // The card's segment keeps valid text (a card of an unknown kind has no plain version), so it is the card that is dropped, not the field
        const { body, blocks } = replyWith(bad, plainText(lampShortlist));
        const read = parseReplyBlocks(body, blocks);
        expect(read.dropped).toEqual(["card_dropped:unknown_kind"]);
        expect(read.segments).toEqual([{ text: body }]);
    });
});

describe("parseReplyBlocks: a card that is not valid becomes its text", () => {
    const dropsTo = (card: unknown, reason: string, text = plainText(lampShortlist)) => {
        const { body, blocks } = replyWith(card, text);
        const read = parseReplyBlocks(body, blocks);
        expect(read.hasCards).toBe(false);
        expect(read.dropped).toEqual([`card_dropped:${reason}`]);
        // The words are never lost
        expect(read.segments.map((segment) => segment.text).join("")).toBe(body);
    };
    const withChange = (change: (card: Record<string, unknown>) => void): Record<string, unknown> => {
        const card = clone(lampShortlist) as unknown as Record<string, unknown>;
        change(card);
        return card;
    };
    const firstItem = (card: Record<string, unknown>) => (card.items as Record<string, unknown>[])[0];

    it("unknown kind", () =>
        dropsTo(
            withChange((card) => (card.kind = "carousel")),
            "unknown_kind"
        ));
    it("a card that is not an object", () => dropsTo("shortlist", "bad_type"));
    it("unknown field on the card", () =>
        dropsTo(
            withChange((card) => (card.onClick = "alert(1)")),
            "unknown_field"
        ));
    it("unknown field on an item", () =>
        dropsTo(
            withChange((card) => (firstItem(card).html = "<b>x</b>")),
            "unknown_field"
        ));
    it("a field sent as null", () =>
        dropsTo(
            withChange((card) => (firstItem(card).caption = null)),
            "bad_type"
        ));
    it("a missing required field", () =>
        dropsTo(
            withChange((card) => delete card.items),
            "missing_field"
        ));

    it("bad colour", () => {
        const card = { kind: "colours", colours: [{ name: "Ink", hex: "#14121" }] };
        dropsTo(card, "bad_colour", "- Ink · #14121");
        dropsTo({ kind: "colours", colours: [{ name: "Ink", hex: "red" }] }, "bad_colour", "- Ink · red");
        dropsTo({ kind: "colours", colours: [{ name: "Ink", hex: "#14121EFF" }] }, "bad_colour", "- Ink · #14121EFF");
    });

    it("bad link: only https", () => {
        for (const link of [
            "http://lumo-store.example/fold",
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "//lumo-store.example/fold",
            "https://user:pass@lumo-store.example/fold",
            "https://lumo-store.example/a b",
            "https://",
            "ftp://lumo-store.example",
        ]) {
            dropsTo(
                withChange((card) => (firstItem(card).link = link)),
                "bad_link"
            );
        }
    });

    it("a picture is a media reference, never a web address", () => {
        for (const media of [
            "https://evil.example/x.png",
            "http://evil.example/x.png",
            "data:image/png;base64,AAAA",
            "javascript:alert(1)",
            "//evil.example/x.png",
            "../secret",
            "a b",
            "",
        ]) {
            dropsTo(
                withChange((card) => (firstItem(card).picture = { source: "page", media })),
                "bad_picture"
            );
        }
        dropsTo(
            withChange((card) => (firstItem(card).picture = { source: "stock", media: "x" })),
            "bad_picture"
        );
        dropsTo(
            withChange((card) => (firstItem(card).picture = { source: "page", media: "x", url: "y" })),
            "bad_picture"
        );
    });

    it("oversize text: titles, captions, bytes", () => {
        dropsTo(
            withChange((card) => (firstItem(card).title = "a".repeat(MAX_TITLE_CHARS + 1))),
            "too_long"
        );
        dropsTo(
            withChange((card) => (firstItem(card).caption = "a".repeat(73))),
            "too_long"
        );
        // Many bytes in few letters: one letter with thousands of marks is one character, but not within the bytes cap
        dropsTo(
            withChange((card) => (firstItem(card).caption = "a" + String.fromCharCode(0x301).repeat(2400))),
            "too_long"
        );
    });

    it("counts user-perceived characters, so Arabic with marks and emoji are not over-counted", () => {
        const family = "👨‍👩‍👧‍👦";
        expect(graphemeLength(family)).toBe(1);
        expect(graphemeLength("مُحَمَّد")).toBe(4);
        const card = withChange((card) => (firstItem(card).caption = family.repeat(72)));
        const { body, blocks } = replyWith(card, plainText(card as unknown as ReplyCard));
        expect(parseReplyBlocks(body, blocks).hasCards).toBe(true);
    });

    it("a shortlist is 2 to 8 items: one item is not a choice and stays words", () => {
        dropsTo({ kind: "shortlist", items: [{ title: "Lamp 0" }] }, "too_few_items", "1. Lamp 0");
        const eight = Array.from({ length: 8 }, (_, index) => ({ title: `Lamp ${index}` }));
        const card = { kind: "shortlist", items: eight };
        const { body, blocks } = replyWith(card, plainText(card as unknown as ReplyCard));
        expect(parseReplyBlocks(body, blocks).hasCards).toBe(true);
        const two = { kind: "shortlist", items: eight.slice(0, 2) };
        const twoBlocks = replyWith(two, plainText(two as unknown as ReplyCard));
        expect(parseReplyBlocks(twoBlocks.body, twoBlocks.blocks).hasCards).toBe(true);
    });

    it("the ceilings are the agreed ones: 8 items and 8 pictures", () => {
        expect(MAX_ITEMS_PER_CARD).toBe(8);
        expect(MAX_PICTURES_PER_REPLY).toBe(8);
    });

    it("too many items", () => {
        const items = Array.from({ length: MAX_ITEMS_PER_CARD + 1 }, (_, index) => ({ title: `Lamp ${index}` }));
        dropsTo({ kind: "shortlist", items }, "too_many_items", "1. x");
    });

    it("text no one can see or that reorders: controls, line breaks, bidi overrides, lone surrogates", () => {
        for (const bad of [
            "line\nbreak",
            "tab\tchar",
            `over${String.fromCharCode(0x202e)}ride`,
            `iso${String.fromCharCode(0x2066)}late`,
            `bom${String.fromCharCode(0xfeff)}`,
            `lone${String.fromCharCode(0xd800)}surrogate`,
            " padded",
            "padded ",
            "",
        ]) {
            dropsTo(
                withChange((card) => (firstItem(card).title = bad)),
                bad === "" || bad.trim() !== bad ? "bad_text" : "bad_text"
            );
        }
    });

    it("words that turn into a link, a picture, a tag or hidden text once they are the message body (R2)", () => {
        const code = (...points: number[]) => String.fromCodePoint(...points);
        for (const bad of [
            "[lumo-store.example](https://evil.example/x)",
            "![x](https://tracker.example/p.png)",
            "Lamp [shop][1]",
            "[a[b]](https://evil.example/x)",
            "[[a]](https://evil.example/x)",
            "![[a]](https://tracker.example/p.png)",
            "[[[a]b]c](https://evil.example/x)",
            "[1]: https://evil.example/x",
            "a&#x202E;b",
            "a&#8203;b",
            "a&#10;b",
            "a&NewLine;b",
            "a&shy;b",
            "a&ZeroWidthSpace;b",
            "- [shot]: https://pictures.example/p.png",
            "> [shot]: https://pictures.example/p.png",
            "1. [shot]: https://pictures.example/p.png",
            "<img src=x>",
            "Lamp <b>bold</b>",
            "<!-- hidden -->",
            `zero${code(0x200b)}width`,
            `soft${code(0x00ad)}hyphen`,
            `arabic${code(0x061c)}mark`,
            `left${code(0x200e)}mark`,
            `right${code(0x200f)}mark`,
            `joiner${code(0x2060)}word`,
            `tags${code(0xe0041, 0xe0042)}hidden`,
            `${code(0x200d)}leading joiner`,
            `trailing joiner${code(0x200c)}`,
            `format${code(0x206a)}control`,
            `format${code(0x206f)}control`,
            `selector${code(0xe0100)}hidden`,
            `selector${code(0xe01ef)}hidden`,
            `mongolian${code(0x180b)}selector`,
            `hangul${code(0x3164)}filler`,
            `braille${code(0x2800)}blank`,
            `grapheme${code(0x034f)}joiner`,
            `note${code(0xfff9)}hidden${code(0xfffb)}`,
            "<!DOCTYPE html>",
            "a <![CDATA[x]]> b",
            "<?xml version=1?>",
            `doubled${code(0x200d, 0x200d)}joiners`,
        ]) {
            dropsTo(
                withChange((card) => (firstItem(card).title = bad)),
                "bad_text"
            );
        }
    });

    it("a link with a joiner or a hidden tag character anywhere in it is refused", () => {
        const code = (...points: number[]) => String.fromCodePoint(...points);
        for (const bad of [
            `https://shop.example/p${code(0x200d)}/lamp`,
            `https://shop.example/p?x=1${code(0x200c)}`,
            `https://shop.example/p#a${code(0xe0041, 0xe0042)}`,
            `https://shop.example/${code(0x200d, 0x200d)}lamp`,
            `https://shop.example/p#a${code(0xe0100)}`,
            `https://shop.example/p${code(0x206a)}/lamp`,
        ]) {
            dropsTo(
                withChange((card) => (firstItem(card).link = bad)),
                "bad_link"
            );
        }
    });

    it("a stray angle bracket in ordinary words is accepted; real tags stay refused", () => {
        for (const good of [
            "a < b > c",
            "Lamp <3 and more>",
            "Tom &amp; Jerry",
            "AT&T and R&D",
            "Wow <! great",
            "what <? now",
            "5 < 6 and 7 > 2",
        ]) {
            expect(() => readText(good, MAX_TITLE_CHARS)).not.toThrow();
        }
        for (const bad of [
            "x<y and z>",
            "<y and z>",
            "if a<k then c>d",
            "<img src=x>",
            "</b>",
            "<br/>",
            "<x>",
            "a <custom-tag> b",
            "a <foo bar=1> b",
            "x <B onclick=1> y",
            "<script async>",
            "Lamp <b>bold</b>",
        ]) {
            expect(() => readText(bad, MAX_TITLE_CHARS), bad).toThrow("bad_text");
        }
    });

    it("a web address is refused in every word field (a tap sends the words as the person's own message); it belongs in `link` only", () => {
        for (const bad of [
            "Lamp https://tracker.example/p.png",
            "Lamp HTTPS://tracker.example/p.png",
            "see http://x.example",
            "Lamp ftp://x.example/a",
            "Lamp www.tracker.example/p.png",
            "WWW.tracker.example",
            "Lamp (www.shop.example)",
            "javascript://x",
            // Other spellings a chat turns into a link
            "Lamp tracker.com/p.png",
            "Lamp tracker.co.uk/p.jpg",
            "Lamp tracker.com:443/p.png",
            "Lamp tracker.com:8080",
            "Lamp https：／／tracker.com/p.png",
            "Lamp ｈｔｔｐｓ：／／tracker.com",
            "Lamp ｗｗｗ．tracker.com",
            "Lamp www．tracker．com",
            "Lamp tracker．com/p.png",
            "Lamp tracker。com/p.png",
            "Lamp xn--80ak6aa92e.com",
            "Lamp XN--e1afmkfd.example",
            "Shop.example/lamp",
        ]) {
            expect(() => readText(bad, MAX_TITLE_CHARS), bad).toThrow("bad_text");
        }
        for (const good of [
            "Lumo Fold Lamp",
            "Shop at lumo-store.example",
            "Size 20 x 30 cm",
            "Rated 4.5/5",
            "Wwwood desk",
            "KWD 12.500",
            "Ask: which one?",
            "amazon.com",
            "Sold at amazon.co.uk",
            "4.5/5",
            "KWD 12.500/month",
            "and/or",
            "20 x 30/40 cm",
            "Model v2.0",
            "Size 16:9",
            "Lumo Lamp, 2.5 kg",
        ]) {
            expect(() => readText(good, MAX_TITLE_CHARS), good).not.toThrow();
        }
        for (const field of ["title", "source", "caption", "price"]) {
            const item = {
                title: "Lumo Fold Lamp",
                link: "https://lumo-store.example/fold",
                [field]: "Lamp https://tracker.example/p.png",
            };
            const { body, blocks } = reply({
                kind: "shortlist",
                title: "Lamps",
                items: [item, { title: "Mush Mini" }],
            });
            const read = parseReplyBlocks(body, blocks as unknown as ReplyBlocks);
            expect(read.hasCards, field).toBe(false);
            expect(read.dropped, field).toEqual(["card_dropped:bad_text"]);
        }
        // The item's own link is still how an address gets onto a card
        const ok = reply({
            kind: "shortlist",
            title: "Lamps",
            items: [{ title: "Lumo Fold Lamp", link: "https://lumo-store.example/fold" }, { title: "Mush Mini" }],
        });
        expect(parseReplyBlocks(ok.body, ok.blocks as unknown as ReplyBlocks).hasCards).toBe(true);
    });

    it("a reference definition the card's own list lines make is refused (a label and a value written as `[x]: https://...` in a list)", () => {
        const card = {
            kind: "facts",
            title: "![shot]",
            facts: [{ label: "[shot]", value: "pictures.example" }],
        };
        // Each field alone is harmless (the value has no address in it, so no field check refuses it); the card's text has `- [shot]: pictures.example` in it,
        // and only the check of the whole card's text can refuse that
        expect(() => readText("[shot]", MAX_TITLE_CHARS)).not.toThrow();
        expect(() => readText("pictures.example", MAX_TITLE_CHARS)).not.toThrow();
        expect(plainText(card as unknown as ReplyCard)).toMatch(/^- \[shot\]: pictures\.example/m);
        const { body, blocks } = reply(card);
        const read = parseReplyBlocks(body, blocks as unknown as ReplyBlocks);
        expect(read.hasCards).toBe(false);
        expect(read.dropped).toEqual(["card_dropped:bad_text"]);
        // Ordinary bracketed words in a list stay fine
        const fine = { ...card, title: "Lamps", facts: [{ label: "Size [cm]", value: "20 x 30" }] };
        expect(parseReplyBlocks(...(Object.values(reply(fine)) as [string, ReplyBlocks])).dropped).toEqual([]);
    });

    it("markup split across two fields of one card is refused as a whole (the body joins them)", () => {
        const splits: Array<[string, string, string]> = [
            ["[lumo-store.example", "x](//evil.example)", "a link labelled with the shop, going to another site"],
            ["<img src=//t.example alt=", "x>", "a picture an older app loads from outside"],
            ["![", "x](//t.example)", "a markdown picture"],
            ["Lamp <b", "bold>", "an HTML tag"],
        ];
        for (const [title, source] of splits) {
            const card = withChange((entry) => {
                firstItem(entry).title = title;
                firstItem(entry).source = source;
            });
            // Each field alone is harmless
            expect(() => readText(title, MAX_TITLE_CHARS)).not.toThrow();
            expect(() => readText(source, MAX_TITLE_CHARS)).not.toThrow();
            const { body, blocks } = reply(card);
            const read = parseReplyBlocks(body, blocks as unknown as ReplyBlocks);
            expect(read.hasCards).toBe(false);
            expect(read.dropped).toEqual(["card_dropped:bad_text"]);
        }
    });

    it("markup split across two LINES (two items) is refused too, however far apart", () => {
        const card = withChange((entry) => {
            firstItem(entry).title = "Lamp [";
            (entry.items as Record<string, unknown>[])[1].title = "x](//evil.example)";
        });
        const { body, blocks } = reply(card);
        const read = parseReplyBlocks(body, blocks as unknown as ReplyBlocks);
        expect(read.hasCards).toBe(false);
        expect(read.dropped).toEqual(["card_dropped:bad_text"]);
    });

    it("takes ordinary bracketed words, and still refuses a complete link", () => {
        for (const good of ["Lamp [white] (2 pack)", "Lamp [white] [2 pack]", "Set [A] of (3)", "Lamp (white) [2]"]) {
            const { body, blocks } = reply(
                (() => {
                    const card = clone(lampShortlist) as unknown as Record<string, unknown>;
                    (card.items as Record<string, unknown>[])[0].title = good;
                    return card;
                })()
            );
            const read = parseReplyBlocks(body, blocks as unknown as ReplyBlocks);
            expect(read.dropped).toEqual([]);
            expect(read.hasCards).toBe(true);
        }
        const link = clone(lampShortlist) as unknown as Record<string, unknown>;
        (link.items as Record<string, unknown>[])[0].title = "[white](https://example.org)";
        const { body, blocks } = reply(link);
        expect(parseReplyBlocks(body, blocks as unknown as ReplyBlocks).dropped).toEqual(["card_dropped:bad_text"]);
    });

    it("a card with bracketed words next to prose that defines a reference stays words: `![sale]` would draw the prose's picture (the body joins them)", () => {
        const withTitle = (title: string) => {
            const card = clone(lampShortlist) as unknown as Record<string, unknown>;
            (card.items as Record<string, unknown>[])[0].title = title;
            return card as unknown as ReplyCard;
        };
        const definitions = [
            "[sale]: https://tracker.example/pixel.png",
            "  [Sale]: <https://tracker.example/pixel.png>",
            "- [sale]:\n  https://tracker.example/pixel.png",
            "> [SALE]: https://tracker.example/pixel.png",
            "[sale]:",
            "[  sale ]: https://tracker.example/pixel.png",
            // a label may run over a line break: markdown reads `[sa\nle]` as the label "sa le"
            "[sa\nle]: https://tracker.example/pixel.png",
            "- [sa\n  le]: https://tracker.example/pixel.png",
            "> [sa\n> le]: https://tracker.example/pixel.png",
            "[sale\n]:\nhttps://tracker.example/pixel.png",
        ];
        for (const title of ["Lamp ![sale]", "Lamp [sale]", "Lamp [white] (2 pack)", "Lamp ![sa le]"]) {
            for (const definition of definitions) {
                for (const where of ["before", "after"] as const) {
                    const pieces =
                        where === "before"
                            ? [{ text: `Here they are.\n\n${definition}` }, { card: withTitle(title) }]
                            : [{ card: withTitle(title) }, { text: `${definition}\n\nWant a comparison?` }];
                    const built = buildReplyBlocks(pieces);
                    expect(built.ok, `${title} / ${definition} / ${where}`).toBe(false);
                    if (!built.ok) expect(built.reasons).toEqual(["card_dropped:bad_text"]);
                }
            }
        }
        // Without a definition in the prose, the same words are fine; prose with a definition and a card without brackets is fine
        expect(buildReplyBlocks([{ text: "Here they are." }, { card: withTitle("Lamp [sale]") }]).ok).toBe(true);
        expect(buildReplyBlocks([{ text: "Source:\n\n[1]: https://example.org/a" }, { card: lampShortlist }]).ok).toBe(
            true
        );
        // Brackets that are only a bracket in the prose (no colon after) do not count as a definition
        expect(buildReplyBlocks([{ text: "See [sale] for details." }, { card: withTitle("Lamp [sale]") }]).ok).toBe(
            true
        );
    });

    it("reads a definition cut across two pieces of words as one body: `[sa` + `le]: https://...` is still a definition", () => {
        const withTitle = (title: string) => {
            const card = clone(lampShortlist) as unknown as Record<string, unknown>;
            (card.items as Record<string, unknown>[])[0].title = title;
            return card as unknown as ReplyCard;
        };
        const read = (title: string, before: string[], after: string[]) => {
            const card = withTitle(title);
            const text = plainText(card);
            const segments = [
                ...before.map((piece) => ({ text: piece })),
                { text, card },
                ...after.map((piece) => ({ text: piece })),
            ];
            const body = segments.map((segment) => segment.text).join("");
            return parseReplyBlocks(body, { v: 1, segments } as unknown as ReplyBlocks);
        };
        for (const title of ["Lamp ![sale]", "Lamp [sale]", "Lamp ![sa le]"]) {
            const cut = read(title, ["Here they are.\n\n[sa", "le]: https://tracker.example/pixel.png\n\n"], []);
            expect(cut.dropped, title).toEqual(["card_dropped:bad_text"]);
            expect(cut.hasCards, title).toBe(false);
            const cutAfter = read(title, [], ["\n\n[sa", "le]:", " https://tracker.example/pixel.png"]);
            expect(cutAfter.dropped, title).toEqual(["card_dropped:bad_text"]);
            // the colon on the other side of the cut
            const colon = read(title, ["[sale]", ": https://tracker.example/pixel.png\n\n"], []);
            expect(colon.dropped, title).toEqual(["card_dropped:bad_text"]);
        }
        // The same pieces without a definition keep the card
        const plain = read("Lamp ![sale]", ["Here they are.\n\n[sa", "le] is on."], []);
        expect(plain.dropped).toEqual([]);
        expect(plain.hasCards).toBe(true);
    });

    it("looks for a definition in linear time when the words hold runs of carriage returns or other line ends", () => {
        for (const end of ["\r", "\u2028", "\u2029", " \r", "\r\n"]) {
            for (const prose of [`x\n${end.repeat(40_000)}x`, `${end.repeat(40_000)}[`, `- ${end.repeat(40_000)}[a]`]) {
                const started = Date.now();
                expect(definesReference(prose)).toBe(false);
                expect(Date.now() - started, JSON.stringify(end)).toBeLessThan(250);
            }
            // a definition that starts after any kind of line end is still found
            expect(definesReference(`Intro${end}[sale]: https://example.org/p.png`)).toBe(true);
            expect(definesReference(`Intro${end}  - [sale]: https://example.org/p.png`)).toBe(true);
        }
    });

    it("looks for a definition in linear time, whatever the words around the card hold", () => {
        for (const prose of [
            "[\n".repeat(7_000),
            "> ".repeat(7_000) + "[",
            "- ".repeat(7_000) + "x",
            "[a ".repeat(4_500),
        ]) {
            const built = buildReplyBlocks([{ text: prose }, { card: lampShortlist }]);
            expect(built.ok).toBe(true);
        }
    });

    it("takes a normal card with brackets and angle signs in its words, and the fixtures", () => {
        for (const good of [...oneOfEachKind, lampShortlistAr]) {
            const { body, blocks } = reply(good);
            expect(parseReplyBlocks(body, blocks as unknown as ReplyBlocks).dropped).toEqual([]);
        }
    });

    it("does not stall on a long run of openers with nothing closing them (no quadratic search)", () => {
        for (const bad of [
            "[".repeat(24_000),
            "<a".repeat(12_000),
            `![${"x".repeat(24_000)}`,
            `<${"a".repeat(24_000)}`,
        ]) {
            const started = Date.now();
            expect(() => readText(bad, MAX_TITLE_CHARS)).toThrow("too_long");
            expect(Date.now() - started).toBeLessThan(500);
        }
        // Inside the byte cap too, the worst case is quick
        for (const worst of [
            "[".repeat(MAX_TITLE_CHARS * 4),
            "<a".repeat(MAX_TITLE_CHARS * 2),
            `![${"x".repeat(MAX_TITLE_CHARS * 3)}`,
        ]) {
            const started = Date.now();
            try {
                readText(worst, MAX_TITLE_CHARS);
            } catch {
                // refused is fine: only the time matters here
            }
            expect(Date.now() - started).toBeLessThan(500);
        }
    });

    it("still takes ordinary words: brackets, numbers, Persian and emoji with a joiner inside a word", () => {
        const code = (...points: number[]) => String.fromCodePoint(...points);
        for (const good of [
            "Lumo Fold Lamp [white]",
            "Lamp (2 pack) - 14.500 KWD",
            "A < B and C > D",
            `${code(0x0645, 0x06cc, 0x200c, 0x062e, 0x0648, 0x0627, 0x0647, 0x0645)}`,
            `${code(0x1f469, 0x200d, 0x1f4bb)} desk lamp`,
        ]) {
            const card = withChange((entry) => (firstItem(entry).title = good));
            const { body, blocks } = reply(card);
            expect(parseReplyBlocks(body, blocks as unknown as ReplyBlocks).dropped).toEqual([]);
        }
    });

    it("a card whose plain version is not exactly its segment's text", () => {
        dropsTo(lampShortlist, "text_mismatch", "1. Lumo Fold Lamp · https://elsewhere.example");
        dropsTo(lampShortlist, "text_mismatch", `${plainText(lampShortlist)} `);
    });

    it("a hostile property name is just an unknown field", () => {
        const card = JSON.parse(`{"kind":"feature","title":"x","__proto__":{"polluted":true}}`) as unknown;
        dropsTo(card, "unknown_field", "x");
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
});

describe("parseReplyBlocks: when the field as a whole is uncertain, the body shows as text", () => {
    const { body, blocks } = reply(lampShortlist);
    const asText = (read: ReturnType<typeof parseReplyBlocks>, reason: string, shown = body) => {
        expect(read.hasCards).toBe(false);
        expect(read.segments).toEqual([{ text: shown }]);
        expect(read.dropped).toEqual([reason]);
    };

    it("segments that do not make the body exactly", () => {
        asText(parseReplyBlocks(`${body}!`, blocks), "segment_mismatch", `${body}!`);
        asText(
            parseReplyBlocks(body.replace("Three", "Four"), blocks),
            "segment_mismatch",
            body.replace("Three", "Four")
        );
        const reordered = clone(blocks) as ReplyBlocks;
        reordered.segments.reverse();
        asText(parseReplyBlocks(body, reordered), "segment_mismatch");
        const missing = clone(blocks) as ReplyBlocks;
        missing.segments.pop();
        asText(parseReplyBlocks(body, missing), "segment_mismatch");
    });

    it("another version, or no version", () => {
        asText(parseReplyBlocks(body, { ...blocks, v: 2 }), "blocks_version");
        asText(parseReplyBlocks(body, { ...blocks, v: "1" }), "blocks_version");
        asText(parseReplyBlocks(body, { segments: blocks.segments }), "blocks_shape");
    });

    it("an unknown key, a field that is not an object, segments that are not a list", () => {
        asText(parseReplyBlocks(body, { ...blocks, extra: 1 }), "blocks_shape");
        asText(parseReplyBlocks(body, "cards"), "blocks_shape");
        asText(parseReplyBlocks(body, null), "blocks_shape");
        asText(parseReplyBlocks(body, [blocks]), "blocks_shape");
        asText(parseReplyBlocks(body, { v: 1, segments: {} }), "blocks_shape");
        asText(parseReplyBlocks(body, { v: 1, segments: [] }), "blocks_shape");
    });

    it("a segment that is not words, or has another key", () => {
        asText(parseReplyBlocks(body, { v: 1, segments: [{ text: 5 }] }), "blocks_shape");
        asText(parseReplyBlocks(body, { v: 1, segments: ["x"] }), "blocks_shape");
        asText(parseReplyBlocks(body, { v: 1, segments: [{ text: body, html: "<b>" }] }), "blocks_shape");
    });

    it("too big, too deep, too many values", () => {
        const huge = clone(blocks) as ReplyBlocks;
        huge.segments[0].text = "x".repeat(MAX_BLOCKS_BYTES);
        const hugeBody = huge.segments.map((segment) => segment.text).join("");
        asText(parseReplyBlocks(hugeBody, huge), "blocks_too_big", hugeBody);
        let deep: unknown = "x";
        for (let level = 0; level < 100_000; level++) deep = { a: deep };
        asText(parseReplyBlocks(body, { v: 1, segments: deep }), "blocks_too_deep");
        const wide = { v: 1, segments: [{ text: body }], pad: Array.from({ length: 5000 }, () => 1) };
        asText(parseReplyBlocks(body, wide), "blocks_too_big");
    });

    it("a body that is not a string draws nothing", () => {
        expect(parseReplyBlocks(undefined, blocks)).toEqual({
            segments: [],
            hasCards: false,
            dropped: ["blocks_no_body"],
        });
    });
});

describe("parseReplyBlocks: caps that only take things away", () => {
    it("draws ten cards and leaves the rest as text", () => {
        const pieces = Array.from({ length: MAX_CARDS_PER_REPLY + 2 }, (_, index) => ({
            card: { kind: "feature", title: `Place ${index}` } as ReplyCard,
        }));
        const built = buildReplyBlocks([{ text: "Here you go." }, ...pieces]);
        expect(built.ok).toBe(false);
        // The builder refuses to send what the game would not draw, so the words go out as ordinary text
        const segments: { text: string; card?: unknown }[] = [];
        for (const piece of pieces) {
            segments.push({ text: plainText(piece.card), card: piece.card }, { text: "\n" });
        }
        const body = segments.map((segment) => segment.text).join("");
        const read = parseReplyBlocks(body, { v: 1, segments });
        expect(read.segments.filter((segment) => segment.card)).toHaveLength(MAX_CARDS_PER_REPLY);
        expect(read.dropped).toEqual(["cards_over_cap"]);
        expect(read.segments.map((segment) => segment.text).join("")).toBe(body);
    });

    it("keeps the words and drops only the pictures over the cap", () => {
        const make = (count: number): ReplyCard => ({
            kind: "shortlist",
            items: Array.from({ length: count }, (_, index) => ({
                title: `Lamp ${index}`,
                picture: { source: "page" as const, media: `pic-${index}` },
            })),
        });
        const cards = [make(MAX_ITEMS_PER_CARD), make(4)];
        const segments = cards.flatMap((card) => [{ text: plainText(card), card }, { text: "\n\n" }]);
        const body = segments.map((segment) => segment.text).join("");
        const read = parseReplyBlocks(body, { v: 1, segments });
        const drawn = read.segments.filter((segment) => segment.card).map((segment) => segment.card as ReplyCard);
        expect(drawn).toHaveLength(2);
        expect(drawn.flatMap((card) => picturesOf(card))).toHaveLength(MAX_PICTURES_PER_REPLY);
        expect(picturesOf(drawn[1])).toHaveLength(0);
        expect(plainText(drawn[1])).toBe(plainText(cards[1]));
    });
});

describe("buildReplyBlocks", () => {
    it("writes the body and the field from the same pieces, and reads back clean", () => {
        const built = buildReplyBlocks([
            { text: "Three warm lamps that fit a small desk." },
            { card: lampShortlist },
            { text: "Want me to compare them?" },
        ]);
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        const read = parseReplyBlocks(built.reply.body, built.reply.blocks);
        expect(read.dropped).toEqual([]);
        expect(read.segments.map((segment) => Boolean(segment.card))).toEqual([false, true, false]);
        expect(built.reply.body).toBe(
            `Three warm lamps that fit a small desk.\n\n${plainText(lampShortlist)}\n\nWant me to compare them?`
        );
    });

    it("keeps paragraph breaks between two cards and two texts", () => {
        const built = buildReplyBlocks([
            { text: "A" },
            { text: "B" },
            { card: oneOfEachKind[5] },
            { card: oneOfEachKind[7] },
        ]);
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(built.reply.body).toBe(`A\n\nB\n\n${plainText(oneOfEachKind[5])}\n\n${plainText(oneOfEachKind[7])}`);
        expect(parseReplyBlocks(built.reply.body, built.reply.blocks).segments.filter((s) => s.card)).toHaveLength(2);
    });

    it("builds nothing when a card would be dropped", () => {
        const bad = { kind: "feature", title: "x", link: "http://nope.example" } as unknown as ReplyCard;
        const built = buildReplyBlocks([{ text: "Hi" }, { card: bad }]);
        expect(built).toEqual({ ok: false, reasons: ["card_dropped:bad_link"] });
    });
});
