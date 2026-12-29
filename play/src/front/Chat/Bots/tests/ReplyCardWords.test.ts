import { describe, expect, it } from "vitest";
import { compareWords, pickWords, shownSource, shownTitle, siteOfLink } from "../ReplyCards/replyCardWords";
import { isOwnServerMedia, serverOfAccount } from "../ReplyCards/mediaReference";

const say = {
    pick: ({ title }: { title: string }) => `I prefer the ${title}.`,
    pickFrom: ({ title, source }: { title: string; source: string }) => `I prefer the ${title} from ${source}.`,
    compare: ({ titles }: { titles: string }) => `Compare the ${titles}.`,
};

describe("what a card shows is what a tap sends", () => {
    it("cuts nothing: the full title and shop are shown and sent", () => {
        const title = "y".repeat(150);
        const source = "s".repeat(72);
        expect(shownTitle({ title })).toBe(title);
        expect(shownSource({ title, source })).toBe(source);
        expect(pickWords({ title, source }, say)).toBe(`I prefer the ${title} from ${source}.`);
        expect(pickWords({ title: "Lumo" }, say)).toBe("I prefer the Lumo.");
        // A shop named as a site goes without a preview, and opens the same address
        expect(pickWords({ title: "Lumo", source: "Amazon.com" }, say)).toBe(
            "I prefer the Lumo from <https://Amazon.com>."
        );
    });

    it("an emoji or an Arabic name with marks goes through whole", () => {
        const family = "👨‍👩‍👧";
        expect(shownTitle({ title: family.repeat(60) })).toBe(family.repeat(60));
        const arabic = "أَ".repeat(80);
        expect(shownTitle({ title: arabic })).toBe(arabic);
    });

    it("compare names every item whole", () => {
        const card = { kind: "shortlist" as const, items: [{ title: "A" }, { title: "B" }, { title: "C" }] };
        expect(compareWords(card, say, "en-US")).toBe("Compare the A, B, and C.");
    });

    it("the site is the real host of an https link only, never cut", () => {
        expect(siteOfLink("https://www.lumo-store.example/fold")).toBe("lumo-store.example");
        const long = "amazon.com.lumo-deals-and-more-offers.example";
        expect(siteOfLink(`https://${long}/p`)).toBe(long);
        expect(siteOfLink("http://lumo-store.example")).toBeUndefined();
        expect(siteOfLink("javascript:alert(1)")).toBeUndefined();
        expect(siteOfLink(undefined)).toBeUndefined();
    });
});

describe("a card's picture reference", () => {
    it("is read only on this account's own chat server", () => {
        expect(serverOfAccount("@me:matrix.test")).toBe("matrix.test");
        expect(serverOfAccount("@me:chat.example.com:8448")).toBe("chat.example.com:8448");
        expect(serverOfAccount(null)).toBeUndefined();
        expect(serverOfAccount("nope")).toBeUndefined();
        expect(isOwnServerMedia("mxc://matrix.test/abc123", "@me:matrix.test")).toBe(true);
        expect(isOwnServerMedia("mxc://MATRIX.test/abc123", "@me:matrix.test")).toBe(true);
        expect(isOwnServerMedia("mxc://other.example/abc123", "@me:matrix.test")).toBe(false);
        expect(isOwnServerMedia("mxc://matrix.test.evil.example/abc", "@me:matrix.test")).toBe(false);
        expect(isOwnServerMedia("mxc://matrix.test/a/b", "@me:matrix.test")).toBe(false);
        expect(isOwnServerMedia("https://matrix.test/abc", "@me:matrix.test")).toBe(false);
        expect(isOwnServerMedia(undefined, "@me:matrix.test")).toBe(false);
        expect(isOwnServerMedia("mxc://matrix.test/abc", null)).toBe(false);
    });
});
