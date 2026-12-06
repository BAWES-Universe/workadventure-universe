import type { MatrixMediaHold } from "../../Connection/Matrix/MatrixMedia";

/** What the cards inside a Brick's message may ask of the chat around them, given by the open chat (a direct chat with a Brick). */
export const REPLY_CARDS_CONTEXT = "chat-reply-cards";

export interface ReplyCardsActions {
    /** The account this chat is open for. A card drawn for one account never acts for another. */
    accountId(): string | null;
    /** The chat is still one a card may act in: a direct chat this account is still in. */
    usable(): boolean;
    /** Sends plain words as the person, on their own account, and rejects when the chat did not take them. Touches nothing in the message box. */
    send(words: string): Promise<void>;
    /** A card's picture: a media reference on this chat's own server, held while it is shown. */
    holdPicture(reference: string): MatrixMediaHold;
}
