import type { Readable } from "svelte/store";
import { derived, writable } from "svelte/store";
import { selectedRoomStore } from "../Chat/Stores/SelectRoomStore";
import { windowSize } from "../Stores/CoWebsiteStore";
import { homeNavPlaceStore } from "./HomeNavPlace";
import { COMPACT_INSET_PX, homeRailWidthStore } from "./HomeNavSize";
import type { HomeTab } from "./HomePanelStore";
import { homeNavShownStore, homeTabStore } from "./HomePanelStore";

/**
 * On a computer with the tabs, what a tab opens is a card beside the rail, always of the same width, and a conversation
 * is a second card beside the list of them. Only the conversation can be made wider or narrower.
 */
export const LIST_CARD_PX = 392;
const COMPACT_LIST_CARD_PX = 372;
export const CARD_GAP_PX = 12;
const DISCOVER_CARD_PX = 600;
const CONVERSATION_CARD_PX = 424;
const NARROWEST_CONVERSATION_PX = 320;
/** Below this much room beside the rail, a conversation takes the place of the list. */
const ROOM_FOR_TWO_CARDS_PX = 1120;
/** One card this wide or wider would show the list and the conversation side by side by itself (ChatLayout.ts). */
const WIDEST_SINGLE_CARD_PX = 660;

const CONVERSATION_WIDTH_KEY = "homeConversationWidth";

function readConversationWidth(): number {
    try {
        const kept = Number(localStorage.getItem(CONVERSATION_WIDTH_KEY));
        return Number.isFinite(kept) && kept >= NARROWEST_CONVERSATION_PX ? kept : CONVERSATION_CARD_PX;
    } catch {
        return CONVERSATION_CARD_PX;
    }
}

const conversationWidthStore = writable(readConversationWidth());

/** The tabs are a rail: what they open is a card. */
export const homeCardsStore: Readable<boolean> = derived(
    [homeNavShownStore, homeNavPlaceStore],
    ([$shown, $place]) => $shown && ($place === "floating" || $place === "compact")
);

export interface CardsContext {
    tab: HomeTab;
    /** A conversation is open. */
    conversation: boolean;
    conversationWidth: number;
    /** From where the first card starts to the end of the screen, the gap there left out. */
    room: number;
    /** Beside the compact rail. */
    compact?: boolean;
}

/** How much of the start side the open card or cards take. */
export function cardsWidth({ tab, conversation, conversationWidth, room, compact = false }: CardsContext): number {
    if (tab === "discover") return Math.min(DISCOVER_CARD_PX, room);
    if (tab !== "chats" || !conversation) return Math.min(compact ? COMPACT_LIST_CARD_PX : LIST_CARD_PX, room);
    const wanted = Math.max(NARROWEST_CONVERSATION_PX, conversationWidth);
    if (room < ROOM_FOR_TWO_CARDS_PX) return Math.min(wanted, WIDEST_SINGLE_CARD_PX, room);
    return Math.min(LIST_CARD_PX + CARD_GAP_PX + wanted, room);
}

/** The room beside a computer's rail (HomeNav.svelte), without the gaps on both sides of the cards. */
function roomForCards(windowWidth: number, rail = 96, gap = 16): number {
    return Math.max(0, windowWidth - rail - 2 * gap);
}

export const homeCardsWidthStore: Readable<number> = derived(
    [homeTabStore, selectedRoomStore, conversationWidthStore, windowSize, homeNavPlaceStore, homeRailWidthStore],
    ([$tab, $conversation, $conversationWidth, $windowSize, $place, $railWidth]) =>
        cardsWidth({
            tab: $tab,
            conversation: $conversation !== undefined,
            conversationWidth: $conversationWidth,
            room:
                $place === "compact"
                    ? roomForCards($windowSize.width, $railWidth, COMPACT_INSET_PX)
                    : roomForCards($windowSize.width),
            compact: $place === "compact",
        })
);

/** The conversation dragged to a width, given for all the cards together, as they are on screen. Kept on this device. */
export function resizeConversation(cardsPx: number, windowWidth: number): void {
    const two = roomForCards(windowWidth) >= ROOM_FOR_TWO_CARDS_PX;
    const width = Math.max(NARROWEST_CONVERSATION_PX, Math.round(cardsPx - (two ? LIST_CARD_PX + CARD_GAP_PX : 0)));
    conversationWidthStore.set(width);
    try {
        localStorage.setItem(CONVERSATION_WIDTH_KEY, String(width));
    } catch {
        // Kept until the page is left.
    }
}

/** All of the screen, or back to the usual width. */
export function toggleWideConversation(currentPx: number, windowWidth: number): void {
    const room = roomForCards(windowWidth);
    const usual = CONVERSATION_CARD_PX + (room >= ROOM_FOR_TWO_CARDS_PX ? LIST_CARD_PX + CARD_GAP_PX : 0);
    resizeConversation(currentPx > usual + 1 ? usual : room, windowWidth);
}
