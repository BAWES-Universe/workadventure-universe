import { describe, expect, it } from "vitest";
import { cleanUserName } from "@workadventure/shared-utils/src/String/cleanUserName";

const u = (...codes: number[]) => String.fromCodePoint(...codes);

describe("a name as others see it", () => {
    it.each([
        ["spaces at the ends", "  Sara  ", "Sara"],
        ["a zero-width space", `Sa${u(0x200b)}ra`, "Sara"],
        ["a direction override", `${u(0x202e)}Sara`, "Sara"],
        ["direction marks and isolates", `${u(0x2067)}Sa${u(0x200f)}ra${u(0x2069)}`, "Sara"],
        ["control characters", `Sa${u(0)}ra\n`, "Sara"],
        ["a joiner between Latin letters", `Sa${u(0x200d)}ra${u(0x200c)}`, "Sara"],
        ["a selector after a letter", `Sara${u(0xfe0f)}`, "Sara"],
        ["tag characters", `Sara${u(0xe0041, 0xe0042)}`, "Sara"],
        ["only invisible characters", u(0x200b, 0x3164, 0x2060), ""],
        ["a selector of the second set", `Sara${u(0xe0100)}`, "Sara"],
        ["a Mongolian selector", `Sara${u(0x180b)}`, "Sara"],
        ["a blank braille cell", `Sara${u(0x2800)}`, "Sara"],
        ["shorthand and music format characters", `Sara${u(0x1bca0, 0x1d173)}`, "Sara"],
        ["a selector after a digit", `R2${u(0xfe0f)}`, "R2"],
        ["a selector after an Arabic letter", `سارة${u(0xfe0f)}`, "سارة"],
        ["a joiner between Arabic letters", `سا${u(0x200d)}رة`, "سارة"],
        ["a joiner between Arabic letters with a vowel mark", `سَ${u(0x200d)}ارة`, "سَارة"],
        ["a non-joiner and then a selector", `Sara${u(0x200c, 0xfe0f)}`, "Sara"],
        ["joiners and selectors in turns", `Sara${u(0xfe0f, 0x200d, 0xfe0f)}`, "Sara"],
    ])("drops %s", (_what, typed, seen) => {
        expect(cleanUserName(typed)).toBe(seen);
    });

    it.each([
        ["Arabic", "سارة"],
        ["Persian written with a non-joiner", `می${u(0x200c)}خواهم`],
        ["an emoji made of several", u(0x1f469, 0x200d, 0x1f4bb)],
        ["a flag made of a flag and a rainbow", u(0x1f3f3, 0xfe0f, 0x200d, 0x1f308)],
        ["a flag written with tags", u(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f)],
        ["a keycap", u(0x31, 0xfe0f, 0x20e3)],
        ["a Japanese character with its chosen form", u(0x845b, 0xe0100)],
        ["accents and other scripts", "Zoë 佐藤"],
    ])("keeps %s", (_what, name) => {
        expect(cleanUserName(name)).toBe(name);
    });
});

describe("a very long name", () => {
    it("is read only as far as a name can go, so it costs next to nothing", () => {
        const long = `a${u(0xfe0f, 0x200d).repeat(50_000)}`;
        const started = performance.now();
        expect(cleanUserName(long)).toBe("a");
        expect(performance.now() - started).toBeLessThan(1000);
    });

    it("is not cut through the middle of an emoji", () => {
        const long = `a${u(0x1f600).repeat(200)}`;
        expect(cleanUserName(long)).toBe(`a${u(0x1f600).repeat(99)}`);
    });
});
