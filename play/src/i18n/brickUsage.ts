import type { TranslationFunctions } from "./i18n-types";
import { brickUsage as english } from "./en-US/brickUsage";
import { brickUsage as arabic, usageRows } from "./ar-SA/brickUsage";

export const brickUsageWords = (locale: string | undefined) => (locale === "ar-SA" ? arabic : english);

export const usageRowWords = (
    locale: string | undefined,
    page: TranslationFunctions["chat"]["brick"]["usage"]
): typeof usageRows => (locale === "ar-SA" ? usageRows : page);
