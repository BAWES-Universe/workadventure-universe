/**
 * The Listen button on a Brick's reply to a voice note. The bot server marks such a reply (`universe.listen`); this reads
 * the mark. Kept free of the bot server's client, because every chat message is read through it.
 */
import { botIdFromChatId } from "./BotChatStatus";

export interface ListenableReply {
    botId: string;
    /** The person's own chat address. */
    chatId: string;
    roomId: string;
    eventId: string;
}

export function readListenable(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined,
    where: { chatId: string | null | undefined; roomId: string; eventId: string | undefined }
): ListenableReply | undefined {
    const botId = botIdFromChatId(sender);
    if (!botId || !content || content.msgtype !== "m.text") return undefined;
    const field = content["universe.listen"] as { v?: unknown } | undefined;
    if (!field || typeof field !== "object" || field.v !== 1) return undefined;
    const { chatId, roomId, eventId } = where;
    // A message still on its way has no id the server knows
    if (!chatId || !eventId?.startsWith("$")) return undefined;
    return { botId, chatId, roomId, eventId };
}
