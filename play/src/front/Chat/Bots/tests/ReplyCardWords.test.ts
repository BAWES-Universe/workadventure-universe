import { describe, expect, it } from "vitest";
import {
    cutEnd,
    cutStart,
    shownSite,
    shownTitle,
    SHOWN_SITE_CHARS,
    SHOWN_TITLE_CHARS,
} from "../ReplyCards/replyCardWords";
import { isOwnServerMedia, serverOfAccount } from "../ReplyCards/mediaReference";

describe("what a card shows is what a tap sends", () => {
    it("cuts the end of a long title with an ellipsis, and leaves a short one whole", () => {
        expect(cutEnd("Lumo Fold Lamp", 56)).toBe("Lumo Fold Lamp");
        const cut = cutEnd("x".repeat(150), SHOWN_TITLE_CHARS);
        expect(Array.from(cut)).toHaveLength(SHOWN_TITLE_CHARS);
        expect(cut.endsWith("…")).toBe(true);
        expect(shownTitle({ title: "y".repeat(150) })).toHaveLength(SHOWN_TITLE_CHARS);
    });

    it("never splits an emoji or an Arabic letter with its marks", () => {
        const family = "👨‍👩‍👧";
        const cut = cutEnd(`${family.repeat(60)}`, 10);
        expect(cut).toBe(`${family.repeat(9)}…`);
        const arabic = "أَ".repeat(80);
        expect(cutEnd(arabic, 20)).toBe(`${"أَ".repeat(19)}…`);
    });

    it("cuts the START of a long site, so the end (the real domain) always shows", () => {
        expect(shownSite("lumo-store.example")).toBe("lumo-store.example");
        const site = "amazon.com.lumo-deals-and-more-offers.example";
        const shown = shownSite(site);
        expect(Array.from(shown)).toHaveLength(SHOWN_SITE_CHARS);
        expect(shown.startsWith("…")).toBe(true);
        expect(site.endsWith(shown.slice(1))).toBe(true);
        expect(cutStart("abcdef", 4)).toBe("…def");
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
