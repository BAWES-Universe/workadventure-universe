import { ANSWERS_FIELD, parseAnswersCard, type AnswersCard } from "@workadventure/shared-utils/src/AnswerSetting";
import { writable } from "svelte/store";
import { botIdFromChatId } from "./BotChatStatus";

/** Counts the changes to how much a Brick says that arrived in a chat, so its open page reads the setting again. */
export const brickAnswersChanged = writable(0);

/** The card of a change to how much a Brick says: only on a bot's own notice. Its plain words stay for anything else. */
export function readBotAnswers(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): AnswersCard | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseAnswersCard(content[ANSWERS_FIELD]);
}
