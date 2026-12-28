import { botIdFromChatId } from "../Bots/BotChatStatus";

/**
 * A suggestion a Brick drafted for the person (approved item 39): it rides on the words of the Brick's answer and NOTHING has been sent.
 * The chat shows it as "Your suggestion" for them to read, edit and send. Later, when it is live, the Brick's one message carries what
 * "Try it" and "What I helped with" are drawn from. Nothing in here talks to a server, so every rule can be unit tested.
 */
export const BRICK_SUGGESTION_KEY = "universe.brick_suggestion";
export const BRICK_HELPED_KEY = "universe.brick_helped";

export interface BrickSuggestion {
    /** Orbit's sealed token: what sends it, reads what became of it and takes it back. */
    token: string;
    title: string;
    change: string;
    /** Their own message, cleaned: sent only when they tick "Include my exact words". */
    words: string;
}

export interface BrickHelped {
    title: string;
    /** Where "Try it" goes; empty for the Brick's own page. */
    link: string;
}

const text = (value: unknown, max: number): string =>
    typeof value === "string" ? Array.from(value.replace(/\s+/g, " ").trim()).slice(0, max).join("") : "";

function fieldOf(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    key: string
): Record<string, unknown> | undefined {
    const value = content[key];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text" || !value || typeof value !== "object")
        return undefined;
    return value as Record<string, unknown>;
}

export function readBrickSuggestion(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickSuggestion | undefined {
    const value = fieldOf(sender, content, BRICK_SUGGESTION_KEY);
    const token = value?.token;
    if (!value || typeof token !== "string" || !token || token.length > 4000) return undefined;
    const title = text(value.title, 80);
    const change = text(value.change, 280);
    return title && change ? { token, title, change, words: text(value.words, 280) } : undefined;
}

export function readBrickHelped(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickHelped | undefined {
    const value = fieldOf(sender, content, BRICK_HELPED_KEY);
    if (!value) return undefined;
    const link = typeof value.link === "string" && /^https:\/\/\S+$/.test(value.link) ? value.link.slice(0, 300) : "";
    return { title: text(value.title, 80), link };
}
