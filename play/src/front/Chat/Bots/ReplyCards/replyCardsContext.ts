import type { MatrixMediaHold } from "../../Connection/Matrix/MatrixMedia";
import type { ReviewedFile } from "../openReviewPlace";

/** What the cards inside a Brick's message may ask of the chat around them, given by the open chat (a direct chat with a Brick). */
export const REPLY_CARDS_CONTEXT = "chat-reply-cards";

/** The field of a tapped card's message that says which card and item it was about: `{ v: 1, event, card, item?, compare? }`. */
export const CARD_PICK_KEY = "universe.card_pick";

/**
 * Rides with the words of a tap: the event of the card's message, which card of the message it was (its place among the reply's pieces,
 * counted from 0) and the item number in that card (or `compare`). Nothing the person did not see.
 */
export interface CardPick {
    event: string;
    card: number;
    item?: number;
    compare?: true;
}

export interface ReplyCardsActions {
    /** The account this chat is open for. A card drawn for one account never acts for another. */
    accountId(): string | null;
    /** The chat is still one a card may act in: a direct chat this account is still in. */
    usable(): boolean;
    /**
     * Sends plain words as the person, on their own account, and rejects when the chat did not take them. Touches nothing in the message
     * box. `pick` says which card and item the words are about, so the Brick can tell a card tap from words the person typed.
     */
    send(words: string, pick?: CardPick): Promise<void>;
    /** "Stop" on a long review's card: sends the review and the card, never words. */
    stopReview?(review: string, cardEventId: string): Promise<void>;
    /** Opens the message box's file picker, for a review's "Send" beside a file it could not read. */
    pickFiles?(): boolean | void;
    /** The file of this chat a review card is about, ready to open, or undefined when it is not loaded here. */
    reviewedFile?(
        name: string,
        bytes: number,
        cardMessageId?: string,
        sourceEventId?: string
    ): Promise<ReviewedFile | undefined>;
    /** A card's picture: a media reference on this chat's own server, held while it is shown. */
    holdPicture(reference: string): MatrixMediaHold;
}
