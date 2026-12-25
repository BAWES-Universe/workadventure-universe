/**
 * A language for numbers, hours and dates, with the digits all counts of the app are written in. Without asking for
 * them, Arabic gets digits of its own from the browser, next to the others on the same line.
 */
export function withAppDigits(language: string): string {
    return new Intl.Locale(language, { numberingSystem: "latn" }).toString();
}
