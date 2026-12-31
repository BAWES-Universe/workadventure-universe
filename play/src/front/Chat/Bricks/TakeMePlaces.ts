/**
 * "Take me to" in the chat with a Brick that walks beside you: which places to offer while the person types (game #2406).
 * Nothing in here reads a store or the map, so every rule can be unit tested.
 */

/** At most this many: a row to tap, not a list to search. */
export const MOST_PLACES = 6;

/** A map area as this needs it. The bot server guides to the named ones marked searchable, and only those are offered. */
export interface PlaceArea {
    name: string;
    properties: readonly { type: string; searchable?: boolean }[];
}

export function placeNames(areas: Iterable<PlaceArea>): string[] {
    const names = new Set<string>();
    for (const area of areas) {
        const name = area.name.trim();
        if (name && area.properties.some((one) => one.type === "areaDescriptionProperties" && one.searchable === true))
            names.add(name);
    }
    return [...names];
}

/** Case, accents and the ways one Arabic word is written (hamza forms, ta marbuta, vowel marks) all match. */
export function foldForSearch(text: string): string {
    return text
        .normalize("NFKD")
        .replace(/[\p{M}\u0640]/gu, "")
        .replace(/\u0671/g, "\u0627")
        .replace(/\u0649/g, "\u064a")
        .replace(/\u0629/g, "\u0647")
        .toLocaleLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

/** The message box holds a little HTML: only the words matter here. */
const wordsOf = (message: string): string =>
    message
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");

/**
 * What is typed after the "Take me to " words of the person's language, or undefined when the message does not start with
 * them. `starter` ends with a space in languages that put one there.
 */
export function takeMeQuery(message: string, starter: string): string | undefined {
    const typed = foldForSearch(wordsOf(message));
    const start = foldForSearch(starter);
    if (!start || !typed.startsWith(start)) return undefined;
    const rest = typed.slice(start.length);
    // "Take me tomorrow" is another sentence
    if (/\s$/.test(starter) && rest !== "" && !rest.startsWith(" ")) return undefined;
    return rest.trim();
}

/** Places that match, those beginning with what was typed first; the first few of all while nothing is typed. */
export function matchingPlaces(names: readonly string[], query: string): string[] {
    const wanted = foldForSearch(query);
    const rank = (name: string): number => {
        const folded = foldForSearch(name);
        if (folded.startsWith(wanted)) return 0;
        // A later word, and in Arabic the word without its article
        if (
            folded
                .split(" ")
                .some((word) => word.startsWith(wanted) || word.replace(/^\u0627\u0644/, "").startsWith(wanted))
        )
            return 1;
        return folded.includes(wanted) ? 2 : 3;
    };
    return names
        .map((name) => ({ name, rank: rank(name) }))
        .filter((one) => one.rank < 3)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, MOST_PLACES)
        .map((one) => one.name);
}
