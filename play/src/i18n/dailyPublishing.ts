import english from "./en-US/dailyPublishing";
import arabic from "./ar-SA/dailyPublishing";
import { localeWords } from "./localeWords";

export type Words = typeof english;
export function wordsFor(locale: string): Words {
    return localeWords<Words>(locale, "dailyPublishing", english, arabic);
}
