import { get } from "svelte/store";
import LL from "../../../i18n/i18n-svelte";
import { warningMessageStore } from "../../Stores/ErrorStore";
import { friendsStore, type FriendsState } from "../Stores/FriendsStore";
import { openDirectChatRoom } from "../Utils";

/** How long to wait for the friends list to show a friendship that was just made. */
const FRIEND_WAIT_MS = 10_000;

export function friendOf(state: FriendsState, uuid: string) {
    return state.status === "signedOut" ? undefined : state.list?.friends.find((friend) => friend.uuid === uuid);
}

/**
 * Opens the chat with a friend. Right after "Say yes" the list may still be loading, so it waits for them a moment.
 * False when the list still doesn't show them: the caller keeps a way to try again.
 */
export async function openChatWithFriend(uuid: string): Promise<boolean> {
    let chatId = friendOf(get(friendsStore), uuid)?.chatId;
    if (!chatId) {
        // A list that failed to load is asked for again now, not at its next retry
        friendsStore.refresh();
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
    if (!chatId) {
        // The button that was tapped stays, to try again
        warningMessageStore.addWarningMessage(get(LL).chat.chatsStillLoading());
        return false;
    }
    // A chat that would not open says so itself
    return (await openDirectChatRoom(chatId)) !== undefined;
}
