import { afterEach, describe, expect, it, vi } from "vitest";

describe("graphemeLength in a browser without Intl.Segmenter", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it("counts an emoji sequence, a flag, a skin tone and Arabic marks as one character each, like the Segmenter does", async () => {
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        expect(graphemeLength("👨‍👩‍👧‍👦")).toBe(1);
        expect(graphemeLength("👍🏽")).toBe(1);
        expect(graphemeLength("🇰🇼🇬🇧")).toBe(2);
        expect(graphemeLength("❤️")).toBe(1);
        expect(graphemeLength("مُحَمَّد")).toBe(4);
        expect(graphemeLength("lamp")).toBe(4);
        // A caption of 72 family emoji is 72 characters: within the limit, as it is where the Segmenter exists
        expect(() => readText("👨‍👩‍👧‍👦".repeat(72), 72)).not.toThrow();
        expect(() => readText("👨‍👩‍👧‍👦".repeat(73), 72)).toThrow("too_long");
    });

    it("counts a joiner between letters as joining nothing: the characters after it are not skipped", async () => {
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        // The Segmenter counts 576 for this; one character was counted before
        expect(graphemeLength("a\u200D".repeat(575) + "a")).toBe(576);
        expect(() => readText("a\u200D".repeat(575) + "a", 72)).toThrow("too_long");
        expect(graphemeLength("a\u200Db")).toBe(2);
        // A joiner after a pictograph joins the next pictograph only
        expect(graphemeLength("👩\u200D❤️\u200D👨")).toBe(1);
        expect(graphemeLength("👩\u200Da")).toBe(2);
        // A non-joiner attaches to the letter before it, as the Segmenter has it (Persian words)
        expect(graphemeLength("می\u200Cخواهم")).toBe(7);
    });

    it("ends a join when a mark comes between the joiner and the next pictograph, and counts a mark at the start on its own", async () => {
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        // The Segmenter counts 101 for this; the joiner joined every pictograph after its mark before
        const sneaky = "👩\u200D\u0301".repeat(100) + "👩";
        expect(graphemeLength(sneaky)).toBe(101);
        expect(() => readText(sneaky, 72)).toThrow("too_long");
        expect(graphemeLength("\u200D👩")).toBe(2);
        expect(graphemeLength("🏽❤🏽👩")).toBe(3);
        expect(graphemeLength("👩\u200D\u200D👩")).toBe(2);
    });

    it("counts the same as the Segmenter on thousands of strings made of letters, pictographs, joiners and marks", async () => {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength } = await import("../../src/ReplyCards/text");
        const alphabet = ["a", "b", "👩", "❤", "\u200D", "\u200C", "\u0301", "\uFE0F", "🏽", "م"];
        let seed = 12345;
        const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const different: string[] = [];
        for (let round = 0; round < 5000; round++) {
            let text = "";
            for (let length = 1 + Math.floor(next() * 7); length > 0; length--) {
                text += alphabet[Math.floor(next() * alphabet.length)];
            }
            const expected = Array.from(segmenter.segment(text)).length;
            if (graphemeLength(text) !== expected)
                different.push(`${JSON.stringify(text)} ${graphemeLength(text)} != ${expected}`);
        }
        expect(different).toEqual([]);
    });
});
