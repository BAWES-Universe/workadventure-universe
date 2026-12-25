import { derived, get, writable } from "svelte/store";
import { windowSize } from "../Stores/CoWebsiteStore";
import { localUserStore } from "../Connection/LocalUserStore";
import { mapEditorToolbarInUseStore } from "../Stores/MapEditorStore";
import { DESKTOP_LAYOUT_MIN_WIDTH } from "../Stores/BarInViewStore";
import { openHereSheetUpStore } from "../Stores/OpenHereSheetStore";
import { homeNavPlaceStore } from "../Home/HomeNavPlace";
import { COMPACT_INSET_PX, homeRailWidthStore } from "../Home/HomeNavSize";
import { chatOrPanelOpenStore, homeNavShownStore } from "../Home/HomePanelStore";
import { homeCardsStore } from "../Home/HomeCards";
import { chatSheetLayoutStore } from "./ChatSheetStore";

export const chatSidebarWidthStore = writable(localUserStore.getChatSideBarWidth());

// Not unsubscribing is ok, this is a singleton.
//eslint-disable-next-line svelte/no-ignored-unsubscribe
chatSidebarWidthStore.subscribe((value) => {
    // The cards of the tabs have their own width (HomeCards.ts): the one a person gave the chat waits for it.
    if (!get(homeCardsStore)) localUserStore.setChatSideBarWidth(value);
});

/** On a desktop (1024px and wider) the chat floats this far off the screen's edges (chat.scss). */
export const CHAT_FLOAT_INSET = 16;

/** How far the chat sits from the start edge, the rail of tabs included: what sits beside it adds this to its width. */
export const chatFloatInsetStore = derived(
    [windowSize, homeRailWidthStore, homeNavShownStore, homeNavPlaceStore],
    ([$windowSize, $homeRailWidth, $tabs, $place]) =>
        $homeRailWidth +
        ($windowSize.width >= DESKTOP_LAYOUT_MIN_WIDTH
            ? CHAT_FLOAT_INSET
            : $tabs && $place === "compact"
            ? COMPACT_INSET_PX
            : 0)
);

/** Below this much room beside the chat, the bar and the zoom column are hidden. */
export const MIN_ROOM_FOR_ACTION_BAR = 285;

/**
 * Whether the chat (or editing a room) leaves too little room for the bar. On a desktop the chat floats over the game
 * under the bar and never pushes it, so however wide it is, the bar, Express and the zoom column stay where they are
 * (it may cover the column; closing or narrowing the chat shows it again). Only phones and small windows, where what is
 * beside the chat starts where it ends, count the chat's width. Editing a room on a phone or a small window hides the
 * bar until Done: the editor's panel floats over the map and would cover it. On a desktop the editor floats on the
 * right and the bar keeps its place.
 */
export function chatLeavesNoRoomForBar(
    windowWidth: number,
    chatVisible: boolean,
    chatWidth: number,
    chatFloatInset: number,
    editingRoom: boolean
): boolean {
    if (!chatVisible && !editingRoom) {
        return false;
    }
    if (editingRoom && windowWidth < DESKTOP_LAYOUT_MIN_WIDTH) {
        return true;
    }
    const chatPushesGame = chatVisible && windowWidth < DESKTOP_LAYOUT_MIN_WIDTH;
    return windowWidth - (chatPushesGame ? chatWidth + chatFloatInset : 0) < MIN_ROOM_FOR_ACTION_BAR;
}

export const hideActionBarStoreBecauseOfChatBar = derived(
    [
        chatOrPanelOpenStore,
        chatSidebarWidthStore,
        windowSize,
        mapEditorToolbarInUseStore,
        chatFloatInsetStore,
        chatSheetLayoutStore,
        openHereSheetUpStore,
    ],
    ([
        $chatOrPanelOpen,
        $chatSidebarWidthStore,
        $windowSize,
        $mapEditorToolbarInUseStore,
        $chatFloatInsetStore,
        $chatSheetLayout,
        $openHereSheetUp,
    ]) => {
        // On a phone held upright the chat, or a tab's panel, is a sheet over the bottom of the screen: the bar goes
        // while it is open, and comes back when it closes. Files and links open in a sheet of the same kind, which does
        // the same. (With the tabs, the bar rides above the sheet instead: ActionBar.svelte.)
        if (($chatOrPanelOpen && $chatSheetLayout) || $openHereSheetUp) {
            return true;
        }
        return chatLeavesNoRoomForBar(
            $windowSize.width,
            $chatOrPanelOpen,
            $chatSidebarWidthStore,
            $chatFloatInsetStore,
            $mapEditorToolbarInUseStore
        );
    }
);

/**
 * The chat shows its own close button when the bar is hidden because the chat leaves no room for it. On desktops the
 * chat opens under the bar, so the bar's own close stays in reach. With the tabs (HomeNav.svelte) the bar has no chat
 * button at all, so the chat always has its own.
 */
export const chatCarriesItsCloseStore = derived(
    [hideActionBarStoreBecauseOfChatBar, homeNavShownStore],
    ([$hideActionBar, $homeNavShown]) => $hideActionBar || $homeNavShown
);
