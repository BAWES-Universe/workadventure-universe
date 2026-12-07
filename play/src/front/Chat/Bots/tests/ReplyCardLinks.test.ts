import { describe, expect, it } from "vitest";
import { buildReplyBlocks, parseReplyBlocks, type ShortlistCard } from "@workadventure/shared-utils/src/ReplyCards";
import { lampShortlist as lampFixture } from "@workadventure/shared-utils/src/ReplyCards/fixtures";

const lampShortlist = lampFixture as ShortlistCard;
import { firstLinkIsInACard } from "../ReplyCards/replyCardLinks";

function segmentsOf(pieces: Array<{ text: string } | { card: typeof lampShortlist }>) {
    const built = buildReplyBlocks(pieces);
    if (!built.ok) throw new Error("does not build");
    return parseReplyBlocks(built.reply.body, built.reply.blocks).segments;
}

describe("firstLinkIsInACard", () => {
    it("is true when the first link of the reply is a card's own, so its preview would only repeat it", () => {
        expect(firstLinkIsInACard(segmentsOf([{ text: "Three warm lamps." }, { card: lampShortlist }]))).toBe(true);
    });

    it("is false when the first link is in the words before the card, which keeps its preview", () => {
        expect(
            firstLinkIsInACard(
                segmentsOf([{ text: "See https://guide.example/lamps first." }, { card: lampShortlist }])
            )
        ).toBe(false);
    });

    it("is false when the first link is a domain in the card's title or a caption, which cannot be opened (the preview stays)", () => {
        const titled = { ...lampShortlist, title: "Lamps at shop.com" };
        expect(firstLinkIsInACard(segmentsOf([{ card: titled }]))).toBe(false);
        const captioned = {
            ...lampShortlist,
            items: lampShortlist.items.map((item, index) =>
                index === 0 ? { ...item, caption: "Seen on shop.com" } : item
            ),
        };
        expect(firstLinkIsInACard(segmentsOf([{ card: captioned }]))).toBe(false);
    });

    it("is false when nothing has a link", () => {
        expect(firstLinkIsInACard(parseReplyBlocks("Hello.", undefined).segments)).toBe(false);
    });
});
