/**
 * What is typed and what is searched, made alike: no capitals, no accents, and in Arabic no vowel signs and one form of
 * each letter that people write in several ways.
 */
export const letters = (text: string): string =>
    text
        .normalize("NFKD")
        .replace(/[\p{M}\u0640]/gu, "")
        .replace(/\u0629/g, "\u0647")
        .replace(/\u0649/g, "\u064a")
        .toLocaleLowerCase();
