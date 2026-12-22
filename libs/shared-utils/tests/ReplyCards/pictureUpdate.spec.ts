import { describe, expect, it } from "vitest";
import {
    buildReplyBlocks,
    onlyAddsPictures,
    parseReplyBlocks,
    type ParsedReply,
    type ReplyCard,
} from "../../src/ReplyCards";
import { lampShortlist } from "../../src/ReplyCards/fixtures";

function read(card: ReplyCard): ParsedReply {
    const built = buildReplyBlocks([{ text: "Three warm lamps." }, { card }, { text: "Compare them?" }]);
    if (!built.ok) throw new Error("does not build");
    return parseReplyBlocks(built.reply.body, built.reply.blocks);
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const withPicture = (card: ReplyCard, index: number, media: string): ReplyCard => {
    const copy = clone(card);
    if (copy.kind !== "shortlist") throw new Error("shortlist expected");
    copy.items[index].picture = { source: "page", media };
    return copy;
};

describe("a quiet picture update", () => {
    // The fixture without its pictures: nothing has been added yet
    const bare = (() => {
        const copy = clone(lampShortlist);
        if (copy.kind !== "shortlist") throw new Error("shortlist expected");
        for (const item of copy.items) delete item.picture;
        return copy as ReplyCard;
    })();

    it("may add pictures to items that had none", () => {
        const before = read(bare);
        const one = read(withPicture(bare, 0, "mxc://matrix.test/a"));
        const two = read(withPicture(withPicture(bare, 0, "mxc://matrix.test/a"), 2, "mxc://matrix.test/c"));
        expect(onlyAddsPictures(before, one)).toBe(true);
        expect(onlyAddsPictures(before, two)).toBe(true);
        expect(onlyAddsPictures(one, two)).toBe(true);
        expect(onlyAddsPictures(before, before)).toBe(true);
    });

    it("never replaces or removes a picture that was there", () => {
        const first = read(withPicture(bare, 0, "mxc://matrix.test/a"));
        expect(onlyAddsPictures(first, read(withPicture(bare, 0, "mxc://matrix.test/other")))).toBe(false);
        expect(onlyAddsPictures(first, read(bare))).toBe(false);
    });

    it("never changes a word, a link, a price, the order or the number of items", () => {
        const before = read(bare);
        const edit = (change: (card: ReplyCard & { kind: "shortlist" }) => void): ParsedReply => {
            const card = clone(bare) as ReplyCard & { kind: "shortlist" };
            change(card);
            return read(card);
        };
        expect(
            onlyAddsPictures(
                before,
                edit((card) => (card.items[0].price = "KWD 1.000"))
            )
        ).toBe(false);
        expect(
            onlyAddsPictures(
                before,
                edit((card) => (card.items[0].link = "https://evil.example/x"))
            )
        ).toBe(false);
        expect(
            onlyAddsPictures(
                before,
                edit((card) => card.items.reverse())
            )
        ).toBe(false);
        expect(
            onlyAddsPictures(
                before,
                edit((card) => card.items.pop())
            )
        ).toBe(false);
    });

    it("needs cards on both sides, and the same words around them", () => {
        const before = read(bare);
        const textOnly: ParsedReply = { segments: [{ text: "x" }], hasCards: false, dropped: [] };
        expect(onlyAddsPictures(before, textOnly)).toBe(false);
        expect(onlyAddsPictures(textOnly, before)).toBe(false);
        const otherWords = clone(before);
        otherWords.segments[0].text = "Other words.";
        expect(onlyAddsPictures(before, otherWords)).toBe(false);
    });

    it("never changes the card's title or its compare flag, and a card that is not a shortlist must stay exactly as it was", () => {
        const before = read(bare);
        const retitled = clone(bare) as ReplyCard & { kind: "shortlist" };
        retitled.title = "Other lamps";
        expect(onlyAddsPictures(before, read(retitled))).toBe(false);
        const flipped = clone(bare) as ReplyCard & { kind: "shortlist" };
        if (flipped.compare) delete flipped.compare;
        else flipped.compare = true;
        expect(onlyAddsPictures(before, read(flipped))).toBe(false);
        const facts = read({ kind: "facts", title: "Lamp", facts: [{ label: "Size", value: "20 cm" }] } as ReplyCard);
        const factsOther = read({
            kind: "facts",
            title: "Lamp",
            facts: [{ label: "Size", value: "21 cm" }],
        } as ReplyCard);
        expect(onlyAddsPictures(facts, facts)).toBe(true);
        expect(onlyAddsPictures(facts, factsOther)).toBe(false);
    });

    it("may add a picture to a second card of the same reply, and nothing else about it", () => {
        const two = (second: ReplyCard): ParsedReply => {
            const built = buildReplyBlocks([{ text: "A." }, { card: bare }, { card: second }]);
            if (!built.ok) throw new Error("does not build");
            return parseReplyBlocks(built.reply.body, built.reply.blocks);
        };
        const base = two(bare);
        expect(onlyAddsPictures(base, two(withPicture(bare, 1, "mxc://matrix.test/b")))).toBe(true);
        const changed = clone(bare) as ReplyCard & { kind: "shortlist" };
        changed.items[1].title = "Changed";
        expect(onlyAddsPictures(base, two(changed))).toBe(false);
    });
});
