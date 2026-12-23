import english from "./en-US/discoverShare";
import arabic from "./ar-SA/discoverShare";
import { localeWords } from "./localeWords";

export type ShareWords = typeof english;
export const discoverWords = (locale: string): ShareWords =>
    localeWords<ShareWords>(locale, "discoverShare", english, arabic);
