import english from "./en-US/showcase";
import arabic from "./ar-SA/showcase";
import { localeWords } from "./localeWords";

export type ShowcaseWords = typeof english;
export const showcaseWords = (locale: string): ShowcaseWords =>
    localeWords<ShowcaseWords>(locale, "showcase", english, arabic);
