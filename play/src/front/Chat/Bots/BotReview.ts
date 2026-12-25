import { parseReviewCard, REVIEW_CARD_FIELD, type ReviewCard } from "@workadventure/shared-utils/src/ReviewCard";
import { derived, readable, type Readable } from "svelte/store";
import { botIdFromChatId } from "./BotChatStatus";

/**
 * The messages that counted a review whose finished card is now in the chat: that card says it all, so the chat leaves
 * them out, with no empty line where the count was and the Brick's words keeping its name. The count stays in view until
 * the finished card is there: a reply whose words or card never arrive still shows that the review is done.
 */
export function retiredReviews(
    messages: readonly { id: string; review?: Readable<ReviewCard | undefined> }[]
): Readable<ReadonlySet<string>> {
    const reviews = messages.filter(
        (message): message is { id: string; review: Readable<ReviewCard | undefined> } => message.review !== undefined
    );
    if (reviews.length === 0) return readable(new Set<string>());
    // Told only when the messages left out change: a count going up redraws its own card, not the chat
    let told = "";
    return derived(
        reviews.map((message) => message.review),
        (cards, set: (ids: ReadonlySet<string>) => void) => {
            const done = new Set(cards.map((card) => (card?.card === "finished" ? card.review : undefined)));
            const ids = reviews
                .filter((_, index) => cards[index]?.card === "progress" && done.has(cards[index]?.review))
                .map((message) => message.id);
            const now = ids.join(" ");
            if (now === told) return;
            told = now;
            set(new Set(ids));
        },
        new Set<string>()
    );
}

/** The review card a bot's notice carries (long file reviews), or undefined when it is anything else, or not sent by a bot. */
export function readBotReview(
    sender: string | null | undefined,
    content: Record<string, unknown> | undefined
): ReviewCard | undefined {
    if (!content || !botIdFromChatId(sender) || content.msgtype !== "m.notice") return undefined;
    return parseReviewCard(content[REVIEW_CARD_FIELD]);
}
