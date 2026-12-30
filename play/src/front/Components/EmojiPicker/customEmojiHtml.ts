// Draws ":name:" in a message's words as the emoji's picture, where the words are words: not in code, and not in a
// link's text. Given HTML that is already cleaned; the only elements added are pictures built here.

import { findEmojiNames } from "../../../common/CustomEmoji";
import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
import type { UniverseEmojis } from "./customEmoji";
import { standardEmojiPieces } from "./standardEmoji";

const LEFT_ALONE = "code, pre, a";

/**
 * The picture a ":name:" of a message is drawn with. Nearby, the universe's emoji of that name. A Matrix message says
 * which emoji it meant: from this universe it is drawn while it still exists (removed, it reads as its name); from
 * another it is drawn from the copy on the chat's server.
 */
export function emojiPictureFor(message: ChatMessageContent, universe: UniverseEmojis | undefined) {
    return (name: string): string | undefined => {
        // A forward says its words' and note's emojis apart from the message's own
        const carried =
            message.emoticons?.[name] ??
            message.forwarded?.noteEmojis?.[name] ??
            message.forwarded?.wordsEmojis?.[name];
        if (carried) {
            if (carried.universeId && carried.universeId === universe?.universeId) {
                return universe.emojis.find((emoji) => emoji.id === carried.id)?.url;
            }
            return carried.url;
        }
        if (!message.universeEmoji) return undefined;
        return universe?.emojis.find((emoji) => emoji.name === name)?.url;
    };
}

/** Which universe's emoji a message meant by a name; undefined when it did not say. */
export function emojiUniverseFor(
    message: ChatMessageContent,
    universe: UniverseEmojis | undefined,
    name: string
): string | undefined {
    const carried = message.emoticons?.[name];
    if (carried) return carried.universeId;
    return message.universeEmoji ? universe?.universeId : undefined;
}

/** Words cut into what stays text and what is drawn as a picture. */
export function emojiPieces(
    words: string,
    pictureFor: (name: string) => string | undefined
): { text: string; url?: string }[] {
    const pieces: { text: string; url?: string }[] = [];
    let kept = 0;
    for (const { name, start, end } of findEmojiNames(words, (candidate) => !!pictureFor(candidate))) {
        pieces.push({ text: words.slice(kept, start) }, { text: words.slice(start, end), url: pictureFor(name) });
        kept = end;
    }
    pieces.push({ text: words.slice(kept) });
    return pieces;
}

/**
 * Swaps each ":name:" in the text under `root` for its picture. `opensCard` when a tap or a key on it shows it bigger.
 * True when anything was drawn.
 */
export function drawPictures(
    root: Node,
    pictureFor: (name: string) => string | undefined,
    opensCard: boolean
): boolean {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);

    let drawn = false;
    for (const text of texts) {
        if (text.parentElement?.closest(LEFT_ALONE)) continue;
        const pieces = emojiPieces(text.data, pictureFor);
        if (pieces.length === 1) continue;
        text.replaceWith(
            ...pieces.map(({ text: words, url }) => {
                if (!url) return words;
                const picture = document.createElement("img");
                picture.className = "custom-emoji";
                picture.setAttribute("src", url);
                picture.setAttribute("alt", words);
                // Where a card names it, a tooltip would say the same thing over it
                if (opensCard) {
                    picture.setAttribute("tabindex", "0");
                    picture.setAttribute("role", "button");
                } else {
                    picture.setAttribute("title", words);
                }
                return picture;
            })
        );
        drawn = true;
    }
    return drawn;
}

/** Wraps each standard emoji in the text under `root`, so that it can be pointed at. True when there were any. */
function markStandardEmojis(root: Node): boolean {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);

    let marked = false;
    for (const text of texts) {
        if (text.parentElement?.closest(LEFT_ALONE)) continue;
        const pieces = standardEmojiPieces(text.data);
        if (pieces.length === 1) continue;
        text.replaceWith(
            ...pieces.map(({ text: words, emoji }) => {
                if (!emoji) return words;
                const span = document.createElement("span");
                span.className = "standard-emoji";
                span.textContent = words;
                return span;
            })
        );
        marked = true;
    }
    return marked;
}

const MAY_HOLD_EMOJI = /:[a-z0-9_]{2,32}:|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

/**
 * A message's HTML with its emojis made ready to point at. `pictureFor` gives the address to draw a ":name:" with, or
 * undefined to leave the words as they are.
 */
export function drawCustomEmojis(html: string, pictureFor: (name: string) => string | undefined): string {
    if (!MAY_HOLD_EMOJI.test(html)) return html;
    // A template's content is inert: nothing in it loads or runs while it is read
    const template = document.createElement("template");
    template.innerHTML = html;
    const drawn = drawPictures(template.content, pictureFor, true);
    const marked = markStandardEmojis(template.content);
    return drawn || marked ? template.innerHTML : html;
}

// Above this many, a message of emojis alone is read like any other (as Discord does)
const MOST_SHOWN_LARGE = 27;

/** Whether a message's words are emojis and nothing else, which are then shown large. */
export function onlyEmojis(words: string, pictureFor: (name: string) => string | undefined): boolean {
    // What the message box writes between emojis is room, not words
    const pieces = emojiPieces(words.replace(/<br\s*\/?>|&nbsp;/g, " "), pictureFor);
    let count = 0;
    for (const { text, url } of pieces) {
        if (url) {
            count++;
            continue;
        }
        for (const piece of standardEmojiPieces(text)) {
            if (piece.emoji) count++;
            else if (piece.text.trim()) return false;
        }
    }
    return count > 0 && count <= MOST_SHOWN_LARGE;
}
