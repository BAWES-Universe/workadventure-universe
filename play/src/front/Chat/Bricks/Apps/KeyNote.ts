import { botIdFromChatId } from "../../Bots/BotChatStatus";

/** On a Brick's line about a key: the voice message of theirs it is about (bot server: matrix/MatrixDmBridge). */
export const KEY_NOTE_FIELD = "universe.key_note";

export function readKeyNote(sender: string | undefined, content: Record<string, unknown>): string | undefined {
    if (botIdFromChatId(sender) === undefined) return undefined;
    const id = content[KEY_NOTE_FIELD];
    return typeof id === "string" && id !== "" ? id : undefined;
}
