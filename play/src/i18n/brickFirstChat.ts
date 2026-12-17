import type { Locales } from "./i18n-types";
import { firstChatEnglish } from "./en-US/brickFirstChat";
import { firstChatArabic, arabicWelcome } from "./ar-SA/brickFirstChat";
import { firstChatCatalan } from "./ca-ES/brickFirstChat";
import { firstChatGerman } from "./de-DE/brickFirstChat";
import { firstChatLowerSorbian } from "./dsb-DE/brickFirstChat";
import { firstChatSpanish } from "./es-ES/brickFirstChat";
import { firstChatFrench } from "./fr-FR/brickFirstChat";
import { firstChatUpperSorbian } from "./hsb-DE/brickFirstChat";
import { firstChatItalian } from "./it-IT/brickFirstChat";
import { firstChatJapanese } from "./ja-JP/brickFirstChat";
import { firstChatKorean } from "./ko-KR/brickFirstChat";
import { firstChatDutch } from "./nl-NL/brickFirstChat";
import { firstChatPortuguese } from "./pt-BR/brickFirstChat";
import { firstChatChinese } from "./zh-CN/brickFirstChat";

/** One dictionary for every language the game is translated into. Only a language it is not translated into gets English. */
const dictionaries: Record<Locales, typeof firstChatEnglish> = {
    "ar-SA": firstChatArabic,
    "ca-ES": firstChatCatalan,
    "de-DE": firstChatGerman,
    "dsb-DE": firstChatLowerSorbian,
    "en-US": firstChatEnglish,
    "es-ES": firstChatSpanish,
    "fr-FR": firstChatFrench,
    "hsb-DE": firstChatUpperSorbian,
    "it-IT": firstChatItalian,
    "ja-JP": firstChatJapanese,
    "ko-KR": firstChatKorean,
    "nl-NL": firstChatDutch,
    "pt-BR": firstChatPortuguese,
    "zh-CN": firstChatChinese,
};

export const firstChatWords = (locale: string) =>
    (dictionaries as Record<string, typeof firstChatEnglish | undefined>)[locale] ?? firstChatEnglish;
export const firstChatWelcome = (locale: string) => (locale === "ar-SA" ? arabicWelcome : undefined);
