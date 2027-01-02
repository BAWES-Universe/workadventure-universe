import english from "./en-US/sharePanel";
import arabic from "./ar-SA/sharePanel";
import { localeWords } from "./localeWords";

export type SharePanelWords = typeof english;
export const sharePanelWords = (locale: string): SharePanelWords =>
    localeWords<SharePanelWords>(locale, "sharePanel", english, arabic);
