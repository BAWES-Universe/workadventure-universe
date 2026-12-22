import { get } from "svelte/store";
import { leaveChat } from "../Chat/ChatBack";
import { openChat } from "../Chat/openChat";
import { bricksPageOpenStore, findGroupOpenStore, navChat } from "../Chat/Stores/ChatStore";
import { selectedRoomStore } from "../Chat/Stores/SelectRoomStore";
import { activeSubMenuStore, menuVisiblilityStore, openedMenuStore } from "../Stores/MenuStore";
import { chatVisibilityStore } from "../Stores/ChatStore";
import type { HomeTab } from "./HomePanelStore";
import { homePanelStore, homeTabStore } from "./HomePanelStore";

export function openHomeTab(tab: HomeTab): void {
    openedMenuStore.closeAll();
    if (tab === "chats") {
        navChat.switchToChat();
        openChat("button");
        return;
    }
    chatVisibilityStore.set(false);
    homePanelStore.set(tab === "map" ? undefined : tab);
}

/** Whether the chat shows the list of all chats, not a conversation or another of its pages. */
function onAllChats(): boolean {
    return (
        get(selectedRoomStore) === undefined &&
        !get(bricksPageOpenStore) &&
        !get(findGroupOpenStore) &&
        get(navChat).key === "chat"
    );
}

/**
 * A press on a tab. The chat opens where it was left; Chats pressed again goes back to all chats. On a computer the
 * panel lies over the map, and pressing the tab that is open closes it.
 */
export function pressHomeTab(tab: HomeTab, closesWhenOpen: boolean): void {
    if (get(homeTabStore) !== tab) {
        // As the chat button does: the settings make room for what is opened.
        menuVisiblilityStore.set(false);
        activeSubMenuStore.activateByIndex(0);
        openHomeTab(tab);
    } else if (tab === "chats" && !onAllChats()) {
        leaveChat();
        bricksPageOpenStore.set(false);
        findGroupOpenStore.set(false);
        navChat.switchToChat();
    } else if (closesWhenOpen) {
        openHomeTab("map");
    }
}
