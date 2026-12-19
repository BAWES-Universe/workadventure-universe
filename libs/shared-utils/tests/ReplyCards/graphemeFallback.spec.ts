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

    it("counts Hangul jamo sequences, interrupted flags and spacing marks before a joiner like the Segmenter does", async () => {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        const cases: Array<[string, number]> = [
            ["\u1100\u1161".repeat(72), 72], // jamo L + V: 72 syllables, as the precomposed 가 repeated
            ["\u1100\u1161\u11A8".repeat(3), 3], // L + V + T
            ["가".repeat(72), 72],
            ["\u1100\u1161\u11A8\u11A8", 1], // a second T still joins
            ["\u1100\u1100\u1161", 1],
            ["\u1161\u1100", 2],
            ["가\u11A8", 1], // a syllable with no final consonant takes one
            ["각\u11A8", 1], // so does one with a final consonant (LVT + T)
            ["각\u1161", 2], // but not a vowel after LVT
            ["🇦\u200C🇧".repeat(72), 73], // a non-joiner between the two halves stops the flag
            ["🇺\u0301🇸", 2],
            ["🇰🇼🇬🇧", 2],
            ["👩\u093E\u200D".repeat(73) + "👩", 74], // a spacing mark is no extender: the joiner after it joins nothing
            ["👩\u0301\u200D👩", 1], // an extender (a combining acute) is fine
        ];
        for (const [text, expected] of cases) {
            const real = Array.from(segmenter.segment(text)).length;
            expect([text.slice(0, 12), graphemeLength(text), real]).toEqual([text.slice(0, 12), real, real]);
            if (text.length < 40) expect(graphemeLength(text)).toBe(expected);
        }
        expect(() => readText("\u1100\u1161".repeat(72), 72)).not.toThrow();
        expect(() => readText("\u1100\u1161".repeat(73), 72)).toThrow("too_long");
        expect(() => readText("🇦\u200C🇧".repeat(72), 72)).toThrow("too_long");
        expect(() => readText("👩\u093E\u200D".repeat(73) + "👩", 72)).toThrow("too_long");
    });

    it("counts Thai and Lao am, Burmese signs, Arabic prepended marks, Indic conjuncts and control characters like the Segmenter does", async () => {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        const count = (text: string) => Array.from(segmenter.segment(text)).length;
        // Fixed expectations, which hold wherever the Segmenter knows the rule they test
        expect(graphemeLength("\u0E01\u0E33")).toBe(1); // Thai sara am attaches
        expect(graphemeLength("\u0E01\u0E33".repeat(72))).toBe(72);
        expect(graphemeLength("\u1000\u102B")).toBe(2); // a Burmese sign that starts a new character
        expect(graphemeLength("\u1000\u102B".repeat(37))).toBe(74);
        expect(() => readText("\u1000\u102B".repeat(37), 72)).toThrow("too_long");
        expect(graphemeLength("\u0600a")).toBe(1); // an Arabic number sign takes the letter after it
        expect(graphemeLength("\u0600a".repeat(72))).toBe(72);
        expect(() => readText("\u0600a".repeat(72), 72)).not.toThrow();
        expect(graphemeLength("\r\n")).toBe(1);
        expect(graphemeLength("\n\u0301")).toBe(2); // a mark after a line break is a character of its own
        expect(graphemeLength("a\n\u0301b")).toBe(4);
        // The Indic conjunct rule (क्ष is one character) is newer than some Segmenters: compare where this one has it
        if (count("\u0915\u094D\u0937") === 1) {
            expect(graphemeLength("\u0915\u094D\u0937")).toBe(1);
            expect(graphemeLength("\u0915\u094D\u0937".repeat(72))).toBe(72);
            expect(() => readText("\u0915\u094D\u0937".repeat(72), 72)).not.toThrow();
            expect(graphemeLength("\u0915\u094D\u200D\u0937")).toBe(count("\u0915\u094D\u200D\u0937"));
        }
    });

    it("counts the same as the Segmenter on thousands of strings made of letters, pictographs, joiners and marks", async () => {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength } = await import("../../src/ReplyCards/text");
        const alphabet = [
            "a",
            "b",
            "👩",
            "❤",
            "\u200D",
            "\u200C",
            "\u0301",
            "\uFE0F",
            "🏽",
            "م",
            "\u093E", // a spacing mark
            "\u1100", // jamo L
            "\u1161", // jamo V
            "\u11A8", // jamo T
            "가", // syllable LV
            "각", // syllable LVT
            "🇦",
            "🇧",
            "\n",
            "\r",
            "\u0600", // a prepended mark
            "\u0E33", // Thai sara am
            "\u102B", // a Burmese sign that is not a SpacingMark (no Burmese letter here: newer Unicode versions count it in conjuncts)
            "\u0915", // क
            "\u0937", // ष
            "\u094D", // a virama
            "\u0995", // Bengali ka
            "\u09CD", // Bengali virama
            "\u{E0067}", // a tag character
        ];
        // The Indic conjunct rule is newer than some Segmenters: leave those characters out where this one lacks it
        if (Array.from(segmenter.segment("\u0915\u094D\u0937")).length !== 1) {
            for (const dropped of ["\u0915", "\u0937", "\u094D", "\u0995", "\u09CD"])
                alphabet.splice(alphabet.indexOf(dropped), 1);
        }
        let seed = 12345;
        // mulberry32: a small generator that does not fall into short cycles
        const next = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const different: string[] = [];
        for (let round = 0; round < 20000; round++) {
            let text = "";
            for (let length = 1 + Math.floor(next() * 9); length > 0; length--) {
                text += alphabet[Math.floor(next() * alphabet.length)];
            }
            const expected = Array.from(segmenter.segment(text)).length;
            if (graphemeLength(text) !== expected)
                different.push(`${JSON.stringify(text)} ${graphemeLength(text)} != ${expected}`);
        }
        expect(different).toEqual([]);
    });
});
