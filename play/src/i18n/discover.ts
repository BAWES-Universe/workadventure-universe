import english from "./en-US/discover";
import arabic from "./ar-SA/discover";
import { localeWords } from "./localeWords";

export type DiscoverWords = typeof english;
export const discoverWords = (locale: string): DiscoverWords =>
    localeWords<DiscoverWords>(locale, "discover", english, arabic);
