import { describe, expect, it } from "vitest";
import {
    CARD_PICTURES_EVENT,
    MAX_PICTURES_PER_REPLY,
    applyCardPictures,
    buildCardPictures,
    buildReplyBlocks,
    parseReplyBlocks,
    picturesBetween,
    plainText,
    type CardPictureEntry,
    type ReplyCard,
} from "../../src/ReplyCards";
import { lampShortlist } from "../../src/ReplyCards/fixtures";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The shortlist of the fixture without any picture: what a reply looks like when it first goes out. */
const bare = (() => {
    const copy = clone(lampShortlist);
    if (copy.kind !== "shortlist") throw new Error("shortlist expected");
    for (const item of copy.items) delete item.picture;
    return copy as ReplyCard;
})();

function reply(card: ReplyCard = bare) {
    const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card }, { text: "Compare them?" }]);
    if (!built.ok) throw new Error("does not build");
    return built.reply;
}
const entry = (item: number, media = `mxc://matrix.test/pic${item}`, segment = 1): CardPictureEntry => ({
    segment,
    item,
    picture: { source: "page", media },
});
const update = (...entries: CardPictureEntry[]) => buildCardPictures("$words", entries);
const picturesOfReply = (read: ReturnType<typeof applyCardPictures>) => {
    const card = read?.segments.find((segment) => segment.card)?.card;
    return card?.kind === "shortlist" ? card.items.map((item) => item.picture?.media) : [];
};

