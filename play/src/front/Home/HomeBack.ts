import type { Readable } from "svelte/store";
import { derived, get } from "svelte/store";
import { chatDepthStore, closeChatLevel } from "../Chat/ChatBack";
import { bricksPageOpenStore, findGroupOpenStore } from "../Chat/Stores/ChatStore";
import { menuVisiblilityStore } from "../Stores/MenuStore";
import { homeNavShownStore, homeTabStore } from "./HomePanelStore";
import { homeSheetCountStore, homeSheetStore } from "./HomeSheets";
import { homeUniverseStore } from "./HomeUniverse";

/**
 * What Back (Android's button or gesture, the browser's) goes back over, one at a time and the one on top first: a page
 * or a question over everything, the settings, a universe's page, a page of the chats, a conversation and what is open in
 * it. Without the tabs it is the chat alone, as it always was (ChatHistory.ts).
 */

/** What is open in the tab itself: nothing of a tab that is not on screen, as Back would close it unseen. */
const pageStore: Readable<"universe" | "chatPage" | undefined> = derived(
    [homeTabStore, homeUniverseStore, bricksPageOpenStore, findGroupOpenStore, chatDepthStore],
    ([$tab, $universe, $bricks, $findGroup, $chatDepth]) => {
        if ($tab === "space" && $universe) return "universe";
        if ($tab === "chats" && $chatDepth === 0 && ($bricks || $findGroup)) return "chatPage";
        return undefined;
    }
);

export const backDepthStore: Readable<number> = derived(
    [chatDepthStore, homeNavShownStore, pageStore, menuVisiblilityStore, homeSheetCountStore],
    ([$chatDepth, $home, $page, $menu, $sheets]) =>
        $chatDepth + ($home ? ($page ? 1 : 0) + ($menu ? 1 : 0) + $sheets : 0)
);

/** Closes what is on top. */
export function goBackOne(): void {
    if (!get(homeNavShownStore)) {
        closeChatLevel();
        return;
    }
    if (get(homeSheetCountStore) > 0) {
        homeSheetStore.back();
        return;
    }
    if (get(menuVisiblilityStore)) {
        menuVisiblilityStore.set(false);
        return;
    }
    switch (get(pageStore)) {
        case "universe":
            homeUniverseStore.close();
            return;
        case "chatPage":
            bricksPageOpenStore.set(false);
            findGroupOpenStore.set(false);
            return;
        default:
            closeChatLevel();
    }
}
