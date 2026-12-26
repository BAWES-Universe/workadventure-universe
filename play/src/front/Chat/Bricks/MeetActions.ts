import { get } from "svelte/store";
import { friendsStore, type FriendsState } from "../Stores/FriendsStore";
import { openDirectChatRoom } from "../Utils";

/** How long to wait for the friends list to show a friendship that was just made. */
const FRIEND_WAIT_MS = 10_000;

export function friendOf(state: FriendsState, uuid: string) {
    return state.status === "signedOut" ? undefined : state.list?.friends.find((friend) => friend.uuid === uuid);
}

/** Opens the chat with a friend. Right after "Say yes" the list may still be loading, so it waits for them a moment. */
export async function openChatWithFriend(uuid: string): Promise<void> {
    let chatId = friendOf(get(friendsStore), uuid)?.chatId;
    if (!chatId) {
        chatId = await new Promise<string | undefined>((resolve) => {
            // The store answers while it is being subscribed to, before `stop` exists: it is stopped a tick later
            const settle = (found: string | undefined) => {
                clearTimeout(timer);
                resolve(found);
                queueMicrotask(() => stop());
            };
            const timer = setTimeout(() => settle(undefined), FRIEND_WAIT_MS);
            const stop = friendsStore.subscribe((state) => {
                const found = friendOf(state, uuid)?.chatId;
                if (found) settle(found);
            });
        });
    }
    if (chatId) await openDirectChatRoom(chatId);
}
