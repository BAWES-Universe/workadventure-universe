/**
 * The words and file of the sales screen that need no screen: the export, what a sale holds in one line, and when the
 * seller's day and week began.
 */
import type { Sale } from "./Apps";

/** "Blue lamp, 2 candles" */
export const itemsLine = (sale: Sale): string =>
    (sale.lines ?? []).map((line) => `${line.qty > 1 ? `${line.qty} ` : ""}\u2068${line.name}\u2069`).join(", ");

/** The start of this day, by the seller's own clock */
export const dayStart = (now: Date): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate());

/** The start of this week, on the day the language's place starts it (Monday when it does not say) */
export function weekStart(now: Date, locale: string): Date {
    let firstDay = 1;
    try {
        const place = new Intl.Locale(locale).maximize() as Intl.Locale & {
            weekInfo?: { firstDay: number };
            getWeekInfo?: () => { firstDay: number };
        };
        firstDay = (place.getWeekInfo?.() ?? place.weekInfo)?.firstDay ?? 1;
    } catch {
        firstDay = 1;
    }
    // Days are 1 (Monday) to 7 (Sunday) there, and 0 (Sunday) to 6 here
    const today = now.getDay() === 0 ? 7 : now.getDay();
    const back = (today - firstDay + 7) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
}

/** One field of a CSV file. Words a buyer typed must never run as a formula in the seller's spreadsheet. */
function field(value: string): string {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The file of the export; the mark at its start lets spreadsheets read any language */
export const csvOf = (rows: string[][]): string =>
    `\uFEFF${rows.map((row) => row.map(field).join(",")).join("\r\n")}\r\n`;

/** Hands the person a file */
export function saveFile(name: string, content: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim() || "sales.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
