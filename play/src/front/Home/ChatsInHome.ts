import type { Readable, Unsubscriber } from "svelte/store";
import { derived } from "svelte/store";
import { focusChatSearchRequest } from "../Chat/Components/Header/ChatHeaderNewMenu";
import { chatSearchBarValue, chatSearchOpenStore, inviteCardRequestStore, navChat } from "../Chat/Stores/ChatStore";
import { chatChipStore } from "./ChatChips";
import { homeNavShownStore } from "./HomePanelStore";
import { homeSheetStore } from "./HomeSheets";

const askedOfChats: Readable<{ people: boolean; search: string | undefined; invite: boolean }> = derived(
    [homeNavShownStore, navChat, focusChatSearchRequest, chatSearchBarValue, inviteCardRequestStore],
    ([$shown, $navChat, $focusSearch, $search, $invite]) => ({
        people: $shown && $navChat.key === "users",
        search: $shown && ($focusSearch || $search !== "") ? $search : undefined,
        invite: $shown && $invite,
    })
);

/**
 * With the tabs, People is one of the chips over the chats, and there is one search and one invitation for everything.
 * Whatever still asks the chat for its own gets those.
 */
export function followChatRequests(): Unsubscriber {
    return askedOfChats.subscribe(({ people, search, invite }) => {
        if (people) {
            chatChipStore.set("people");
            navChat.switchToChat();
        }
        if (search !== undefined) {
            focusChatSearchRequest.set(false);
            chatSearchBarValue.set("");
            chatSearchOpenStore.set(false);
            homeSheetStore.set({ kind: "search", query: search });
        }
        if (invite) {
            inviteCardRequestStore.set(false);
            homeSheetStore.set({ kind: "invite" });
        }
    });
}
