import { parseGoalItems } from "../Bricks/BrickGoals";

/** A goal or task that waits because its owner's usage is used up, as the reply limit card names it. */
export interface WaitingWork {
    id: string;
    words: string;
    /** How far it got, as its Brick wrote it. */
    soFar: string | null;
    started: boolean;
}

/** The ids of the rows that ran at least once, the checks listed under a goal included. */
function ranIds(rows: unknown, into = new Set<string>()): Set<string> {
    for (const one of Array.isArray(rows) ? rows : []) {
        const { id, lastRunAt, checks } = (one ?? {}) as Record<string, unknown>;
        if (typeof id === "string" && typeof lastRunAt === "string") into.add(id);
        ranIds(checks, into);
    }
    return into;
}

/** From a Brick's list as Orbit sends it: what is on and held, the longest waiting first. A reminder is never held. */
export function readWaitingWork(value: unknown, botId: string): WaitingWork[] {
    const ran = ranIds((value as { items?: unknown } | null)?.items);
    return parseGoalItems(value, botId)
        .filter((item) => item.state === "on" && item.kind !== "reminder" && item.heldSince !== null)
        .sort((a, b) => (a.heldSince ?? 0) - (b.heldSince ?? 0))
        .map((item) => ({ id: item.id, words: item.words, soFar: item.statusLine, started: ran.has(item.id) }));
}
