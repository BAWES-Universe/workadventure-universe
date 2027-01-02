/**
 * The audio behind a reply's Listen button. Only the message's address is sent: the server reads the words from the chat
 * itself. Audio already fetched is kept for this visit, so playing it again asks for nothing and costs nothing.
 */
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import type { ListenableReply } from "./ListenReply";

/** How many replies' audio is kept for playing again. */
const KEPT = 20;
const kept = new Map<string, string>();

/** The address to play a reply from, asking the bot server only when it is not kept. */
export async function listenSource(reply: ListenableReply): Promise<{ url: string }> {
    const key = `${reply.roomId} ${reply.eventId}`;
    const known = kept.get(key);
    if (known) return { url: known };
    const audio = await botApiService.listenToReply(reply.botId, {
        chatId: reply.chatId,
        roomId: reply.roomId,
        eventId: reply.eventId,
    });
    const url = URL.createObjectURL(audio);
    kept.set(key, url);
    for (const [oldest, address] of kept) {
        if (kept.size <= KEPT) break;
        URL.revokeObjectURL(address);
        kept.delete(oldest);
    }
    return { url };
}
