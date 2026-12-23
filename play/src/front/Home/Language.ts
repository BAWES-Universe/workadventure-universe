import { get } from "svelte/store";
import LL, { locale } from "../../i18n/i18n-svelte";
import { isLocale } from "../../i18n/i18n-util";
import { displayableLocales, languageName, setCurrentLocale } from "../Utils/locales";
import { homeSheetStore } from "./HomeSheets";

/** The languages of Universe, each in its own name, to pick one from. */
export function pickLanguage(): void {
    const now = get(locale);
    homeSheetStore.open({
        kind: "choice",
        title: get(LL).home.you.language(),
        // The one in use comes first.
        options: [...displayableLocales]
            .sort((a, b) => Number(b.id === now) - Number(a.id === now))
            .map(({ id }) => ({ value: id, label: languageName(id) })),
        value: now,
        onSelect: (value) => {
            if (isLocale(value)) setCurrentLocale(value).catch((error: unknown) => console.error(error));
        },
    });
}
