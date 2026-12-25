import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fromRows, searchEmojis, withTone, type EmojiRow } from "../emojiData";
import rows from "../emojiData.json";
import { emojiNeighbour, layoutEmojiList, rowsBetween, sectionAt } from "../emojiLayout";
import { frequentEmojis, importOldChoices, recordUse } from "../emojiUsage";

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

    it("offers no skin tones the device can't draw, only the emoji itself", () => {
        const toned = (char: string, version: number) => {
            const list = fromRows(rows as unknown as EmojiRow[], { version, joins: () => true });
            return withTone(list.find((emoji) => emoji.char === char)!, 3);
        };
        expect(toned("👯", 16)).toBe("👯");
        expect(toned("👯", 17)).toBe("👯🏽");
        expect(toned("🤝", 13.1)).toBe("🤝");
        expect(toned("🤝", 14)).toBe("🤝🏽");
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

    it("keeps counting for the visit when storage will not take the counts", () => {
        const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("QuotaExceededError");
        });
        recordUse("🚀");
        recordUse("🚀");
        expect(frequentEmojis(all, 1)[0].char).toBe("🚀");

        full.mockRestore();
        recordUse("🚀");
        expect(JSON.parse(localStorage.getItem("emojiUses")!)).toEqual({ "🚀": 3 });
    });
});

/** Just enough of IndexedDB for the old picker's database: `state` says how opening it goes. */
function oldPickerDatabase(state: "there" | "missing" | "broken", favorites: Record<string, number> = {}) {
    const answer = (value: unknown) => {
        const asked: { result: unknown; onsuccess?: () => void } = { result: value };
        queueMicrotask(() => asked.onsuccess?.());
        return asked;
    };
    const database = {
        close: vi.fn(),
        transaction: () => ({
            objectStore: () => ({
                get: () => answer(undefined),
                getAllKeys: () => answer(Object.keys(favorites)),
                getAll: () => answer(Object.values(favorites)),
            }),
        }),
    };
    return {
        open: () => {
            const request: {
                result: unknown;
                transaction: { abort: () => void };
                onupgradeneeded?: () => void;
                onsuccess?: () => void;
                onerror?: (event: { preventDefault: () => void }) => void;
            } = { result: database, transaction: { abort: () => {} } };
            queueMicrotask(() => {
                if (state === "there") return request.onsuccess?.();
                if (state === "missing") request.onupgradeneeded?.();
                request.onerror?.({ preventDefault: () => {} });
            });
            return request;
        },
    };
}

describe("choices from the picker used before", () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => vi.unstubAllGlobals());
    const stored = () => JSON.parse(localStorage.getItem("emojiUses") ?? "{}") as Record<string, number>;
    const done = () => localStorage.getItem("emojiChoicesImported");

    it("are brought over, and a second run counts nothing twice", async () => {
        vi.stubGlobal("indexedDB", oldPickerDatabase("there", { "🫡": 5, "🎉": 1 }));
        recordUse("🎉");
        recordUse("🎉");
        await importOldChoices();
        expect(stored()).toEqual({ "🫡": 5, "🎉": 2 });
        expect(done()).toBe("1");
        localStorage.removeItem("emojiChoicesImported");
        await importOldChoices();
        expect(stored()).toEqual({ "🫡": 5, "🎉": 2 });
    });

    it("are tried again after the old database fails to open", async () => {
        vi.stubGlobal("indexedDB", oldPickerDatabase("broken"));
        await expect(importOldChoices()).rejects.toThrow();
        expect(done()).toBeNull();
        vi.stubGlobal("indexedDB", oldPickerDatabase("there", { "🫡": 3 }));
        await importOldChoices();
        expect(stored()).toEqual({ "🫡": 3 });
        expect(done()).toBe("1");
    });

    it("are marked done when there was never an old picker", async () => {
        vi.stubGlobal("indexedDB", oldPickerDatabase("missing"));
        await importOldChoices();
        expect(done()).toBe("1");
    });
});
