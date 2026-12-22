import type { Readable } from "svelte/store";
import { derived, readable } from "svelte/store";
import type { ChatConnectionInterface, ChatRoom } from "../Connection/ChatConnection";

function sumUnread(rooms: Readable<ChatRoom[]>): Readable<number> {
    return derived(
        rooms,
        ($rooms, set) => {
            const counts = $rooms.length > 0 ? $rooms.map((room) => room.unreadNotificationCount) : [readable(0)];
            return derived(counts, ($counts) => $counts.reduce((total, count) => total + count, 0)).subscribe(set);
        },
        0
    );
}

/** Unread messages in every saved conversation: rooms, direct chats and invitations. */
export function unreadCountOf(connection: ChatConnectionInterface): Readable<number> {
    return derived(
        [sumUnread(connection.rooms), sumUnread(connection.directRooms), sumUnread(connection.invitations)],
        ([$rooms, $directRooms, $invitations]) => $rooms + $directRooms + $invitations
    );
}
