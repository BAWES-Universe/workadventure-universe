import { get } from "svelte/store";
import { z } from "zod";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { gameManager } from "../Phaser/Game/GameManager";
import type { ChatConnectionInterface } from "../Chat/Connection/ChatConnection";
import type { HomePerson } from "./People";

const contact = z.object({ reachable: z.array(z.string()), blocked: z.array(z.string()) });

/** Of these chat addresses, the ones you and they may write to each other without asking, and the ones you blocked. */
export async function readContact(chatIds: string[]): Promise<z.infer<typeof contact>> {
    return contact.parse(await botApiService.whoMayWrite(chatIds));
}

/** Whether you two have a chat already: it goes on, whoever you are to each other. */
export function haveChatWith(connection: ChatConnectionInterface, chatId: string): boolean {
    const chat = connection.getDirectRoomFor(chatId);
    return chat !== undefined && get(chat.myMembership) === "join";
}

/** Whether a message to them just goes: to a friend, in a chat you have already, or when Orbit says so at this moment. */
export async function mayWriteTo({ chatId, friend, reachable }: HomePerson): Promise<boolean> {
    if (friend || !chatId) return reachable;
    if (haveChatWith(await gameManager.getChatConnection(), chatId)) return true;
    if (!reachable || !botApiService.isInitialized()) return reachable;
    try {
        return (await readContact([chatId])).reachable.includes(chatId);
    } catch (error) {
        console.warn("Could not ask who may write to whom", error);
        return true;
    }
}
