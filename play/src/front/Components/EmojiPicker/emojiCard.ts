// Tapping a universe's own emoji in a message shows it bigger, with its name. One card at a time.

import { get } from "svelte/store";
import type { ActionReturn } from "svelte/action";
import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
import { refreshStaleUniverseEmojis, universeEmojis } from "./customEmoji";
import { emojiUniverseFor } from "./customEmojiHtml";
import EmojiCard from "./EmojiCard.svelte";

let open: { card: EmojiCard; anchor: HTMLImageElement } | undefined;

export function closeEmojiCard(): void {
    open?.card.$destroy();
    open = undefined;
}

function show(anchor: HTMLImageElement, message: ChatMessageContent): void {
    const again = open?.anchor === anchor;
    closeEmojiCard();
    if (again) return;
    const typed = anchor.alt;
    // The names of one's universes may have changed since the list was read
    refreshStaleUniverseEmojis();
    const card = new EmojiCard({
        target: document.body,
        props: {
            anchor,
            picture: anchor.src,
            name: typed,
            universeId: emojiUniverseFor(message, get(universeEmojis), typed.replace(/:/g, "")),
            onClose: closeEmojiCard,
        },
    });
    open = { card, anchor };
}

/** On a message's words: a tap, Enter or Space on one of its emojis opens its card. */
export function emojiCards(node: HTMLElement, content: ChatMessageContent): ActionReturn<ChatMessageContent> {
    let message = content;
    function onUse(event: Event) {
        const anchor = event.target instanceof Element ? event.target.closest("img.custom-emoji") : null;
        if (!(anchor instanceof HTMLImageElement)) return;
        if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        show(anchor, message);
    }
    node.addEventListener("click", onUse);
    node.addEventListener("keydown", onUse);
    return {
        update(changed) {
            message = changed;
        },
        destroy() {
            node.removeEventListener("click", onUse);
            node.removeEventListener("keydown", onUse);
            if (open && node.contains(open.anchor)) closeEmojiCard();
        },
    };
}
