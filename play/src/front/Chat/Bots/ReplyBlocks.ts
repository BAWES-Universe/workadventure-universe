import {
    onlyAddsPictures,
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
 * A Brick's quiet picture update: after its reply went out with letter tiles (the words never wait for pictures), the Brick edits the SAME
 * message once, and the edit only adds pictures to items that had none. That edit is not a change of the words: the message shows no
 * "edited" mark and its cards stay live. Anything else an edit does (a changed word, link or price, another order, a removed or replaced
 * picture, a different body) is a real edit, and then the words win and no card is drawn.
 *
 * Returns the cards of the updated message, or undefined when the edit is not exactly that.
 */
export function readQuietPictureUpdate(
    sender: string | null | undefined,
    original: Record<string, unknown>,
    replacement: Record<string, unknown>,
    state: Omit<ReplyEventState, "edited">
): ParsedReply | undefined {
    const before = readReplyBlocks(sender, original, { ...state, edited: false });
    if (!before) return undefined;
    // The edit is read as a fresh message of the same sender, so every rule of a Brick's reply applies to it too
    const after = readReplyBlocks(sender, replacement, { ...state, edited: false });
    if (!after) return undefined;
    if (original.body !== replacement.body) return undefined;
    return onlyAddsPictures(before, after) ? after : undefined;
}
