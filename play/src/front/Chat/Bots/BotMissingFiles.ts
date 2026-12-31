import {
    FILES_MISSING_FIELD,
    parseMissingFilesCard,
    type MissingFilesCard,
} from "@workadventure/shared-utils/src/MissingFiles";
import { botIdFromChatId } from "./BotChatStatus";

/** The row about files that did not arrive: only on a bot's own notice. Its plain words stay for anything else. */
export function readBotMissingFiles(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): MissingFilesCard | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseMissingFilesCard(content[FILES_MISSING_FIELD]);
}

/** Whether every file is there by now: the row is then gone from view. */
export function nothingMissing(card: MissingFilesCard): boolean {
    return card.missing.length + card.missingMore + card.unsure.length + card.unsureMore === 0;
}
