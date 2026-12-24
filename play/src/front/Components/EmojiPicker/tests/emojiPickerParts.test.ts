import { beforeEach, describe, expect, it } from "vitest";
import { fromRows, searchEmojis, withTone, type EmojiRow } from "../emojiData";
import rows from "../emojiData.json";
import { emojiNeighbour, layoutEmojiList, rowsBetween, sectionAt } from "../emojiLayout";
import { frequentEmojis, recordUse } from "../emojiUsage";

const all = fromRows(rows as unknown as EmojiRow[], { version: Infinity, joins: () => true });
const chars = (query: string) => searchEmojis(all, query).map((emoji) => emoji.char);

describe("emoji search", () => {
    it("puts a name typed in full first, with or without colons", () => {
        expect(chars("poop")[0]).toBe("💩");
        expect(chars(":hankey:")[0]).toBe("💩");
        expect(chars("joy")[0]).toBe("😂");
    });

    it("finds by the words of the English name, in any order", () => {
        expect(chars("face tears joy")).toContain("😂");
        expect(chars("thumbs up")[0]).toBe("👍");
    });

    it("finds by an old-style smiley and finds nothing for nonsense", () => {
        expect(chars(":)").length).toBeGreaterThan(0);
        expect(chars("qqqqzz")).toEqual([]);
        expect(chars("   ")).toEqual([]);
    });
});

describe("emoji the device can draw", () => {
    it("leaves out newer releases and joined emoji the font shows in pieces", () => {
        const old = fromRows(rows as unknown as EmojiRow[], {
            version: 13,
            joins: (emoji) => !emoji.includes("\u200D"),
        });
        expect(old.some((emoji) => emoji.char === "🫠")).toBe(false);
        expect(old.some((emoji) => emoji.char.includes("\u200D"))).toBe(false);
        expect(old.some((emoji) => emoji.char === "😀")).toBe(true);
    });

    it("gives the chosen skin tone to emoji that have one", () => {
        const wave = all.find((emoji) => emoji.char === "👋")!;
        const grin = all.find((emoji) => emoji.char === "😀")!;
        expect(withTone(wave, 3)).toBe("👋🏽");
        expect(withTone(wave, 0)).toBe("👋");
        expect(withTone(grin, 3)).toBe("😀");
    });
});

describe("emoji list layout", () => {
    const sections = [
        { id: "a", title: "A", emojis: all.slice(0, 5) },
        { id: "b", title: "B", emojis: all.slice(5, 8) },
    ];
    const layout = layoutEmojiList(sections, 4, 40);

    it("places headings and rows, and knows which are in view", () => {
        expect(layout.tops).toEqual([0, 116]);
        expect(layout.rows.map((row) => row.kind)).toEqual(["heading", "emojis", "emojis", "heading", "emojis"]);
        expect(layout.height).toBe(192);
        expect(rowsBetween(layout.rows, 0, 40)).toEqual([0, 2]);
        expect(rowsBetween(layout.rows, 116, 200)).toEqual([3, 5]);
        expect(sectionAt(layout.tops, 0)).toBe(0);
        expect(sectionAt(layout.tops, 116)).toBe(1);
    });

    it("moves between emoji with the arrow keys, over row ends and section headings", () => {
        const from = (line: number, column: number, move: Parameters<typeof emojiNeighbour>[2]) =>
            emojiNeighbour(layout.lines, { line, column }, move);
        expect(from(0, 3, "right")).toEqual({ line: 1, column: 0 });
        expect(from(1, 0, "left")).toEqual({ line: 0, column: 3 });
        expect(from(0, 2, "down")).toEqual({ line: 1, column: 0 });
        expect(from(1, 0, "down")).toEqual({ line: 2, column: 0 });
        expect(from(0, 1, "up")).toBe("search");
        expect(from(2, 2, "right")).toBeUndefined();
    });
});

describe("often used emoji", () => {
    beforeEach(() => localStorage.clear());

    it("shows the person's own picks first, then common ones", () => {
        expect(frequentEmojis(all, 3).map((emoji) => emoji.char)).toEqual(["👍", "❤️", "😂"]);
        recordUse("💩");
        recordUse("💩");
        recordUse("🔥");
        expect(frequentEmojis(all, 3).map((emoji) => emoji.char)).toEqual(["💩", "🔥", "👍"]);
    });
});
