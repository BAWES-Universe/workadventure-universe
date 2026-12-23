import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import { locale } from "../../i18n/i18n-svelte";
import { withAppDigits } from "../Utils/appDigits";

/** The reader's language, for the numbers, hours and dates of the home. */
export const countLocaleStore: Readable<string> = derived(locale, ($locale) => withAppDigits($locale));
