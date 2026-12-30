import english from "../../i18n/en-US/slides";
import arabic from "../../i18n/ar-SA/slides";
import { fill } from "../../i18n/library";
import { localeWords } from "../../i18n/localeWords";

/** "3 slides" as the language counts: Arabic has a word for two and another for 3 to 10, Sorbian forms for 2 to 4. */
function counted(words: typeof english, locale: string, count: number): string {
    if (count === 1) return words.countOne;
    if (locale.startsWith("ar") && count === 2) return "شريحتان";
    const form = new Intl.PluralRules(locale).select(count);
    return fill(form === "few" || form === "two" ? words.countFew : words.count, { count });
}

/** The words of the slides viewer, in the language the viewer is in. */
export function slideLabels(locale: string) {
    const words = localeWords(locale, "slides", english, arabic);
    return {
        ...words,
        slide: (page: number) => fill(words.slide, { page }),
        count: (count: number) => counted(words, locale, count),
        progress: (page: number, count: number) => fill(words.progress, { page, count }),
    };
}
