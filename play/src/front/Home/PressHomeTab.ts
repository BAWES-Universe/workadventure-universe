import { get } from "svelte/store";
import { leaveChat } from "../Chat/ChatBack";
import { bricksPageOpenStore, findGroupOpenStore, navChat } from "../Chat/Stores/ChatStore";
import { selectedRoomStore } from "../Chat/Stores/SelectRoomStore";
import { activeSubMenuStore, menuVisiblilityStore } from "../Stores/MenuStore";
import { modalVisibilityStore } from "../Stores/ModalStore";
import { chatChipStore } from "./ChatChips";
import type { HomeTab } from "./HomePanelStore";
import { homeTabStore } from "./HomePanelStore";
import { walkInHere } from "./HomeRooms";
import { openHomeTab } from "./HomeTabs";
import { homeUniverseStore } from "./HomeUniverse";
import { lookingInStore } from "./LookIn";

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
 * A press on a tab. Map takes the player to their place: whoever only looks in walks in. The chat opens where it was left;
 * Chats pressed again goes back to all chats, Space from a universe's page to every place. On a computer the panel lies
 * over the map, and pressing the tab that is open closes it.
 */
export function pressHomeTab(tab: HomeTab, closesWhenOpen: boolean): void {
    if (!closesWhenOpen && get(modalVisibilityStore)) {
        // On a phone a page of Orbit lies over the tab it was opened from: any tab leaves it.
        modalVisibilityStore.set(false);
        if (get(homeTabStore) === tab) return;
    }
    if (tab === "map" && get(lookingInStore)) {
        menuVisiblilityStore.set(false);
        openHomeTab("map");
        walkInHere();
    } else if (get(homeTabStore) !== tab) {
        // As the chat button does: the settings make room for what is opened.
        menuVisiblilityStore.set(false);
        activeSubMenuStore.activateByIndex(0);
        openHomeTab(tab);
    } else if (tab === "chats" && !onAllChats()) {
        leaveChat();
        bricksPageOpenStore.set(false);
        findGroupOpenStore.set(false);
        navChat.switchToChat();
    } else if (tab === "chats" && get(chatChipStore) !== "all") {
        chatChipStore.set("all");
    } else if (tab === "space" && get(homeUniverseStore)) {
        homeUniverseStore.close();
    } else if (closesWhenOpen) {
        openHomeTab("map");
    }
}
