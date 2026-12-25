import { openChat } from "../Chat/openChat";
import { navChat } from "../Chat/Stores/ChatStore";

/** Everyone one may know about: the People page of the chats. */
export function openPeople(): void {
    navChat.switchToUserList();
    openChat("button");
}
