import { openModal } from "svelte-modals";
import { findGroupOpenStore, navChat, peopleViewStore } from "../../Stores/ChatStore";
import CreateFolderModal from "../Room/CreateFolderModal.svelte";
import CreateRoomModal from "../Room/CreateRoomModal.svelte";
import type { NewChatOption } from "./ChatHeaderNewMenu";
import { focusChatSearchRequest } from "./ChatHeaderNewMenu";

/** What each choice behind the chat's "+" does. */
export function startNewChat(option: NewChatOption): void {
    switch (option) {
        case "newMessage":
            // Pick a person on the People tab; its "Send message" opens the existing direct chat flow.
            // The search covers everyone, not only the friends a chip was left on.
            peopleViewStore.set("everyone");
            focusChatSearchRequest.set(true);
            navChat.switchToUserList();
            break;
        case "newGroup":
            openModal(CreateRoomModal, { parentID: undefined });
            break;
        case "findGroup":
            findGroupOpenStore.set(true);
            break;
        case "newFolder":
            openModal(CreateFolderModal, { parentID: undefined });
            break;
    }
}
