import type { LibraryWords } from "../../../i18n/library";

/** "today 9:40 AM", "yesterday", "Monday", "10 Dec", in the person's language. */
export function whenWords(at: string, locale: string, words: LibraryWords, time = false, now = new Date()): string {
    const date = new Date(at);
    const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const ago = Math.round((day(now) - day(date)) / 86_400_000);
    const clock = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    const name =
        ago === 0
            ? words.today
            : ago === 1
            ? words.yesterday
            : ago > 1 && ago < 7
            ? date.toLocaleDateString(locale, { weekday: "long" })
            : date.toLocaleDateString(locale, {
                  day: "numeric",
                  month: "short",
                  calendar: "gregory",
                  ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
              });
    return time ? `${name} ${clock}` : name;
}
