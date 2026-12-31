import type { DiscoverWords } from "../../../i18n/discover";

type Forms = DiscoverWords["starsCount"];

/** The words for a number, in the form the language gives it (Arabic has five that a public number can take). */
export function counted(forms: Forms, n: number, locale: string): string {
    const rule = new Intl.PluralRules(locale).select(n);
    return (rule === "zero" ? forms.other : forms[rule]).replace("{n}", () => n.toLocaleString(locale));
}
