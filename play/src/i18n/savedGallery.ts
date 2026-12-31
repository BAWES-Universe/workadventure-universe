import english from "./en-US/savedGallery";
import arabic from "./ar-SA/savedGallery";
import { localeWords } from "./localeWords";

export type SavedWords = typeof english;
export function savedWords(locale: string): SavedWords {
    return localeWords(locale, "savedGallery", english, arabic);
}
