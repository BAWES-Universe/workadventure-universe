import { parseReviewCard, REVIEW_CARD_FIELD, type ReviewCard } from "@workadventure/shared-utils/src/ReviewCard";
import { botIdFromChatId } from "./BotChatStatus";

/** The review card a bot's notice carries (long file reviews), or undefined when it is anything else, or not sent by a bot. */
export function readBotReview(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): ReviewCard | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseReviewCard(content[REVIEW_CARD_FIELD]);
}
