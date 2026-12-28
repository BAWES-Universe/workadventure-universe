/**
 * "How much your Brick says" (approved 25 Dec 2026): the card under the Brick's answer when the person changed it in chat,
 * with "Undo". Written by the bot server only, read strictly; anything odd shows as the message's plain words instead.
 */

/** The field of a bot's notice that carries the card. */
export const ANSWERS_FIELD = "universe.answers";
/** The event a tap on "Undo" sends: the card it was tapped on, never any words. */
export const ANSWERS_UNDO_EVENT = "universe.answers.undo";
export const ANSWERS_VERSION = 1;
export const ANSWERS_TOPIC_MAX = 40;
export const ANSWERS_TOPICS_MAX = 10;

export type AnswerLength = "match" | "short" | "full";

/** What a Brick is set to: its choice for everything, and the subjects asked for differently. */
export interface AnswerSetting {
    length: AnswerLength | null;
    topics: { topic: string; length: "short" | "full" }[];
}

export interface AnswersCard {
    v: typeof ANSWERS_VERSION;
    /** What was asked: this much, about this subject (none: about everything). */
    length: AnswerLength;
    topic?: string;
    /** The setting before the change and after it: "Undo" puts `before` back while `after` still holds. */
    before: AnswerSetting;
    after: AnswerSetting;
    /** Orbit's name for this change, sent back by "Undo": an older card with the same words is not this change. */
    change?: string;
    /** `set`: in force. `undone`: taken back. `changed`: changed again since, so "Undo" left it alone. */
    state: "set" | "undone" | "changed";
}

const LENGTHS: readonly string[] = ["match", "short", "full"];
const STATES: readonly string[] = ["set", "undone", "changed"];

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : undefined;

/** A subject as it is shown and saved: one line, at most 40 characters. */
export function answerTopic(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const line = value
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return Array.from(line).slice(0, ANSWERS_TOPIC_MAX).join("").trim() || undefined;
}

export function parseAnswerSetting(value: unknown): AnswerSetting | undefined {
    const field = record(value);
    if (!field || !Array.isArray(field.topics) || field.topics.length > ANSWERS_TOPICS_MAX) return undefined;
    if (field.length !== null && !LENGTHS.includes(field.length as string)) return undefined;
    const topics: AnswerSetting["topics"] = [];
    for (const entry of field.topics) {
        const row = record(entry);
        const topic = row?.topic;
        if (typeof topic !== "string" || !topic || topic.length > ANSWERS_TOPIC_MAX * 4) return undefined;
        if (row?.length !== "short" && row?.length !== "full") return undefined;
        // Kept as written: Orbit compares it letter for letter when it is put back
        topics.push({ topic, length: row.length });
    }
    return { length: field.length as AnswerLength | null, topics };
}

/** The card as it came in a message, or undefined when anything about it is not as written above. */
export function parseAnswersCard(value: unknown): AnswersCard | undefined {
    const field = record(value);
    if (!field || field.v !== ANSWERS_VERSION) return undefined;
    if (!LENGTHS.includes(field.length as string) || !STATES.includes(field.state as string)) return undefined;
    const before = parseAnswerSetting(field.before);
    const after = parseAnswerSetting(field.after);
    if (!before || !after) return undefined;
    const topic = answerTopic(field.topic);
    return {
        v: ANSWERS_VERSION,
        length: field.length as AnswerLength,
        ...(topic ? { topic } : {}),
        before,
        after,
        ...(typeof field.change === "string" && field.change && field.change.length <= 64
            ? { change: field.change }
            : {}),
        state: field.state as AnswersCard["state"],
    };
}

export interface AnswersUndoContent {
    v: typeof ANSWERS_VERSION;
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
}

export function answersUndoContent(cardEventId: string): AnswersUndoContent {
    return { v: ANSWERS_VERSION, "m.relates_to": { rel_type: "m.reference", event_id: cardEventId } };
}

/** An "Undo" tap as the bot server takes it: the card's event, or undefined. */
export function parseAnswersUndo(value: unknown): { cardEventId: string } | undefined {
    const content = record(value);
    if (!content || content.v !== ANSWERS_VERSION) return undefined;
    const relation = record(content["m.relates_to"]);
    return relation?.rel_type === "m.reference" &&
        typeof relation.event_id === "string" &&
        relation.event_id.length > 0 &&
        relation.event_id.length <= 255
        ? { cardEventId: relation.event_id }
        : undefined;
}

/** The card's title in plain English: what a chat app that cannot draw the card shows. */
export function answersTitle(card: Pick<AnswersCard, "length" | "topic" | "state">): string {
    const word =
        card.length === "full"
            ? "detailed"
            : card.length === "short"
            ? "short"
            : card.topic
            ? "like the rest"
            : "match me";
    const subject = card.topic
        ? `${card.topic.charAt(0).toLocaleUpperCase()}${card.topic.slice(1)} answers`
        : "Answers";
    const after = card.state === "undone" ? " (undone)" : card.state === "changed" ? " (changed again since)" : "";
    return `${subject}: ${word}${after}`;
}
