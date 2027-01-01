import type { WakePace, WakePick, WakeUse } from "@workadventure/shared-utils/src/WakeOffer";
import type { TranslationFunctions } from "../../../i18n/i18n-types";

/** What the screens say about how often a watch on an App looks and what that takes (approved 26 Dec 2026). */

export const paceWords = (pace: WakePace, ll: TranslationFunctions): string => {
    const words = ll.chat.brick.wake.paces;
    return pace === 0 ? words.asItComes() : pace === 60 ? words.hour() : pace === 120 ? words.twoHours() : words.day();
};

/** The line under a choice. */
export const useShort = (use: WakeUse, ll: TranslationFunctions): string => ll.chat.brick.wake.useShort[use]();

/** The line on the card. */
export const useWords = (use: WakeUse, ll: TranslationFunctions): string => ll.chat.brick.wake.use[use]();

/** What the Brick says it will do at this pace: its own words as things come, else that it reads what's new so often. */
export const watchLine = (pace: WakePace, asItComes: string, ll: TranslationFunctions): string => {
    const words = ll.chat.brick.wake.reads;
    return pace === 0 ? asItComes : pace === 60 ? words.hour() : pace === 120 ? words.twoHours() : words.day();
};

/** "Last week: 4" for a search, "Last week: about 2,100" for everything; empty when it could not be counted. */
export function lastWeekWords(pick: WakePick, ll: TranslationFunctions, lang: string): string {
    if (pick.lastWeek === null) return "";
    const say = (count: number) => new Intl.NumberFormat(lang.startsWith("ar") ? "ar-u-nu-latn" : lang).format(count);
    const t = ll.chat.brick.wake;
    if (pick.more) return t.lastMore({ count: say(pick.lastWeek) });
    // A large count of everything is said round: two figures
    if (!pick.search && pick.lastWeek >= 100) {
        const step = 10 ** (String(pick.lastWeek).length - 2);
        return t.lastAbout({ count: say(Math.round(pick.lastWeek / step) * step) });
    }
    return t.lastExact({ count: say(pick.lastWeek) });
}
