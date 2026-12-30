import { writable } from "svelte/store";
import { botIdFromChatId } from "./BotChatStatus";

/** A goal's one question, carried by the Brick's message that asks it (its `universe.goal_ask` field). */
export interface GoalAskNote {
    botId: string;
    itemId: string;
    /** The run that asked: an answer is for this question only. */
    run: string;
    ask: "unsure" | "date_passed";
    /** The goal in the person's own words. */
    words: string;
    /** A word or two for what it is about, when the Brick gave them. */
    topic?: string;
    /** The line that ends the message and says how to answer in words, for when no card is under it. */
    answers?: string;
}

const WORDS_MAX = 500;
const TOPIC_MAX = 30;
const ANSWERS_MAX = 200;

/** The `cardKey` of the goal question card that is under its message right now, if one is. */
export const goalAskCardShownStore = writable<string | undefined>(undefined);
export const goalAskCardKey = (messageId: string) => `goal_ask:${messageId}`;

/** A question's words as shown: without the line on how to answer while the card with the three buttons is under them. */
export function bodyAboveGoalCard(body: string, note: GoalAskNote): string {
    const line = note.answers ? `\n\n${note.answers}` : "";
    return line && body.endsWith(line) ? body.slice(0, -line.length) : body;
}

/** The question a message asks, or undefined when it has none or is not from a bot. The words stay a plain chat message either way. */
export function readGoalAsk(
    sender: string | null | undefined,
    content: Record<string, unknown>
): GoalAskNote | undefined {
    const botId = botIdFromChatId(sender);
    if (!botId || content.msgtype !== "m.text") return undefined;
    const value = content["universe.goal_ask"];
    if (!value || typeof value !== "object") return undefined;
    const { v, itemId, run, ask, words, topic, answers } = value as {
        v?: unknown;
        itemId?: unknown;
        run?: unknown;
        ask?: unknown;
        words?: unknown;
        topic?: unknown;
        answers?: unknown;
    };
    if (v !== 1 || typeof itemId !== "string" || itemId === "" || typeof words !== "string") return undefined;
    if (typeof run !== "string" || run === "") return undefined;
    if ((ask !== "unsure" && ask !== "date_passed") || words.trim() === "") return undefined;
    const about = typeof topic === "string" ? topic.trim().slice(0, TOPIC_MAX) : "";
    const line = typeof answers === "string" && answers.length <= ANSWERS_MAX ? answers : "";
    return {
        botId,
        itemId,
        run,
        ask,
        words: words.trim().slice(0, WORDS_MAX),
        ...(about ? { topic: about } : {}),
        ...(line ? { answers: line } : {}),
    };
}
