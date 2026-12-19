import { describe, expect, it } from "vitest";
import { baseLocale, i18nObject, locales } from "../../../src/i18n/i18n-util";
import { loadLocaleAsync } from "../../../src/i18n/i18n-util.async";

describe("sign-in name hint", () => {
    const english = "Everyone in the room sees this above your avatar.";

    it.each(locales)("renders a localized hint in %s", async (locale) => {
        await loadLocaleAsync(locale);
        const hint = i18nObject(locale).login.hint();
        expect(hint.trim()).not.toBe("");
        expect(hint).not.toMatch(/woka/i);
        if (locale === baseLocale) {
            expect(hint).toBe(english);
        } else {
            // Missing translations silently inherit the English dictionary.
            expect(hint).not.toBe(english);
        }
    });
});
