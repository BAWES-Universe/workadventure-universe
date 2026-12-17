import english from "./en-US/dailyPublishing";
import arabic from "./ar-SA/dailyPublishing";

export type Words = typeof english;
export function wordsFor(locale: string): Words {
    return locale.toLowerCase().startsWith("ar") ? arabic : english;
}
