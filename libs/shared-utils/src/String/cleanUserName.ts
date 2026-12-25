/** A letter or sign of a script (or an emoji) that a joiner can change the look of: not Latin, Greek or Cyrillic. */
const JOINABLE = String.raw`[^\x00-\x7F\s\u200C\u200D\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]`;

/** Characters that draw nothing, or that turn the direction of the text around them. */
const INVISIBLE =
    /\u034F|\u17B4|\u17B5|[\u180B-\u180F]|[\p{Cc}\u00AD\u061C\u115F\u1160\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}]/gu;

/** Zero-width joiners outside Arabic, Indic and emoji text, where they are part of the writing. */
const STRAY_JOINER = new RegExp(`(?<!${JOINABLE})(?:\\u200C|\\u200D)|(?:\\u200C|\\u200D)(?!${JOINABLE})`, "gu");

/** Between Arabic letters only the non-joiner is writing (Persian): a joiner there changes nothing that can be seen. */
const STRAY_ARABIC_JOINER = /(?<=\p{Script=Arabic}\p{Mn}*)\u200D(?=\p{Script=Arabic})/gu;

/** Variation selectors after a letter or a space, where they change nothing that can be seen. */
const STRAY_SELECTOR =
    /(?<=^|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\s])[\uFE00-\uFE0F]+/gu;

/** The same after a digit or a sign typed on any keyboard, unless it makes a keycap with it. */
const STRAY_KEYCAP_SELECTOR = /(?<=[\x21-\x7F])[\uFE00-\uFE0F]+(?![\uFE00-\uFE0F\u20E3])/gu;

/** The selectors of the second set only pick between forms of a Chinese or Japanese character. */
const STRAY_HAN_SELECTOR = /(?<!\p{Script=Han})[\u{E0100}-\u{E01EF}]/gu;

/** Tag characters, except in the flags that are written with them (a black flag, tags, the end tag). */
const FLAG_OR_STRAY_TAG = /(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|[\u{E0000}-\u{E007F}]/gu;

/** How much of a typed name is read at all. Cleaning costs much more than in proportion on a very long one. */
export function longestNameRead(maxLength: number): number {
    return Math.max(200, 4 * maxLength);
}

/**
 * A player's name as others are to see it: without characters that make two names look the same or turn the text
 * around it, and without spaces at either end. The join of a room and a change made in it use this one rule.
 */
export function cleanUserName(name: string, maxLength = 32): string {
    // Cut before anything else is done with it, and not through the middle of an emoji.
    let cleaned = name.slice(0, longestNameRead(maxLength)).replace(/[\uD800-\uDBFF]$/, "");
    let before: string;
    // Again until nothing changes: taking one character out can leave the one next to it with nothing to do.
    do {
        before = cleaned;
        cleaned = cleaned
            .replace(INVISIBLE, "")
            .replace(FLAG_OR_STRAY_TAG, "$1")
            .replace(STRAY_JOINER, "")
            .replace(STRAY_ARABIC_JOINER, "")
            .replace(STRAY_SELECTOR, "")
            .replace(STRAY_KEYCAP_SELECTOR, "")
            .replace(STRAY_HAN_SELECTOR, "");
    } while (cleaned !== before);
    return cleaned.trim();
}
