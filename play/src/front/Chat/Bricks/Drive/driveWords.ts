import { shortDay } from "../Brick";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";

/** "today", "yesterday", else the short day. */
export function dayWord(at: number, words: TranslationFunctions, locale: string, now: number = Date.now()): string {
    const day = (when: number) => new Date(when).toDateString();
    if (day(at) === day(now)) return words.chat.drive.today();
    const before = new Date(now);
    before.setDate(before.getDate() - 1);
    if (day(at) === before.toDateString()) return words.chat.drive.yesterday();
    return shortDay(at, locale);
}
