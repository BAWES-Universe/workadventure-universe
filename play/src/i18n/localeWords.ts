import { loadedLocales } from "./i18n-util";
import type { Locales } from "./i18n-types";

/**
 * The words of one namespace in the person's language. The app loads a locale before it switches to it;
 * before that (and in tests) Arabic and English come from the two files that are always bundled.
 */
export function localeWords<Words>(locale: string, namespace: string, english: Words, arabic: Words): Words {
    const loaded = loadedLocales[locale as Locales] as unknown as Record<string, unknown> | undefined;
    return (loaded?.[namespace] as Words | undefined) ?? (locale.toLowerCase().startsWith("ar") ? arabic : english);
}
