/**
 * The locale an amount, time or date is written in. Arabic is written with the same calendar as every other language (ar-SA's own
 * default is the Hijri one) and in the digits the cards write their counts in, so one view never mixes two kinds of digits.
 */
export function dateLocale(locale: string | undefined): string | undefined {
    return locale?.toLowerCase().startsWith("ar") ? `${locale}-u-ca-gregory-nu-latn` : locale;
}

/** Whether a language is written right to left. */
export const isRightToLeft = (locale: string | undefined): boolean => locale?.toLowerCase().startsWith("ar") === true;

/** A name, amount or time set apart inside a right-to-left sentence, so it reads in its own direction. Left as it is elsewhere. */
export const apart = (text: string, locale: string | undefined): string =>
    text !== "" && isRightToLeft(locale) ? `\u2068${text}\u2069` : text;

/**
 * An amount or a size held left to right inside a right-to-left page, so "$0.42" and "52.4 MB" never turn round ("0.42$",
 * "MB 52.4"). Left as it is elsewhere.
 */
export const leftToRight = (text: string, locale: string | undefined): string =>
    isRightToLeft(locale) ? `\u2066${text}\u2069` : text;
