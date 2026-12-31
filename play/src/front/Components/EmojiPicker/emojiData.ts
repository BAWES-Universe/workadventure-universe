// The emoji the chat offers, from our own build (scripts/build-emoji-data.mjs): served by us under a name that
// changes with its content, so the browser keeps it, and fetched once however many pickers there are.
import dataUrl from "./emojiData.json?url";
import { detectEmojiSupport } from "./emojiSupport";

/**
 * One row of emojiData.json: emoji, group, release, English name, names, search words, the five skin tones, and the
 * release of those tones when it is later than the emoji's.
 */
export type EmojiRow = [string, number, number, string, string, string, string[]?, number?];

export interface Emoji {
    char: string;
    group: number;
    /** What a screen reader says, and the name kept with an Express favourite. */
    label: string;
    /** The names it can be typed by, the usual one first (:poop:, then :shit:, :hankey:). */
    names: string[];
    /** What search matches besides the names. */
    words: string;
    skins?: string[];
    /** A universe's own emoji: its picture. `char` is then ":name:". */
    url?: string;
}

/** What a picker gives back. */
export interface PickedEmoji {
    /** The emoji itself, in the chosen skin tone. */
    emoji: string;
    /** Its English name, kept with an Express favourite. */
    name: string;
}

/** 0 is the plain yellow one, 1 to 5 go from light to dark. */
export type SkinTone = 0 | 1 | 2 | 3 | 4 | 5;

export function withTone(emoji: Emoji, tone: SkinTone): string {
    return (tone > 0 && emoji.skins?.[tone - 1]) || emoji.char;
}

/**
 * 👍 the way the quick reactions and Express write it. The list marks some emoji "show as emoji" (U+FE0F) that need
 * no mark, and a reaction with the mark would be counted apart from the same one without it.
 */
export function standardForm(char: string): string {
    return char.replace(/^(\p{Emoji_Presentation})\uFE0F$/u, "$1");
}

export function fromRows(rows: EmojiRow[], support = detectEmojiSupport()): Emoji[] {
    return rows
        .filter(([char, , release]) => release <= support.version && support.joins(char))
        .map(([char, group, release, label, names, words, skins, skinRelease = release]) => ({
            char: standardForm(char),
            group,
            label,
            names: names.split(" "),
            words,
            // Tones the device can't draw are left off, and the emoji is offered without them.
            skins: skinRelease <= support.version && skins?.every(support.joins) ? skins : undefined,
        }));
}

let loading: Promise<Emoji[]> | undefined;
let loaded: Emoji[] | undefined;

/** The list, if it is already here: a picker can then draw it at once. */
export function loadedEmojis(): Emoji[] | undefined {
    return loaded;
}

/** Fetches the list the first time it is asked for. A failure is not remembered: the next call tries again. */
export function loadEmojis(): Promise<Emoji[]> {
    loading ??= fetch(dataUrl)
        .then(async (response) => {
            if (!response.ok) throw new Error(`Emoji list: ${response.status}`);
            loaded = fromRows((await response.json()) as EmojiRow[]);
            return loaded;
        })
        .catch((error) => {
            loading = undefined;
            throw error;
        });
    return loading;
}

/**
 * Emoji matching what was typed in the search box, best first: a name typed in full, then usual names starting with
 * it, then other names, then emoji whose words start with each word typed, then names that only contain it.
 */
export function searchEmojis(emojis: Emoji[], query: string): Emoji[] {
    const typed = query.trim().toLowerCase();
    if (typed === "") return [];
    // ":poop:" and "poop" are the same question; ":)" is left as it is.
    const plain = /^:?[\p{L}\p{N}_+\- ]+:?$/u.test(typed) ? typed.replace(/:/g, "") : typed;
    const asName = plain.replace(/(?<=.)[\s-]+(?=.)/g, "_");
    const parts = plain.split(/[\s_]+/).filter(Boolean);
    const ranks: Emoji[][] = [[], [], [], [], []];
    for (const emoji of emojis) {
        const [main, ...others] = emoji.names;
        if (emoji.char === typed || emoji.names.includes(asName)) ranks[0].push(emoji);
        else if (main.startsWith(asName)) ranks[1].push(emoji);
        else if (others.some((name) => name.startsWith(asName))) ranks[2].push(emoji);
        else {
            const words = [emoji.label.toLowerCase(), emoji.words, ...emoji.names]
                .join(" ")
                .split(/[\s_]+/)
                .concat(emoji.words.split(" "));
            if (parts.length > 0 && parts.every((part) => words.some((word) => word.startsWith(part)))) {
                ranks[3].push(emoji);
            } else if (emoji.names.some((name) => name.includes(asName))) ranks[4].push(emoji);
        }
    }
    return ranks.flat();
}
