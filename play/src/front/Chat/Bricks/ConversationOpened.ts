import { get } from "svelte/store";
import { selectedRoomStore } from "../Stores/SelectRoomStore";

/**
 * Says when a conversation is opened: another one than the one on screen, or that one asked for again. A wide Bricks page
 * can have a Brick or a goal open where the conversation shows, and has to make way for it.
 *
 * The same conversation read again from the chat server (another object, same id) was not asked for, so it says nothing.
 */
export function onConversationOpened(opened: () => void): () => void {
    let last = get(selectedRoomStore);
    let subscribed = false;
    return selectedRoomStore.subscribe((room) => {
        // The first call only says what is selected already
        if (subscribed && room !== undefined && (room === last || room.id !== last?.id)) opened();
        subscribed = true;
        last = room;
    });
}
