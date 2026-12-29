import { botIdFromChatId } from "./BotChatStatus";

/**
 * What a person said to their Brick on a linked device, kept as text in their own chat with it.
 *
 * The bot server writes it as a notice (nothing rings and nothing counts unread) that carries this field. The chat
 * draws it on the person's own side, "From your device", and lets them delete it. Only in a direct chat.
 */
export const FROM_DEVICE_KEY = "universe.from_device";

/** Only the bot server owns bot chat IDs, and only its notice counts. */
export function readFromDevice(sender: string | null | undefined, content: Record<string, unknown>): boolean {
    return botIdFromChatId(sender) !== undefined && content.msgtype === "m.notice" && content[FROM_DEVICE_KEY] === true;
}
