import { i18nObject } from "typesafe-i18n";
import type { TranslationFunctions } from "./i18n-types";
import { brickJobs as english } from "./en-US/brickJobs";
import { brickJobs as arabic, jobRows } from "./ar-SA/brickJobs";

export const brickJobsWords = (locale: string | undefined) => (locale === "ar-SA" ? arabic : english);

// Keep all state, order and progress decisions in ComputerJobWords, including when the owner changes language.
const arabicRows = i18nObject("ar-SA", { chat: { brick: { computer: jobRows } } });
/** Only the few words a jobs row needs. The Arabic set has exactly these, and the full set has them too. */
export type JobRowWords = {
    chat: { brick: typeof arabicRows.chat.brick & Pick<TranslationFunctions["chat"]["brick"], "browser"> };
};
export const jobRowWords = (locale: string | undefined, texts: TranslationFunctions): JobRowWords =>
    locale === "ar-SA"
        ? { chat: { brick: { computer: arabicRows.chat.brick.computer, browser: texts.chat.brick.browser } } }
        : texts;
