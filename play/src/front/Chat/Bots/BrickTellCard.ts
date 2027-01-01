import { botIdFromChatId } from "./BotChatStatus";

/**
 * The card under something a person's own Brick tells them (its `universe.brick_card` field): an optional title and line, and
 * up to two buttons, each a place in Universe ("#status", "#usage") or a secure address.
 */
export interface BrickTellButton {
    label: string;
    href: string;
}

export interface BrickTellCard {
    title: string;
    line: string;
    buttons: BrickTellButton[];
}

/** "[Try again now](#status)": the Status page in Orbit, where what stopped is listed. */
export const STATUS_LINK = "#status";
export const STATUS_PAGE = "/admin/status";

const PLACE = /^#[a-z][\w=-]{0,60}$/;

const REPLY = /^#reply=([\w-]{1,54})$/;

const ASK = /^#ask-more=(replies|computer|apps)$/;

/** What an "Ask for more" button asks for, when it is one: the tap asks, instead of going anywhere. */
export function askCategory(href: string): "replies" | "computer" | "apps" | undefined {
    return ASK.exec(href)?.[1] as "replies" | "computer" | "apps" | undefined;
}

/** The request a "Write back" button answers, when it is one: it opens a box under the card instead of going anywhere. */
export function replyRequestId(href: string): string | undefined {
    return REPLY.exec(href)?.[1];
}

function buttonOf(value: unknown): BrickTellButton | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { label, href } = value as Partial<BrickTellButton>;
    if (typeof label !== "string" || !label.trim() || typeof href !== "string") return undefined;
    if (!PLACE.test(href) && !/^https:\/\/[^\s]{1,300}$/.test(href)) return undefined;
    return { label: label.trim().slice(0, 40), href };
}

/** The card a bot's message carries, or undefined when it has none or is not from a bot (only the bot server owns bot chat IDs). */
export function readBrickTellCard(
    sender: string | null | undefined,
    content: Record<string, unknown>
): BrickTellCard | undefined {
    if (!botIdFromChatId(sender) || content.msgtype !== "m.text") return undefined;
    const value = content["universe.brick_card"];
    if (!value || typeof value !== "object") return undefined;
    const { title, line, buttons } = value as Record<string, unknown>;
    const kept = (Array.isArray(buttons) ? buttons : [])
        .map(buttonOf)
        .filter((button): button is BrickTellButton => button !== undefined)
        .slice(0, 2);
    if (kept.length === 0) return undefined;
    return {
        title: typeof title === "string" ? title.trim().slice(0, 80) : "",
        line: typeof line === "string" ? line.trim().slice(0, 120) : "",
        buttons: kept,
    };
}
