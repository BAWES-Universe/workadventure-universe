import type { Readable } from "svelte/store";
import { derived, readable, writable } from "svelte/store";
import { chatSheetLayoutStore, openHereSheetHeightStore } from "../Chat/ChatSheetStore";
import type { SheetSizes } from "../Components/Sheet/BottomSheet";
import { CHAT_SHEET_SIZES } from "../Chat/ChatSheetSizes";
import { selectedRoomStore } from "../Chat/Stores/SelectRoomStore";
import { chatVisibilityStore } from "../Stores/ChatStore";
import { chatBeforeRoomStore } from "./ChatBeforeRoom";
import { homeNavPlaceStore } from "./HomeNavPlace";
import { homeNavShownStore, homeTabStore } from "./HomePanelStore";
import { lookingInStore } from "./LookIn";
import { safeTopStore } from "./SafeArea";

/**
 * How the tabs share an upright phone's screen with the map.
 *
 * Looking in, a tab is a page: Chats starts under the live places and their heading, the others take the whole screen.
 * In a room, a strip of the live map stays above every page, with the people you talk with, the microphone, the camera
 * and Leave; a conversation keeps the bar of it only. The page can be dragged down, away from the map.
 */
const ROW_OF_PLACES_PX = 195;
const STRIP_PX = 132;
const STRIP_WITH_VIDEOS_PX = 154;
const STRIP_OVER_CONVERSATION_PX = 68;
const STRIP_OVER_CONVERSATION_WITH_VIDEOS_PX = 140;
/** The strip's bar (its place, the microphone, the camera, Leave), with the gaps around it. */
export const STRIP_BAR_PX = 62;

/** The five tabs are the floating bar of an upright phone. */
export const phoneTabsStore: Readable<boolean> = derived(
    [homeNavShownStore, homeNavPlaceStore],
    ([$shown, $place]) => $shown && $place === "bar"
);

/** Someone's camera or screen is showing (set by PhoneHud.svelte). */
export const videosOnPhoneStore = writable(false);

/** A conversation is on an upright phone's screen, not the list of them. */
const inConversationStore = derived(
    [phoneTabsStore, chatVisibilityStore, selectedRoomStore],
    ([$phone, $chatVisible, $room]) => $phone && $chatVisible && $room !== undefined
);

/** The bar of tabs steps aside for what takes the whole screen: a conversation, a file or a page. */
export const homeBarAwayStore: Readable<boolean> = derived(
    [inConversationStore, openHereSheetHeightStore],
    ([$inConversation, $openHere]) => $inConversation || $openHere > 0
);

export interface PhonePage {
    /** How much of the top of the screen a page leaves free at its full height, in px. */
    top: number;
    /** The page stays at that height: there is no map of your own above it to drag it away from. */
    fixed: boolean;
}

export function phonePage(context: {
    tabs: boolean;
    lookingIn: boolean;
    chats: boolean;
    inConversation: boolean;
    videos: boolean;
    safeTop: number;
}): PhonePage {
    const { tabs, lookingIn, chats, inConversation, videos, safeTop } = context;
    if (!tabs) return { top: 0, fixed: false };
    // A broadcast reaches someone who only looks in too: it shows in the same strip.
    if (lookingIn && !videos) {
        return { top: chats && !inConversation ? ROW_OF_PLACES_PX + safeTop : 0, fixed: true };
    }
    const strip = inConversation
        ? videos
            ? STRIP_OVER_CONVERSATION_WITH_VIDEOS_PX
            : STRIP_OVER_CONVERSATION_PX
        : videos
        ? STRIP_WITH_VIDEOS_PX
        : STRIP_PX;
    return { top: strip + safeTop, fixed: lookingIn };
}

export const phonePageStore: Readable<PhonePage> = derived(
    [
        phoneTabsStore,
        lookingInStore,
        homeTabStore,
        inConversationStore,
        videosOnPhoneStore,
        safeTopStore,
        chatBeforeRoomStore,
    ],
    ([$tabs, $lookingIn, $tab, $inConversation, $videos, $safeTop, $roomOnItsWay]) =>
        phonePage({
            tabs: $tabs,
            // There is no map of your own yet, or it did not open.
            lookingIn: $lookingIn || $roomOnItsWay,
            chats: $tab === "chats",
            inConversation: $inConversation,
            videos: $videos,
            safeTop: $safeTop,
        })
);

const pageInFrontStore: Readable<boolean> = readable(true, (set) => {
    if (typeof document === "undefined") return;
    const look = () => set(document.visibilityState !== "hidden");
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
});

/** The room is in view: beside what is open on a computer, and on a phone only without a page over it. */
export const roomInViewStore: Readable<boolean> = derived(
    [phoneTabsStore, homeTabStore, pageInFrontStore],
    ([$phone, $tab, $inFront]) => $inFront && (!$phone || $tab === "map")
);

/** The heights of the sheet a tab opens in. Without the tabs, the chat's own as ever. */
export const homeSheetSizesStore: Readable<SheetSizes> = derived(phonePageStore, ($page) =>
    $page.top === 0 ? CHAT_SHEET_SIZES : { ...CHAT_SHEET_SIZES, topGap: $page.top }
);

/** The row of live places shows above the chats (PlaceWindows.svelte): looking in, on an upright phone. */
export const placesAboveChatsStore: Readable<boolean> = derived(
    [chatSheetLayoutStore, phonePageStore, homeTabStore, inConversationStore],
    ([$upright, $page, $tab, $inConversation]) =>
        $upright && $page.fixed && $page.top > 0 && $tab === "chats" && !$inConversation
);
