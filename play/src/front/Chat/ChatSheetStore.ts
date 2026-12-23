import { derived, get, writable } from "svelte/store";
import { mobileLayoutStore } from "../Stores/MobileLayoutStore";
import { windowSize } from "../Stores/CoWebsiteStore";
import { chatVisibilityStore } from "../Stores/ChatStore";
import { parseChatSheetRest, type ChatSheetRest } from "./ChatSheetSizes";

/**
 * On a phone held upright the chat is a sheet that rises from the bottom of the screen, with the videos above it.
 * Phones on their side, tablets and desktops keep the chat beside the game. Upright is the same rule as the window's
 * (a square screen counts as upright), so the two sheets are never split between a sheet and a side panel.
 */
export const chatSheetLayoutStore = derived(
    [mobileLayoutStore, windowSize],
    ([$mobileLayout, $windowSize]) => $mobileLayout && $windowSize.portrait
);

/** Where the sheet was left is kept on this device, so it opens there after a reload too. */
const CHAT_SHEET_REST_KEY = "chatSheetRest";
/** With the tabs (HomeNav.svelte) a page takes all but a strip of the map until a person drags it lower. */
const HOME_SHEET_REST_KEY = "homeSheetRest";
let restKey = CHAT_SHEET_REST_KEY;
/** Where a sheet rests until a person put it somewhere. */
let restAtFirst: ChatSheetRest = "half";

/**
 * Where the sheet rests: a snap, or the share of the screen a person dragged it to. Kept while the chat is closed, so
 * it opens where it was left.
 */
export const chatSheetSnapStore = writable<ChatSheetRest>(readKeptRest() ?? restAtFirst);

function readKeptRest(): ChatSheetRest | undefined {
    try {
        return parseChatSheetRest(localStorage.getItem(restKey));
    } catch {
        return undefined;
    }
}

/** The tabs came or went: their pages and the chat's own sheet each remember where they were left. */
export function restSheetsAs(kind: "chat" | "home"): void {
    restKey = kind === "home" ? HOME_SHEET_REST_KEY : CHAT_SHEET_REST_KEY;
    restAtFirst = kind === "home" ? "full" : "half";
    chatSheetSnapStore.set(readKeptRest() ?? restAtFirst);
}

/** The sheet opens again on purpose after it was lowered for something else ("Show everyone", a file): readable. */
export function raiseLoweredSheet(): void {
    if (get(chatSheetSnapStore) === "peek") chatSheetSnapStore.set(restAtFirst);
}

/** A person put the sheet somewhere (drag or tap on its handle): it rests there, and opens there after a reload. */
export function keepChatSheetRest(rest: ChatSheetRest): void {
    chatSheetSnapStore.set(rest);
    try {
        localStorage.setItem(restKey, String(rest));
    } catch {
        // Storage blocked (private mode): it is still kept until the page reloads.
    }
}

/** The chat's own sheet height on screen right now (it follows a drag), 0 while there is no chat sheet. */
export const chatOwnSheetHeightStore = writable(0);

/** The same for the Open here window's sheet (files and links on a phone), which is built the same way. */
export const openHereSheetHeightStore = writable(0);

/** The same for the sheet of the Space, Discover and You tabs (HomePanel.svelte). */
export const homeSheetHeightStore = writable(0);

/** The strip that names the room above a sheet, with the microphone, the camera and Leave (RoomStrip.svelte). */
export const roomStripHeightStore = writable(0);

/** The height of the tallest sheet on screen, the chat's, a tab's or the window's. */
export const tallestSheetHeightStore = derived(
    [chatOwnSheetHeightStore, openHereSheetHeightStore, homeSheetHeightStore],
    ([$chatHeight, $windowHeight, $homeHeight]) => Math.max($chatHeight, $windowHeight, $homeHeight)
);

/** What a sheet covers, with the room's strip on top of it: the videos fit above it. */
export const chatSheetHeightStore = derived(
    [tallestSheetHeightStore, roomStripHeightStore],
    ([$sheetHeight, $stripHeight]) => ($sheetHeight > 0 ? $sheetHeight + $stripHeight : 0)
);

/** A sheet is open: the videos share the space above it, with no room to show one of them big. */
export const chatSheetOpenStore = derived(chatSheetHeightStore, ($height) => $height > 0);

/** Where the chat rested before a file took the screen above it, so it goes back there when the file goes. */
let chatRestBeforeFile: ChatSheetRest | undefined;

/**
 * A file tapped in the chat shows above it: the chat sheet drops to its lowest height, so the window has the room. Only
 * for a chat that is open as the sheet; a closed chat keeps the height it was left at.
 */
export function lowerChatSheet(): void {
    if (!get(chatVisibilityStore) || !get(chatSheetLayoutStore)) return;
    chatRestBeforeFile ??= get(chatSheetSnapStore);
    chatSheetSnapStore.set("peek");
}

/** The file is gone: the chat goes back to where it was, unless a person moved it since. */
export function restoreChatAfterFile(): void {
    if (chatRestBeforeFile === undefined) return;
    const rest = chatRestBeforeFile;
    chatRestBeforeFile = undefined;
    if (get(chatSheetSnapStore) === "peek") chatSheetSnapStore.set(rest);
}