describe("the pictures event (no words, only picture references for a reply that already went out)", () => {
    it("is a type of its own, not a message, and points at the reply by reference", () => {
        expect(CARD_PICTURES_EVENT).toBe("app.universe.card_pictures");
        expect(CARD_PICTURES_EVENT).not.toMatch(/^m\.room\.message/);
        const content = update(entry(0));
        expect(content["m.relates_to"]).toEqual({ rel_type: "m.reference", event_id: "$words" });
        // No words anywhere in it: no body, no message type, no blocks
        expect(content).not.toHaveProperty("body");
        expect(content).not.toHaveProperty("msgtype");
        expect(content).not.toHaveProperty("universe.blocks");
        expect(JSON.stringify(content)).not.toContain("lamp");
    });

    it("gives pictures to items that had none, and nothing else of the reply changes", () => {
        const { body, blocks } = reply();
        const read = applyCardPictures(body, blocks, update(entry(0), entry(2)));
        expect(picturesOfReply(read)).toEqual(["mxc://matrix.test/pic0", undefined, "mxc://matrix.test/pic2"]);
        // The words are the same to the letter: the pictures came without a word
        expect(read?.segments.map((segment) => segment.text).join("")).toBe(body);
        const before = parseReplyBlocks(body, blocks);
        expect(read?.segments.map((segment) => segment.text)).toEqual(before.segments.map((segment) => segment.text));
        // The reply's own content is never touched
        expect(JSON.stringify(blocks)).not.toContain("mxc://");
    });

    it("hands back what the bot server found as entries, and that is what the reader accepts", () => {
        const { body, blocks } = reply();
        const found = clone(blocks);
        const card = found.segments[1].card;
        if (card?.kind !== "shortlist") throw new Error("shortlist expected");
        card.items[1].picture = { source: "page", media: "mxc://matrix.test/found" };
        const entries = picturesBetween(blocks, found);
        expect(entries).toEqual([entry(1, "mxc://matrix.test/found")]);
        expect(picturesOfReply(applyCardPictures(body, blocks, update(...entries)))).toEqual([
            undefined,
            "mxc://matrix.test/found",
            undefined,
        ]);
    });

    it("refuses an update that is not exactly that", () => {
        const { body, blocks } = reply();
        const bad: unknown[] = [
            null,
            "x",
            [],
            {},
            { ...update(entry(0)), v: 2 },
            { ...update(entry(0)), pictures: [] },
            { ...update(entry(0)), pictures: "x" },
            update(),
            update(entry(0), entry(0, "mxc://matrix.test/again")),
            update(entry(7)),
            update(entry(-1)),
            update(entry(0.5)),
            // an index written as text still reaches an array element in JavaScript: it is refused
            update({
                segment: "1",
                item: 0,
                picture: { source: "page", media: "mxc://matrix.test/a" },
            } as unknown as CardPictureEntry),
            update({
                segment: 1,
                item: "0",
                picture: { source: "page", media: "mxc://matrix.test/a" },
            } as unknown as CardPictureEntry),
            update(entry(0, "mxc://matrix.test/a", 9)),
            // a segment that is only words, not a card
            update(entry(0, "mxc://matrix.test/a", 0)),
            // anything that is not a picture reference
            update({ segment: 1, item: 0, picture: { source: "page", media: "https://shop.example/p.jpg" } }),
            update({ segment: 1, item: 0, picture: { source: "page" } } as unknown as CardPictureEntry),
            update({
                segment: 1,
                item: 0,
                picture: { source: "evil", media: "mxc://matrix.test/a" },
            } as unknown as CardPictureEntry),
            // a word smuggled in next to the picture
            update({ ...entry(0), title: "Changed" } as unknown as CardPictureEntry),
            update({
                segment: 1,
                item: 0,
                picture: { source: "page", media: "mxc://matrix.test/a", alt: "words" },
            } as unknown as CardPictureEntry),
        ];
        for (const content of bad) expect(applyCardPictures(body, blocks, content)).toBeUndefined();
    });

    it("gives a compare's columns their pictures the same way, and a column that has one keeps it", () => {
        const { body, blocks } = reply(oneCompare());
        const read = applyCardPictures(body, blocks, update(entry(1)));
        const card = read?.segments.find((segment) => segment.card)?.card;
        expect(card?.kind === "compare" && card.columns.map((column) => column.picture?.media)).toEqual([
            undefined,
            "mxc://matrix.test/pic1",
        ]);
        expect(read?.segments.map((segment) => segment.text).join("")).toBe(body);
        // What the bot server found is exactly those entries
        const found = clone(blocks);
        const compare = found.segments[1].card;
        if (compare?.kind !== "compare") throw new Error("compare expected");
        compare.columns[0].picture = { source: "page", media: "mxc://matrix.test/found" };
        expect(picturesBetween(blocks, found)).toEqual([entry(0, "mxc://matrix.test/found")]);
        // No third column, and no second picture for one column
        expect(applyCardPictures(body, blocks, update(entry(2)))).toBeUndefined();
        expect(applyCardPictures(body, blocks, update(entry(0), entry(0, "mxc://matrix.test/other")))).toBeUndefined();
    });

    it("never replaces a picture that is there, and takes nothing for a card that has no places for pictures", () => {
        const withOne = reply(lampShortlist);
        // the fixture's items already have pictures: no item is free
        expect(applyCardPictures(withOne.body, withOne.blocks, update(entry(0)))).toBeUndefined();
        const facts = buildReplyBlocks([
            { text: "x" },
            { card: { kind: "facts", facts: [{ label: "Seat", value: "23A" }] } },
        ]);
        if (!facts.ok) throw new Error("does not build");
        expect(applyCardPictures(facts.reply.body, facts.reply.blocks, update(entry(0)))).toBeUndefined();
        // a message with no cards
        expect(applyCardPictures("just words", undefined, update(entry(0)))).toBeUndefined();
        expect(
            applyCardPictures("just words", { v: 1, segments: [{ text: "just words" }] }, update(entry(0)))
        ).toBeUndefined();
    });

    it("refuses pictures that would go past the reply's picture cap, instead of dropping some in silence", () => {
        // A first card whose five items already have pictures, a second with five bare items: ten items, a cap of eight pictures
        const withPictures = clone(lampShortlist);
        const five = (card: ReplyCard, prefix: string): ReplyCard => {
            if (card.kind !== "shortlist") throw new Error("shortlist expected");
            const items = Array.from({ length: 5 }, (_, index) => ({
                ...card.items[index % card.items.length],
                title: `${prefix} ${index}`,
            }));
            return { ...card, items };
        };
        const full = five(withPictures, "Full");
        if (full.kind !== "shortlist") throw new Error("shortlist expected");
        full.items.forEach(
            (item, index) => (item.picture = { source: "page", media: `mxc://matrix.test/own${index}` })
        );
        const built = buildReplyBlocks([{ card: full }, { text: "and" }, { card: five(bare, "Bare") }]);
        if (!built.ok) throw new Error("does not build");
        const read = parseReplyBlocks(built.reply.body, built.reply.blocks);
        expect(read.hasCards).toBe(true);
        const some = (count: number) =>
            Array.from({ length: count }, (_, item) => entry(item, `mxc://matrix.test/b${item}`, 2));
        // five are there: three more reach the cap of eight, four go past it
        expect(MAX_PICTURES_PER_REPLY).toBe(8);
        expect(applyCardPictures(built.reply.body, built.reply.blocks, update(...some(3)))).toBeDefined();
        expect(applyCardPictures(built.reply.body, built.reply.blocks, update(...some(4)))).toBeUndefined();
    });

    it("refuses an event that carries anything besides the version, the pictures and the pointer (no word can ride along)", () => {
        const { body, blocks } = reply();
        for (const extra of [
            { body: "other words" },
            { msgtype: "m.text" },
            { "universe.blocks": blocks },
            { "m.new_content": { body: "x" } },
            { text: "x" },
        ]) {
            expect(applyCardPictures(body, blocks, { ...update(entry(0)), ...extra })).toBeUndefined();
        }
        // The same event without the extra key is accepted
        expect(picturesOfReply(applyCardPictures(body, blocks, update(entry(0))))).toEqual([
            "mxc://matrix.test/pic0",
            undefined,
            undefined,
        ]);
    });

    it("turns away an event with more entries than a reply may hold before it reads any of them (the work is bounded)", () => {
        // Two cards of five bare items: ten items, so nine distinct entries are possible to write
        const five = (prefix: string): ReplyCard => {
            if (bare.kind !== "shortlist") throw new Error("shortlist expected");
            const items = Array.from({ length: 5 }, (_, index) => ({
                ...bare.items[index % bare.items.length],
                title: `${prefix} ${index}`,
            }));
            return { ...bare, items };
        };
        const built = buildReplyBlocks([{ card: five("A") }, { text: "and" }, { card: five("B") }]);
        if (!built.ok) throw new Error("does not build");
        const { body, blocks } = built.reply;
        const entries = [
            ...[0, 1, 2, 3, 4].map((item) => entry(item, `mxc://matrix.test/a${item}`, 0)),
            ...[0, 1, 2].map((item) => entry(item, `mxc://matrix.test/b${item}`, 2)),
        ];
        // eight entries are fine
        expect(applyCardPictures(body, blocks, update(...entries))).toBeDefined();
        // a ninth is refused, and it is never read: reading it would show here
        let read = false;
        const ninth = {
            segment: 2,
            get item() {
                read = true;
                return 3;
            },
            picture: { source: "page", media: "mxc://matrix.test/b3" },
        };
        expect(
            applyCardPictures(body, blocks, { ...update(...entries), pictures: [...entries, ninth] })
        ).toBeUndefined();
        expect(read).toBe(false);
    });

    it("refuses an entry for an item that already has a picture, with the same picture or another, and two entries for one item", () => {
        const half = clone(bare);
        if (half.kind !== "shortlist") throw new Error("shortlist expected");
        half.items[0].picture = { source: "page", media: "mxc://matrix.test/own" };
        const { body, blocks } = reply(half);
        expect(applyCardPictures(body, blocks, update(entry(0, "mxc://matrix.test/own")))).toBeUndefined();
        expect(applyCardPictures(body, blocks, update(entry(0, "mxc://matrix.test/other")))).toBeUndefined();
        // the same replacement next to a good entry does not make it good
        expect(applyCardPictures(body, blocks, update(entry(0, "mxc://matrix.test/other"), entry(1)))).toBeUndefined();
        expect(applyCardPictures(body, blocks, update(entry(1)))).toBeDefined();
        const fresh = reply();
        expect(
            applyCardPictures(fresh.body, fresh.blocks, update(entry(0), entry(0, "mxc://matrix.test/again")))
        ).toBeUndefined();
        expect(
            applyCardPictures(
                fresh.body,
                fresh.blocks,
                update(entry(0, "mxc://matrix.test/a"), entry(0, "mxc://matrix.test/a"))
            )
        ).toBeUndefined();
    });

    it.each([
        ["a card with no list of items", { kind: "shortlist", title: "Odd" }],
        ["a card whose items are not a list", { kind: "shortlist", title: "Odd", items: "lamps" }],
        ["a card whose item is a number", { kind: "shortlist", title: "Odd", items: [7, 8] }],
        ["a card whose item is nothing", { kind: "shortlist", title: "Odd", items: [null, null] }],
    ])("turns away an entry for %s that the parser dropped, without throwing", (_name, odd) => {
        const made = reply();
        const raw = clone(made.blocks) as unknown as { segments: Array<{ text?: string; card?: unknown }> };
        // the odd card stands for the words " Odd" at the end of the reply
        raw.segments.push({ text: " Odd", card: odd });
        const body = `${made.body} Odd`;
        // the parser turns the odd card back into words, so the reply still reads as a reply with cards
        const read = parseReplyBlocks(body, raw);
        expect(read.hasCards).toBe(true);
        expect(read.dropped.some((reason) => reason.startsWith("card_dropped"))).toBe(true);
        const target = raw.segments.length - 1;
        expect(() => applyCardPictures(body, raw, update(entry(0, "mxc://matrix.test/x", target)))).not.toThrow();
        expect(applyCardPictures(body, raw, update(entry(0, "mxc://matrix.test/x", target)))).toBeUndefined();
        // the real card of the same reply still takes its picture
        expect(applyCardPictures(body, raw, update(entry(0)))).toBeDefined();
    });

    it("reads a reply whose words were changed as another reply: the body it is applied to is the message's own", () => {
        const { body, blocks } = reply();
        expect(applyCardPictures(`${body}!`, blocks, update(entry(0)))).toBeUndefined();
        expect(plainText(bare)).toContain("Lamp");
    });
});

function oneCompare(): ReplyCard {
    return {
        kind: "compare",
        title: "Two lamps",
        columns: [{ title: "A" }, { title: "B" }],
        rows: [{ label: "Price", values: ["1", "2"] }],
    } as unknown as ReplyCard;
}
