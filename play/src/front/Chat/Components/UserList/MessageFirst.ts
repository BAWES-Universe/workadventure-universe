import { friendsStore } from "../../Stores/FriendsStore";
import { openDirectChatRoom } from "../../Utils";
import { friendErrorText, showFriendNotice } from "./FriendActions";

/** "Message first": write to someone whose friend request is waiting, before answering it. */
export async function messageFirst(uuid: string, userName: string): Promise<void> {
    try {
        const answer = await friendsStore.messageFirst(uuid);
        if (answer.error) {
            showFriendNotice(friendErrorText(answer.error, userName));
            return;
        }
        await openDirectChatRoom(answer.chatId);
    } catch (e) {
        console.error("Friends: could not message first", e);
        showFriendNotice(friendErrorText(e instanceof Error ? e.message : "", userName));
    }
}
