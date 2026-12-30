import { writable } from "svelte/store";
import type { Readable } from "svelte/store";
import { leaveChatForBricksPage } from "../../ChatBack";
import { bricksPageOpenStore, navChat } from "../../Stores/ChatStore";
import { askBrickMind, type BrickMindWish } from "../../../external-modules/bots/brickMindWish";

/**
 * Opening a Brick's own page from somewhere else (game #2008): a Brick just made from a template opens on its page, where
 * "Setup required" and "Made from" are. The page lives under the Bricks page, so the chat is left for the list, the Bricks
 * page opens, and it opens that Brick's page when it sees the request (the same way the Apps page is asked for).
 */
const requested = writable<string | undefined>(undefined);
/** Whether that Brick's page was opened from its chat, so its Back returns there. */
let fromChat = false;
/** Whether the chat stayed open beside that page (a wide panel): Back then has nothing to open again. */
let chatKept = false;
/** The Brick whose page waits for the Bricks page to open it. */
export const brickPageRequest: Readable<string | undefined> = { subscribe: requested.subscribe };

/**
 * The Bricks page calls this when it has opened the page for a request. It says whether the page was opened from the
 * Brick's chat (Back then goes back to the chat), once.
 */
export function takeBrickPageRequest(): { backToChat: boolean; chatKept: boolean } {
    const backToChat = fromChat;
    const kept = chatKept;
    fromChat = false;
    chatKept = false;
    requested.set(undefined);
    return { backToChat, chatKept: kept };
}

/**
 * Opens a Brick's page. From the Brick's chat (`backToChat`) the page's Back returns to that chat. On a narrow panel the
 * chat is left for the page, as the page lives under the Bricks page, and opened again from Back; on a wide one the chat
 * stays open on the right beside the page.
 */
export function openBrickPage(brickId: string, options: { backToChat?: boolean } = {}): void {
    const kept = leaveChatForBricksPage();
    navChat.switchToChat();
    bricksPageOpenStore.set(true);
    fromChat = options.backToChat === true;
    chatKept = fromChat && kept;
    requested.set(brickId);
}

/** Opens the Brick's page on its Mind part with this wish (from a key-refused card's button). Nothing is saved by opening it. */
export function openBrickMind(brickId: string, wish: BrickMindWish): void {
    askBrickMind(brickId, wish);
    openBrickPage(brickId, { backToChat: true });
}
