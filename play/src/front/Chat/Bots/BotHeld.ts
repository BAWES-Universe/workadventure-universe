import { botIdFromChatId } from "./BotChatStatus";

/**
 * A goal or task that waits because its owner's usage is used up (universe-ux #71, step 1): the `universe.held` field of the
 * Brick's direct message. The game draws it as one short card with the figures Orbit worked out; the task's own words show
 * only when asked. A message without the field, or with one we can't read, stays as its words.
 */
export const BOT_HELD_KEY = "universe.held";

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
    noUsage?: true;
    /** The time the card first named passed and it still waits: the same card, with the next time */
    again?: true;
    waitId?: string;
    words: string;
    /** Which task it is, so the card can ask whether it waits for its owner's word */
    itemId?: string;
    /** The others that began to wait with it, in one card */
    more?: { words: string; itemId?: string }[];
    /** How far the goal got, as its Brick wrote it */
    status?: string;
    /** Left out when the figures could not be read: the card then says only that it waits */
    figures?: HeldFigures;
}

const KINDS: HeldKind[] = ["reminder", "schedule", "watch", "goal"];
const NAME_MAX = 120;
const WORDS_MAX = 4000;
const STATUS_MAX = 300;
/** A card lists at most this many tasks: a bound for what a message may hold, not a product limit. */
const MORE_MAX = 50;

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;

/**
 * A task that waits for its owner's word: the account of theirs the Brick is on, by name, and what their tap sends back. `once`
 * marks a task that runs only one time: any other keeps running on that account after their word, and its button says so.
 */
export interface WaitsForWord {
    account: string;
    key: string;
    once?: true;
}

/** Orbit's `goOn` on a task, when it can be shown and sent back. */
export function readGoOn(value: unknown): WaitsForWord | undefined {
    const { account, key, once } = (value ?? {}) as { account?: unknown; key?: unknown; once?: unknown };
    return typeof account === "string" && isId(key)
        ? { account: account.slice(0, NAME_MAX), key, ...(once === true ? { once: true } : {}) }
        : undefined;
}

/** A tap's own key: the same tap sent twice is one run. */
export const newTapKey = (): string =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** From Orbit's list of a Brick's goals and tasks: those that wait for their owner's word, by task. */
export function readWaitsForWord(value: unknown): Record<string, WaitsForWord> {
    const items = (value as { items?: unknown } | null)?.items;
    const found: Record<string, WaitsForWord> = {};
    for (const item of Array.isArray(items) ? items : []) {
        const { id, goOn } = (item ?? {}) as { id?: unknown; goOn?: unknown };
        const waits = readGoOn(goOn);
        if (isId(id) && waits) found[id] = waits;
    }
    return found;
}

const figure = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

export function readBotHeld(
    sender: string | null | undefined,
    content: Record<string, unknown>,
    botName: string
): BotHeld | undefined {
    const botId = botIdFromChatId(sender);
    const value = content[BOT_HELD_KEY];
    if (!botId || content.msgtype !== "m.text" || !value || typeof value !== "object") return undefined;
    const {
        v,
        kind,
        resumesAt,
        words,
        itemId,
        noUsage,
        again,
        waitId,
        more,
        moreIds,
        status,
        reason,
        used,
        share,
        held,
        chatLeft,
    } = value as Record<string, unknown>;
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
        ...(noUsage === true ? { noUsage: true as const } : {}),
        ...(again === true ? { again: true as const } : {}),
        ...(isId(waitId) ? { waitId } : {}),
        ...(isId(itemId) ? { itemId } : {}),
        ...(typeof status === "string" && status.trim() ? { status: status.trim().slice(0, STATUS_MAX) } : {}),
        ...(Array.isArray(more) && more.length > 0
            ? {
                  more: more
                      .flatMap((one: unknown, at) => {
                          const id: unknown = Array.isArray(moreIds) ? moreIds[at] : undefined;
                          return typeof one === "string"
                              ? [{ words: one.slice(0, WORDS_MAX), ...(isId(id) ? { itemId: id } : {}) }]
                              : [];
                      })
                      .slice(0, MORE_MAX),
              }
            : {}),
        ...(figures ? { figures } : {}),
    };
}

/** Only a single current, repeating check can offer a longer interval. */
export function slowerChoices(held: BotHeld, value: unknown): number[] {
    if (held.kind !== "watch" || !held.waitId || !held.itemId || held.noUsage || held.more?.length) return [];
    const items = (value as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return [];
    const row = items.find((item: unknown) => (item as { id?: unknown } | null)?.id === held.itemId) as
        | {
              heldSince?: unknown;
              kind?: unknown;
              state?: unknown;
              noUsage?: unknown;
              goOn?: unknown;
              cadence?: { type?: unknown; minutes?: unknown };
          }
        | undefined;
    if (!row || row.heldSince !== held.waitId || row.state !== "on" || row.kind !== "watch" || row.noUsage || row.goOn)
        return [];
    const minutes = row.cadence?.minutes;
    if (row.cadence?.type !== "every" || typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes <= 0)
        return [];
    return [480, 720, 1440].filter((choice) => choice > minutes);
}
