import english from "./en-US/savedGallery";
import arabic from "./ar-SA/savedGallery";

export type SavedWords = typeof english;
export function savedWords(locale: string): SavedWords {
    return locale.toLowerCase().startsWith("ar") ? arabic : english;
}
