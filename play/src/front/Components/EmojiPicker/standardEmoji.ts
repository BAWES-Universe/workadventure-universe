// Standard emojis in a message's words: finding them, and the ":name:" each is typed by.

import { writable } from "svelte/store";
import { loadEmojis } from "./emojiData";

const SEQUENCE =
    /\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;
// ©, ® and ™ typed as letters stay letters
const AS_EMOJI = /\p{Emoji_Presentation}|\p{Emoji_Modifier}|\uFE0F|\u20E3|\u200D/u;

/** Words cut into what stays text and what is one standard emoji. */
export function standardEmojiPieces(words: string): { text: string; emoji: boolean }[] {
    const pieces: { text: string; emoji: boolean }[] = [];
    let kept = 0;
    for (const match of words.matchAll(SEQUENCE)) {
        if (!AS_EMOJI.test(match[0])) continue;
        pieces.push({ text: words.slice(kept, match.index), emoji: false }, { text: match[0], emoji: true });
        kept = match.index + match[0].length;
    }
    pieces.push({ text: words.slice(kept), emoji: false });
    return pieces;
}

const unmarked = (char: string) => char.replace(/\uFE0F/g, "");

/** The name of each standard emoji, once the list is here. */
export const emojiNames = writable<ReadonlyMap<string, string>>(new Map());

let naming: Promise<void> | undefined;

/** Settles once the names are here, or could not be fetched. */
export function loadEmojiNames(): Promise<void> {
    naming ??= loadEmojis()
        .then((emojis) => {
            const names = new Map<string, string>();
            for (const { char, names: typed, skins } of emojis) {
                for (const form of [char, ...(skins ?? [])]) names.set(unmarked(form), typed[0]);
            }
            emojiNames.set(names);
        })
        .catch((error) => {
            naming = undefined;
            console.warn(error);
        });
    return naming;
}

/** ":smile:" for 😄, or the emoji itself where it has no name here. */
export function typedName(names: ReadonlyMap<string, string>, char: string): string {
    const name = names.get(unmarked(char));
    return name ? `:${name}:` : char;
}
