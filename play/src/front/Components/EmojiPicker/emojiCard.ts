// An emoji in a message, as Discord has it: resting a mouse on it shows its name, and a click or a tap opens its card.
// One card at a time.

import { get } from "svelte/store";
import type { ActionReturn } from "svelte/action";
import type { ChatMessageContent } from "../../Chat/Connection/ChatConnection";
import { refreshStaleUniverseEmojis, universeEmojis } from "./customEmoji";
import { emojiUniverseFor } from "./customEmojiHtml";
import { emojiNames, loadEmojiNames, typedName } from "./standardEmoji";
import EmojiCard from "./EmojiCard.svelte";

const EMOJI = "img.custom-emoji, span.standard-emoji";
const REST_MS = 300;

let open: { card: EmojiCard; anchor: HTMLElement; hint: boolean } | undefined;
// What was asked for last: an answer that comes after something else was asked for is left
let asked = 0;
let resting: ReturnType<typeof setTimeout> | undefined;

// The message's quick bar makes way for the card
function mark(anchor: HTMLElement, shown: boolean): void {
    anchor.closest("#message")?.toggleAttribute("data-emoji-card", shown);
}

export function closeEmojiCard(): void {
    asked++;
    clearTimeout(resting);
    if (open) mark(open.anchor, false);
    open?.card.$destroy();
    open = undefined;
}

interface Shown {
    picture?: string;
    char?: string;
    name: string;
    from?: "standard" | "here" | "elsewhere";
    universe?: { id: string; name: string };
}

function cardFor(anchor: HTMLElement, message: ChatMessageContent): Shown {
    if (anchor instanceof HTMLImageElement) {
        const universe = get(universeEmojis);
        const universeId = emojiUniverseFor(message, universe, anchor.alt.replace(/:/g, ""));
        return {
            picture: anchor.src,
            name: anchor.alt,
            from: universeId ? (universeId === universe?.universeId ? "here" : "elsewhere") : undefined,
            // Named only to a member of that universe
            universe: universe?.memberOf?.find((member) => member.id === universeId),
        };
    }
    const char = anchor.textContent ?? "";
    return { char, name: typedName(get(emojiNames), char), from: "standard" };
}

async function show(anchor: HTMLElement, message: ChatMessageContent, hint: boolean): Promise<void> {
    closeEmojiCard();
    const mine = asked;
    if (anchor instanceof HTMLImageElement) {
        // The names of one's universes may have changed since the list was read
        refreshStaleUniverseEmojis();
    } else {
        await loadEmojiNames();
        if (mine !== asked || !anchor.isConnected) return;
    }
    const { universe, ...shown } = cardFor(anchor, message);
    // Set once it is known that this person can open Orbit
    const openUniverse = undefined as (() => void) | undefined;
    const card = new EmojiCard({
        target: document.body,
        props: { anchor, hint, onClose: closeEmojiCard, universeName: universe?.name, openUniverse, ...shown },
    });
    open = { card, anchor, hint };
    mark(anchor, true);
    if (hint || !universe) return;
    // Orbit's side of the game is large and only needed for a card that names a universe
    const orbit = await import("../../external-modules/admin-api/index");
    if (open?.card !== card || !orbit.canOpenOrbit()) return;
    card.$set({
        openUniverse: () => orbit.openOrbitPage(`/admin/universes/${encodeURIComponent(universe.id)}`),
    });
}

/** On a message's words: what a mouse, a tap, Enter or Space on one of its emojis shows. */
export function emojiCards(node: HTMLElement, content: ChatMessageContent): ActionReturn<ChatMessageContent> {
    let message = content;
    const emojiAt = (target: EventTarget | null) =>
        target instanceof Element ? target.closest<HTMLElement>(EMOJI) : null;

    function onUse(event: Event) {
        const anchor = emojiAt(event.target);
        if (!anchor) return;
        if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        // A second tap on the same emoji closes its card
        if (open?.anchor === anchor && !open.hint) closeEmojiCard();
        else show(anchor, message, false).catch(console.warn);
    }

    function onPointerOver(event: PointerEvent) {
        const anchor = emojiAt(event.target);
        // A finger has no resting: its tap opens the card
        if (!anchor || event.pointerType !== "mouse" || open?.anchor === anchor) return;
        clearTimeout(resting);
        resting = setTimeout(() => {
            if (!open || open.hint) show(anchor, message, true).catch(console.warn);
        }, REST_MS);
    }

    function onPointerOut(event: PointerEvent) {
        if (!emojiAt(event.target) || event.pointerType !== "mouse") return;
        clearTimeout(resting);
        // Also a hint still waiting for the names
        if (!open) asked++;
        else if (open.hint) closeEmojiCard();
    }

    node.addEventListener("click", onUse);
    node.addEventListener("keydown", onUse);
    node.addEventListener("pointerover", onPointerOver);
    node.addEventListener("pointerout", onPointerOut);
    return {
        update(changed) {
            message = changed;
        },
        destroy() {
            node.removeEventListener("click", onUse);
            node.removeEventListener("keydown", onUse);
            node.removeEventListener("pointerover", onPointerOver);
            node.removeEventListener("pointerout", onPointerOut);
            if (open && node.contains(open.anchor)) closeEmojiCard();
        },
    };
}
