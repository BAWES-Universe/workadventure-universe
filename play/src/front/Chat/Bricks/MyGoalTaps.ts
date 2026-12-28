import { get, writable } from "svelte/store";
import { myGoalsList, type GoalTap, type GoalTapResult } from "./BrickGoals";

/**
 * The taps on the person's goals and tasks, kept by item and outside any one view: a row on Goals and tasks and the
 * same item opened beside it share them, and choosing another one and coming back never offers Run now a second time
 * while the first is still on its way.
 */
const STARTED_FOR_MS = 4000;

/** The items with a tap on its way. */
export const tappingGoals = writable<ReadonlySet<string>>(new Set());
/** The items Run now just started: nothing on them changes, so their button says so for a moment. */
export const startedGoals = writable<ReadonlySet<string>>(new Set());

const without = (ids: ReadonlySet<string>, id: string) => new Set([...ids].filter((one) => one !== id));

/** Sends a tap, unless one is already on its way for this item: then nothing is sent and there is no answer. */
export async function tapMyGoal(itemId: string, action: GoalTap): Promise<GoalTapResult | undefined> {
    if (get(tappingGoals).has(itemId)) return undefined;
    tappingGoals.update((ids) => new Set([...ids, itemId]));
    try {
        const result = await myGoalsList.tap(itemId, action);
        if (result === "started") {
            startedGoals.update((ids) => new Set([...ids, itemId]));
            setTimeout(() => startedGoals.update((ids) => without(ids, itemId)), STARTED_FOR_MS);
        }
        return result;
    } finally {
        tappingGoals.update((ids) => without(ids, itemId));
    }
}
