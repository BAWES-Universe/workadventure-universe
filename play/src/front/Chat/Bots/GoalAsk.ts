import { botIdFromChatId } from "./BotChatStatus";

/** A goal's one question, carried by the Brick's message that asks it (its `universe.goal_ask` field). */
export interface GoalAskNote {
    botId: string;
    itemId: string;
    ask: "unsure" | "date_passed";
    /** The goal in the person's own words. */
    words: string;
}

const WORDS_MAX = 500;

/** The question a message asks, or undefined when it has none or is not from a bot. The words stay a plain chat message either way. */
export function readGoalAsk(
    sender: string | null | undefined,
    content: Record<string, unknown>
): GoalAskNote | undefined {
    const botId = botIdFromChatId(sender);
    if (!botId || content.msgtype !== "m.text") return undefined;
    const value = content["universe.goal_ask"];
    if (!value || typeof value !== "object") return undefined;
    const { v, itemId, ask, words } = value as { v?: unknown; itemId?: unknown; ask?: unknown; words?: unknown };
    if (v !== 1 || typeof itemId !== "string" || itemId === "" || typeof words !== "string") return undefined;
    if ((ask !== "unsure" && ask !== "date_passed") || words.trim() === "") return undefined;
    return { botId, itemId, ask, words: words.trim().slice(0, WORDS_MAX) };
}
