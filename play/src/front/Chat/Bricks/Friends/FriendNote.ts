import { derived, get } from "svelte/store";
import type { Readable } from "svelte/store";
import type { MatrixClient } from "matrix-js-sdk";
import { gameManager } from "../../../Phaser/Game/GameManager";
import type { ChatMessage } from "../../Connection/ChatConnection";
import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import { botIdFromChatId } from "../../Bots/BotChatStatus";
import { readPointer, type Pointer } from "./FriendAsk";

/** Read the original notice locally using the chat's public Matrix client. No network event lookup,
 * message parser changes, or interpretation of plain text, quotes, forwards or edited notices. */
export function friendNote(message: ChatMessage): Readable<Pointer | undefined> | undefined {
    const sender = message.sender?.chatId;
    if (!message.brickDirect || !botIdFromChatId(sender) || message.isMyMessage || message.isQuotedMessage) return;
    const inputs = [selectedRoomStore, message.content, message.isModified, message.isDeleted] as const;
    return derived<[...typeof inputs], Pointer | undefined>(
        [...inputs],
        ([room, content, edited, deleted], set) => {
            set(undefined);
            if (!room || room.type !== "direct" || !content || content.forwarded || edited || deleted) return;
            let stopped = false;
            const read = async () => {
                const connection = await gameManager.getChatConnection();
                const client = await (connection as { clientPromise?: Promise<MatrixClient> }).clientPromise;
                if (stopped || !client || !sender || get(selectedRoomStore) !== room) return;
                const event = client.getRoom(room.id)?.findEventById(message.id);
                if (!event || event.getSender() !== sender || event.isRedacted()) return;
                const note = readPointer(sender, event.getOriginalContent());
                // Looking up a direct partner scans every room. Only a matching notice needs that check.
                if (note && connection.getDirectRoomFor(sender)?.id === room.id) set(note);
            };
            read().catch(() => {
                if (!stopped) set(undefined);
            });
            return () => {
                stopped = true;
            };
        },
        undefined
    );
}
