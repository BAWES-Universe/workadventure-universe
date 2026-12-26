import { botIdFromChatId } from "./BotChatStatus";

/**
 * A goal or task that waits because its owner's usage is used up (universe-ux #71, step 1): the `universe.held` field of the
 * Brick's direct message. The game draws it as one short card with the figures Orbit worked out; the task's own words show
 * only when asked. A message without the field, or with one we can't read, stays as its words.
 */
export const BOT_HELD_KEY = "universe.held";

export type HeldKind = "reminder" | "schedule" | "watch" | "goal";

export interface HeldFigures {
    reason: "window_full" | "share_full";
    used: number;
    share: number;
    held: number;
    chatLeft: number;
}

export interface BotHeld {
    botId: string;
    botName: string;
    kind: HeldKind;
    resumesAt: string;
    words: string;
    /** Left out when the figures could not be read: the card then says only that it waits */
    figures?: HeldFigures;
}

const KINDS: HeldKind[] = ["reminder", "schedule", "watch", "goal"];
const NAME_MAX = 120;
const WORDS_MAX = 4000;

const figure = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

export function readBotHeld(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    botName: string
): BotHeld | undefined {
    const botId = botIdFromChatId(sender);
    const value = content[BOT_HELD_KEY];
    if (!botId || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const { v, kind, resumesAt, words, reason, used, share, held, chatLeft } = value as Record<string, unknown>;
    if (v !== 1 || !KINDS.includes(kind as HeldKind)) return undefined;
    if (typeof resumesAt !== "string" || Number.isNaN(Date.parse(resumesAt)) || typeof words !== "string")
        return undefined;
    const figures: HeldFigures | undefined =
        (reason === "window_full" || reason === "share_full") &&
        figure(used) &&
        figure(share) &&
        figure(held) &&
        figure(chatLeft)
            ? { reason, used, share, held, chatLeft }
            : undefined;
    return {
        botId,
        botName: botName.trim().slice(0, NAME_MAX),
        kind: kind as HeldKind,
        resumesAt,
        words: words.slice(0, WORDS_MAX),
        ...(figures ? { figures } : {}),
    };
}
