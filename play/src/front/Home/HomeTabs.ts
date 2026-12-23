import { openChat } from "../Chat/openChat";
import { navChat } from "../Chat/Stores/ChatStore";
import { openedMenuStore } from "../Stores/MenuStore";
import { chatVisibilityStore } from "../Stores/ChatStore";
import type { HomeTab } from "./HomePanelStore";
import { homePanelStore } from "./HomePanelStore";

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
