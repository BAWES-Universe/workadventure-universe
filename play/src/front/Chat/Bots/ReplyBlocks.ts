import { parseReplyBlocks, REPLY_BLOCKS_FIELD, type ParsedReply } from "@workadventure/shared-utils/src/ReplyCards";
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

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A bot's chat ID on this account's own server, from the very start to the very end (no text hidden before or after it). */
function isOwnBot(sender: string | null | undefined, homeserver: string | null | undefined): boolean {
    if (!sender || !homeserver || !botIdFromChatId(sender)) return false;
    return new RegExp(`^@bot_[a-z0-9._=\\-/]+:${escapeRegExp(homeserver)}$`).test(sender);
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
