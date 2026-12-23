import { describe, expect, it } from "vitest";
import en from "../../../src/i18n/en-US/home";
import { locales } from "../../../src/i18n/i18n-util";

type Words = { [key: string]: string | Words };

const files = import.meta.glob<{ default: Words }>("../../../src/i18n/*/home.ts", { eager: true });

function sentences(words: Words, path = ""): Map<string, string> {
    return new Map(
        Object.entries(words).flatMap(([key, value]) =>
            typeof value === "string" ? [[path + key, value] as const] : [...sentences(value, `${path}${key}.`)]
        )
    );
}

/** The names a sentence fills in, such as "name" and "count", without the plural forms in double braces. */
function filledIn(sentence: string): string[] {
    return [...sentence.matchAll(/(?<!\{)\{(\w+)(?::\w+)?\}(?!\})/g)].map((match) => match[1]).sort();
}

const english = sentences(en as Words);

describe("the words of the new home", () => {
    it.each(locales.filter((locale) => locale !== "en-US"))("are all there in %s", (locale) => {
        const translated = sentences(files[`../../../src/i18n/${locale}/home.ts`].default);
        expect([...english.keys()].filter((key) => !translated.get(key)?.trim())).toEqual([]);
        expect([...translated.keys()].filter((key) => !english.has(key))).toEqual([]);
        for (const [key, sentence] of english) {
            expect([key, ...filledIn(translated.get(key) ?? "")]).toEqual([key, ...filledIn(sentence)]);
        }
    });
});
