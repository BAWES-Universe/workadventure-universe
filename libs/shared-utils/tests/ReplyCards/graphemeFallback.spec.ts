import { describe, expect, it } from "vitest";
import { graphemeLength, readText } from "../../src/ReplyCards/text";
import * as data from "../../src/ReplyCards/graphemeData";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const native = (text: string) => Array.from(segmenter.segment(text)).length;
// The classes follow the Unicode version named in graphemeData.ts. A runtime with an older one disagrees on the characters added since,
// so the comparisons with the native Segmenter run only where it knows the data's Unicode version
const nativeKnowsData =
    native("\u1000\u1039\u1000") === 1 &&
    native("\u{11A3A}a") === 2 &&
    native("\u{16D63}\u{16D67}") === 1 &&
    // a mark at the end of the data's 0x1ab0-0x1add range, so a runtime that does not know it is not compared
    native("a\u1ADD") === 1;
const itNative = it.skipIf(!nativeKnowsData);

describe("graphemeLength counts the same on every runtime (its own Unicode data, not Intl.Segmenter)", () => {
    it("counts an emoji sequence, a flag, a skin tone and Arabic marks as one character each", () => {
        expect(graphemeLength("👨‍👩‍👧‍👦")).toBe(1);
        expect(graphemeLength("👍🏽")).toBe(1);
        expect(graphemeLength("🇰🇼🇬🇧")).toBe(2);
        expect(graphemeLength("❤️")).toBe(1);
        expect(graphemeLength("مُحَمَّد")).toBe(4);
        expect(graphemeLength("lamp")).toBe(4);
        // A caption of 72 family emoji is 72 characters: within the limit
        expect(() => readText("👨‍👩‍👧‍👦".repeat(72), 72)).not.toThrow();
        expect(() => readText("👨‍👩‍👧‍👦".repeat(73), 72)).toThrow("too_long");
    });

    it("counts a joiner between letters as joining nothing, and a mark after a joiner as ending the join", () => {
        expect(graphemeLength("a\u200D".repeat(575) + "a")).toBe(576);
        expect(() => readText("a\u200D".repeat(575) + "a", 72)).toThrow("too_long");
        expect(graphemeLength("a\u200Db")).toBe(2);
        expect(graphemeLength("👩\u200D❤️\u200D👨")).toBe(1);
        expect(graphemeLength("👩\u200Da")).toBe(2);
        expect(graphemeLength("می\u200Cخواهم")).toBe(7);
        const sneaky = "👩\u200D\u0301".repeat(100) + "👩";
        expect(graphemeLength(sneaky)).toBe(101);
        expect(() => readText(sneaky, 72)).toThrow("too_long");
        expect(graphemeLength("\u200D👩")).toBe(2);
        expect(graphemeLength("🏽❤🏽👩")).toBe(3);
        expect(graphemeLength("👩\u200D\u200D👩")).toBe(2);
        expect(graphemeLength("👩\u0301\u200D👩")).toBe(1);
        expect(graphemeLength("👩\u093E\u200D".repeat(73) + "👩")).toBe(74); // a spacing mark is no extender
    });

    it("counts Hangul jamo sequences, interrupted flags, Thai am, Burmese signs, prepended marks and control characters", () => {
        expect(graphemeLength("\u1100\u1161".repeat(72))).toBe(72);
        expect(graphemeLength("\u1100\u1161\u11A8".repeat(3))).toBe(3);
        expect(graphemeLength("가".repeat(72))).toBe(72);
        expect(graphemeLength("\u1100\u1161\u11A8\u11A8")).toBe(1);
        expect(graphemeLength("각\u1161")).toBe(2);
        expect(() => readText("\u1100\u1161".repeat(73), 72)).toThrow("too_long");
        // The Kirat Rai vowel signs (Unicode 16) follow the same vowel rule as Hangul vowels: a pair is one character
        expect(graphemeLength("\u{16D63}\u{16D67}")).toBe(1);
        expect(graphemeLength("a".repeat(71) + "\u{16D63}\u{16D67}")).toBe(72);
        expect(() => readText("a".repeat(71) + "\u{16D63}\u{16D67}", 72)).not.toThrow();
        expect(graphemeLength("\u{16D63}\u{16D67} ".repeat(25).trim())).toBe(49);
        expect(graphemeLength("\u{16D67}\u{16D68}\u{16D69}\u{16D6A}")).toBe(1);
        expect(graphemeLength("\u{16D40}\u{16D63}")).toBe(2);
        expect(graphemeLength("🇦\u200C🇧".repeat(72))).toBe(73);
        expect(graphemeLength("🇺\u0301🇸")).toBe(2);
        expect(graphemeLength("\u0E01\u0E33".repeat(72))).toBe(72);
        expect(graphemeLength("\u1000\u102B".repeat(37))).toBe(74);
        expect(() => readText("\u1000\u102B".repeat(37), 72)).toThrow("too_long");
        expect(graphemeLength("\u0600a".repeat(72))).toBe(72);
        expect(() => readText("\u0600a".repeat(72), 72)).not.toThrow();
        expect(graphemeLength("\r\n")).toBe(1);
        expect(graphemeLength("\n\u0301")).toBe(2);
        expect(graphemeLength("a\n\u0301b")).toBe(4);
        // A reserved format character is a control: a mark after it stands alone
        expect(graphemeLength("a\uFFF0\u0301".repeat(25))).toBe(75);
        expect(() => readText("a\uFFF0\u0301".repeat(25), 72)).toThrow("too_long");
        expect(graphemeLength("\uD800\u0301")).toBe(2); // a lone surrogate is a control too
    });

    it("counts Indic conjuncts (consonant, virama, consonant) as one character, and ends one at a non-joiner or a spacing mark", () => {
        expect(graphemeLength("\u0915\u094D\u0937")).toBe(1);
        expect(graphemeLength("\u0915\u094D\u0937".repeat(72))).toBe(72);
        expect(() => readText("\u0915\u094D\u0937".repeat(72), 72)).not.toThrow();
        expect(graphemeLength("\u0915\u094D\u200D\u0937")).toBe(1);
        expect(graphemeLength("\u0915\u094D\u200C\u0937")).toBe(2);
        expect(graphemeLength("\u0915\u093E\u094D\u0937")).toBe(2);
        expect(graphemeLength("\u1000\u1039\u1000".repeat(72))).toBe(72); // the Burmese conjunct (Unicode 16 and later)
        expect(graphemeLength("\u{11A3A}a".repeat(37))).toBe(74); // no longer a Prepend character
    });

    it("refuses www. anywhere in a word, also after an underscore or in mixed case", () => {
        for (const text of ["www.example", "x_www.example", "xWwW.example", "a-www\u3002b"]) {
            expect(() => readText(text, 72)).toThrow();
        }
        expect(() => readText("amazon.com", 72)).not.toThrow();
    });

    itNative("equals the native Segmenter on every range edge of every class, with a dozen probes each", () => {
        const probes = (c: string) => [
            "a" + c,
            c + "a",
            "👩" + c + "\u200D👩",
            "\u0915\u094D" + c,
            "\u0915" + c + "\u0937",
            "a" + c + "\u0301",
            c + "\u0301",
            c + "\u1161",
            c + "\u11A8",
            "\u1100" + c,
            "\u1161" + c,
            "\u11A8" + c,
            c + c,
        ];
        const edges = new Set<number>();
        for (const list of [
            data.CONTROL,
            data.PREPEND,
            data.EXTEND,
            data.SPACING_MARK,
            data.PICTOGRAPH,
            data.INDIC_CONSONANT,
            data.INDIC_LINKER,
            data.HANGUL_L,
            data.HANGUL_V,
            data.HANGUL_T,
        ]) {
            for (const cp of list)
                for (const near of [cp - 1, cp, cp + 1])
                    if (near >= 0 && near <= 0x10ffff && !(near >= 0xd800 && near <= 0xdfff)) edges.add(near);
        }
        const different: string[] = [];
        for (const cp of edges) {
            for (const text of probes(String.fromCodePoint(cp))) {
                if (graphemeLength(text) !== native(text))
                    different.push(
                        `U+${cp.toString(16)} ${JSON.stringify(text)} ${graphemeLength(text)} != ${native(text)}`
                    );
            }
        }
        expect(different).toEqual([]);
    });

    itNative("counts the same as the native Segmenter on random strings made of 30 kinds of characters", () => {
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
            "\u093E",
            "\u1100",
            "\u1161",
            "\u11A8",
            "가",
            "각",
            "🇦",
            "🇧",
            "\n",
            "\r",
            "\u0600",
            "\u0E33",
            "\u102B",
            "\u0915",
            "\u0937",
            "\u094D",
            "\u0995",
            "\u09CD",
            "\u{E0067}",
            "\uFFF0",
            "\u1000",
            "\u1039",
            "\u{16D63}",
            "\u{16D67}",
        ];
        // mulberry32: a small generator that does not fall into short cycles
        let seed = 987654321;
        const next = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const different: string[] = [];
        for (let round = 0; round < 100000; round++) {
            let text = "";
            for (let length = 1 + Math.floor(next() * 14); length > 0; length--)
                text += alphabet[Math.floor(next() * alphabet.length)];
            const expected = native(text);
            if (graphemeLength(text) !== expected)
                different.push(`${JSON.stringify(text)} ${graphemeLength(text)} != ${expected}`);
        }
        expect(different).toEqual([]);
    });
});
