import english from "./en-US/library";
import arabic from "./ar-SA/library";

export type LibraryWords = typeof english;
export const libraryWords = (locale: string): LibraryWords => (locale.startsWith("ar") ? arabic : english);

/** Fills "{name}" places. A value is put in as it is: a "$" in a title means nothing. */
export function fill(words: string, values: Record<string, string | number>): string {
    return words.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
}
