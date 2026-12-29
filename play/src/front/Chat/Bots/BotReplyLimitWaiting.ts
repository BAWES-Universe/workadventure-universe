import { parseGoalItems, type GoalItem } from "../Bricks/BrickGoals";

/**
 * A goal or task the reply limit card asks about before it runs on the person's own AI account: one that stopped because
 * their usage is used up, or a job that runs again by itself.
 */
export interface WaitingWork {
    item: GoalItem;
    /** It ran at least once. */
    started: boolean;
    /** It waits for the person's word on their own account: what goes back with "Go on", so the word is for that account. */
    goOnKey?: string;
}

/** Every row by its id as Orbit sent it, the checks listed under a goal included. */
function rowsById(rows: unknown, into = new Map<string, Record<string, unknown>>()) {
    for (const one of Array.isArray(rows) ? rows : []) {
        const row = (one ?? {}) as Record<string, unknown>;
        if (typeof row.id === "string") into.set(row.id, row);
        rowsById(row.checks, into);
    }
    return into;
}

const repeats = (item: GoalItem) => item.cadence.type === "daily" || item.cadence.type === "every";

/**
 * From a Brick's list as Orbit sends it: what is on and either stopped or repeating. What stopped comes first, the longest
 * waiting first; then the jobs, the soonest first. A reminder uses no AI.
 */
export function readWaitingWork(value: unknown, botId: string): WaitingWork[] {
    const rows = rowsById((value as { items?: unknown } | null)?.items);
    const place = (item: GoalItem) => item.heldSince ?? Number.MAX_SAFE_INTEGER;
    return parseGoalItems(value, botId)
        .filter((item) => item.state === "on" && item.kind !== "reminder" && (item.heldSince !== null || repeats(item)))
        .sort((a, b) => place(a) - place(b) || (a.nextDueAt ?? 0) - (b.nextDueAt ?? 0))
        .map((item) => {
            const row = rows.get(item.id);
            const key = (row?.goOn as { key?: unknown } | undefined)?.key;
            return {
                item,
                started: typeof row?.lastRunAt === "string",
                ...(typeof key === "string" && key ? { goOnKey: key } : {}),
            };
        });
}

/** Runs on each of the seven days. */
export const isEveryDay = (item: GoalItem) => item.cadence.type === "daily" && item.cadence.days.length === 7;

/** An every-day job whose time is between 4 and noon, on the clock it was set on. */
export function isEveryMorning(item: GoalItem): boolean {
    if (item.cadence.type !== "daily" || !isEveryDay(item)) return false;
    const hour = Number(item.cadence.time.split(":")[0]);
    return hour >= 4 && hour < 12;
}

/** "Tue 29 Dec, 8:00 AM": the day by its name and date, so a card read later still says the right one. */
export function sayDayAndTime(ms: number, locale: string): string {
    const date = new Date(ms);
    const weekday = date.toLocaleDateString(locale, { weekday: "short" });
    const day = date.toLocaleDateString(locale.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "short",
    });
    return `${weekday} ${day}, ${date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}`;
}
