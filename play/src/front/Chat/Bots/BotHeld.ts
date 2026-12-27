import { botIdFromChatId } from "./BotChatStatus";

/**
 * A goal or task that waits because its owner's usage is used up (universe-ux #71, step 1): the `universe.held` field of the
 * Brick's direct message. The game draws it as one short card with the figures Orbit worked out; the task's own words show
 * only when asked. A message without the field, or with one we can't read, stays as its words.
 */
export const BOT_HELD_KEY = "universe.held";
/**
 * Not a wait: Universe AI's monthly total is reached, so a watch or task runs once a day until the month ends. The same card,
 * with its own words; `resumesAt` is the month's end.
 */
export const BOT_SLOW_KEY = "universe.slow";

export type HeldKind = "reminder" | "schedule" | "watch" | "goal";

export interface HeldFigures {
    /** `day_full`: the runs a day are used up, so `used` and `share` count runs. */
    reason: "window_full" | "share_full" | "day_full";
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
    /** The words of the others that began to wait with it, in one card */
    more?: string[];
    /** How far the goal got, as its Brick wrote it */
    status?: string;
    /** Left out when the figures could not be read: the card then says only that it waits */
    figures?: HeldFigures;
    /** It looks once a day until `resumesAt`, rather than waiting */
    slow?: true;
}

const KINDS: HeldKind[] = ["reminder", "schedule", "watch", "goal"];
const NAME_MAX = 120;
const WORDS_MAX = 4000;
const STATUS_MAX = 300;
/** A card lists at most this many tasks: a bound for what a message may hold, not a product limit. */
const MORE_MAX = 50;

const figure = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

export function readBotHeld(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    botName: string
): BotHeld | undefined {
    const botId = botIdFromChatId(sender);
    const slow = content[BOT_SLOW_KEY];
    if (botId && content.msgtype === "m.text" && slow && typeof slow === "object") {
        const { v, kind, until, words } = slow as Record<string, unknown>;
        if (v !== 1 || !KINDS.includes(kind as HeldKind)) return undefined;
        if (typeof until !== "string" || Number.isNaN(Date.parse(until)) || typeof words !== "string") return undefined;
        return {
            botId,
            botName: botName.trim().slice(0, NAME_MAX),
            kind: kind as HeldKind,
            resumesAt: until,
            words: words.slice(0, WORDS_MAX),
            slow: true,
        };
    }
    const value = content[BOT_HELD_KEY];
    if (!botId || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const { v, kind, resumesAt, words, more, status, reason, used, share, held, chatLeft } = value as Record<
        string,
        unknown
    >;
    if (v !== 1 || !KINDS.includes(kind as HeldKind)) return undefined;
    if (typeof resumesAt !== "string" || Number.isNaN(Date.parse(resumesAt)) || typeof words !== "string")
        return undefined;
    const figures: HeldFigures | undefined =
        (reason === "window_full" || reason === "share_full" || reason === "day_full") &&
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
        ...(typeof status === "string" && status.trim() ? { status: status.trim().slice(0, STATUS_MAX) } : {}),
        ...(Array.isArray(more) && more.length > 0
            ? {
                  more: more
                      .filter((one): one is string => typeof one === "string")
                      .slice(0, MORE_MAX)
                      .map((one) => one.slice(0, WORDS_MAX)),
              }
            : {}),
        ...(figures ? { figures } : {}),
    };
}
