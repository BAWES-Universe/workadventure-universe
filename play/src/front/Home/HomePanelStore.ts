import { derived, get, writable } from "svelte/store";
import { chatVisibilityStore } from "../Stores/ChatStore";

/** The five places of the app, in the order they are shown (HomeNav.svelte). */
export const HOME_TABS = ["chats", "space", "map", "discover", "you"] as const;
export type HomeTab = (typeof HOME_TABS)[number];
/** The ones with a panel of their own (HomePanel.svelte). Chats is the chat, Map is the map with nothing over it. */
export type HomePanelTab = Exclude<HomeTab, "chats" | "map">;

/** The room has a chat. Known before its map loads (GameManager.ts), and again with each other room (GameScene.ts). */
export const roomHasChatStore = writable(false);

/** The tabs are on this page (set by HomeNav.svelte). Without them everything is where it always was. */
export const homeNavShownStore = writable(false);

/** The panel that is open, if any. Open and close it with HomeTabs.ts. */
export const homePanelStore = writable<HomePanelTab | undefined>(undefined);

// One panel at a time: the chat opens from many places (a message, a person's card), and takes the place of a panel.
// For the page's whole life, as the stores are.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
chatVisibilityStore.subscribe((visible) => {
    if (visible) homePanelStore.set(undefined);
});

/** The chat, or the panel of a tab, is open: they take the same place. */
export const chatOrPanelOpenStore = derived(
    [chatVisibilityStore, homePanelStore],
    ([$chatVisible, $panel]) => $chatVisible || $panel !== undefined
);

/** The tab that is open. */
export const homeTabStore = derived(
    [chatVisibilityStore, homePanelStore],
    ([$chatVisible, $panel]): HomeTab => ($chatVisible ? "chats" : $panel ?? "map")
);

// The tab that was open until now. It follows once the page has been drawn again, so that while it is, both are known.
let openUntilNow: HomeTab = "map";
// eslint-disable-next-line svelte/no-ignored-unsubscribe
homeTabStore.subscribe((tab) => {
    setTimeout(() => (openUntilNow = tab));
});

/**
 * How long a page takes to slide in or out, for a transition that starts now. From one tab to another nothing slides: the
 * new page is there at once, in the same place. Only the first one slides in, and the last one out.
 */
export function pageSlideMs(): number {
    return openUntilNow !== "map" && get(homeTabStore) !== "map" ? 0 : 200;
}
