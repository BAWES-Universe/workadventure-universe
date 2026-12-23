/** A letter or sign of a script (or an emoji) that a joiner can change the look of: not Latin, Greek or Cyrillic. */
const JOINABLE = String.raw`[^\x00-\x7F\s\u200C\u200D\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]`;

/** Characters that draw nothing, or that turn the direction of the text around them. */
const INVISIBLE =
    /\u034F|\u17B4|\u17B5|[\p{Cc}\u00AD\u061C\u115F\u1160\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]/gu;

/** Zero-width joiners outside Arabic, Indic and emoji text, where they are part of the writing. */
const STRAY_JOINER = new RegExp(`(?<!${JOINABLE})(?:\\u200C|\\u200D)|(?:\\u200C|\\u200D)(?!${JOINABLE})`, "gu");

/** Variation selectors after a letter or a space, where they change nothing that can be seen. */
const STRAY_SELECTOR = /(?<=^|[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\s])[\uFE00-\uFE0F]+/gu;

/** Tag characters, except in the flags that are written with them (a black flag, tags, the end tag). */
const FLAG_OR_STRAY_TAG = /(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|[\u{E0000}-\u{E007F}]/gu;

/**
 * A player's name as others are to see it: without characters that make two names look the same or turn the text
 * around it, and without spaces at either end. The join of a room and a change made in it use this one rule.
 */
export function cleanUserName(name: string): string {
    return name
        .replace(INVISIBLE, "")
        .replace(FLAG_OR_STRAY_TAG, "$1")
        .replace(STRAY_SELECTOR, "")
        .replace(STRAY_JOINER, "")
        .trim();
}
