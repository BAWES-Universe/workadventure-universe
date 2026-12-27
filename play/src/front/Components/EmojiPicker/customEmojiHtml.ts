// Draws ":name:" in a message's words as the emoji's picture, where the words are words: not in code, and not in a
// link's text. Given HTML that is already cleaned; the only elements added are pictures built here.

import { findEmojiNames } from "../../../common/CustomEmoji";
import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
import type { UniverseEmojis } from "./customEmoji";

const LEFT_ALONE = "code, pre, a";

/**
 * The picture a ":name:" of a message is drawn with. Nearby, the universe's emoji of that name. A Matrix message says
 * which emoji it meant: from this universe it is drawn while it still exists (removed, it reads as its name); from
 * another it is drawn from the copy on the chat's server.
 */
export function emojiPictureFor(message: ChatMessageContent, universe: UniverseEmojis | undefined) {
    return (name: string): string | undefined => {
        const carried = message.emoticons?.[name];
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

/** `pictureFor` gives the address to draw a name with, or undefined to leave the words as they are. */
export function drawCustomEmojis(html: string, pictureFor: (name: string) => string | undefined): string {
    if (!/:[a-z0-9_]{2,32}:/.test(html)) return html;
    // A template's content is inert: nothing in it loads or runs while it is read
    const template = document.createElement("template");
    template.innerHTML = html;
    const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);

    let drawn = false;
    for (const text of texts) {
        if (text.parentElement?.closest(LEFT_ALONE)) continue;
        const words = text.data;
        const pieces: (string | HTMLImageElement)[] = [];
        let kept = 0;
        for (const { name, start, end } of findEmojiNames(words, (candidate) => !!pictureFor(candidate))) {
            const typed = words.slice(start, end);
            const picture = document.createElement("img");
            picture.className = "custom-emoji";
            picture.setAttribute("src", pictureFor(name) ?? "");
            picture.setAttribute("alt", typed);
            picture.setAttribute("title", typed);
            // It opens the emoji's card
            picture.setAttribute("tabindex", "0");
            picture.setAttribute("role", "button");
            pieces.push(words.slice(kept, start), picture);
            kept = end;
        }
        if (pieces.length === 0) continue;
        pieces.push(words.slice(kept));
        text.replaceWith(...pieces);
        drawn = true;
    }
    return drawn ? template.innerHTML : html;
}
