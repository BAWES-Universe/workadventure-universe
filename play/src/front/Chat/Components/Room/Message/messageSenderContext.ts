/** Lets a message's file card say who sent the file ("From Sara") without every message part passing it along. */
export const MESSAGE_SENDER_CONTEXT = "chat-message-sender";

export interface MessageSenderInfo {
    name: string | undefined;
    isMine: boolean;
    /** The message the part belongs to, and when it was sent: a voice note remembers it was played by them. */
    messageId?: string;
    sentAt?: Date;
    /** A Brick's message in a direct chat: nothing in it asks an outside site for anything on its own (reply cards, F9). */
    brickDirect?: boolean;
    /** Its web page file is a card that opens on a tap, never run by itself (`showsPageAsCard`): a Brick's, in any chat. */
    brick?: boolean;
    /** Who sent it, to know whether you blocked them. */
    chatId?: string;
    uuid?: string;
    /** A nearby chat message: its file's address comes from the sender's game. */
    nearby?: boolean;
}
