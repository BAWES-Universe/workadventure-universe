import {
    applyCardPictures,
    parseReplyBlocks,
    REPLY_BLOCKS_FIELD,
    type ParsedReply,
} from "@workadventure/shared-utils/src/ReplyCards";
import { botIdFromChatId } from "./BotChatStatus";

/** What the game knows about the event besides its content: a card drawn from a changed or removed message is never safe. */
export interface ReplyEventState {
    /** The message has been edited: the words shown are no longer the words the cards were written for. */
    edited: boolean;
    /** The message was removed, or its content is gone. */
    redacted: boolean;
    /** The chat is a direct chat with the bot: cards are for a Brick's direct messages only. */
    direct: boolean;
    /** The server name this account lives on (`client.getDomain()`): a bot's chat ID is on it, never on another server. */
    homeserver: string | null | undefined;
}

/**
 * A bot's chat ID on this account's own server, from the very start to the very end (no text hidden before or after it). The server
 * name is compared without regard to case (names of servers are read that way), the bot's own part exactly as before.
 */
function isOwnBot(sender: string | null | undefined, homeserver: string | null | undefined): boolean {
    if (!sender || !homeserver || !botIdFromChatId(sender)) return false;
    const colon = sender.indexOf(":");
    if (colon < 0 || !/^@bot_[a-z0-9._=\-/]+$/.test(sender.slice(0, colon))) return false;
    return sender.slice(colon + 1).toLowerCase() === homeserver.toLowerCase();
}

/**
 * The cards a bot's direct-message reply carries (its `universe.blocks` field), read against its body with the one parser
 * the bot server uses. Undefined when there is nothing to draw, and the reply then shows as ordinary text.
 *
 * Only a bot's own `m.text` reply in a direct chat counts: the bot server owns bot chat IDs on this account's server, so a
 * person, a forwarded copy, or an ID on another server that sends the field is not drawn. An edited or removed message
 * is not drawn either. An encrypted message that is not yet decrypted has no `msgtype` to read, so it has no cards until
 * it is (the caller reads again once it decrypts).
 */
export function readReplyBlocks(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    state: ReplyEventState
): ParsedReply | undefined {
    if (!state.direct || !isOwnBot(sender, state.homeserver)) return undefined;
    if (content.msgtype !== "m.text" || state.edited || state.redacted) return undefined;
    if (!Object.prototype.hasOwnProperty.call(content, REPLY_BLOCKS_FIELD)) return undefined;
    const read = parseReplyBlocks(content.body, content[REPLY_BLOCKS_FIELD]);
    return read.hasCards ? read : undefined;
}

/**
 * The pictures of a Brick's reply. After its reply went out with letter tiles (the words never wait for pictures), the Brick sends ONE event of its own
 * that points at the words and carries only picture references: it has no words, so the reply is never edited and nothing shows as changed. The
 * pictures count only when that event comes from the very sender of the words, the words are a Brick's own direct reply that is still as it was sent
 * (not edited, not removed), and `applyCardPictures` (the rule the bot server applies too) accepts them: only pictures added to shortlist items or compare columns that
 * had none. Anything else is ignored and the tiles stay.
 *
 * Returns the cards of the reply with the pictures, or undefined when the update is not exactly that.
 */
export function readCardPictures(
    sender: string | null | undefined,
    updateSender: string | null | undefined,
    original: Record<string, unknown>,
    update: unknown,
    state: Omit<ReplyEventState, "edited">
): ParsedReply | undefined {
    if (!sender || updateSender !== sender) return undefined;
    if (!readReplyBlocks(sender, original, { ...state, edited: false })) return undefined;
    return applyCardPictures(original.body, original[REPLY_BLOCKS_FIELD], update);
}
