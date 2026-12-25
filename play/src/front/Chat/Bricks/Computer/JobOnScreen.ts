import { writable } from "svelte/store";
import type { Readable } from "svelte/store";

/** The Bricks whose chat shows its own job bar right now, so the status pill does not say it a second time. */
const bars = writable<ReadonlyMap<string, number>>(new Map());
export const jobBarsInChat: Readable<ReadonlyMap<string, number>> = { subscribe: bars.subscribe };

/** The bar in a chat says it is there; the returned function says it has gone. */
export function showingJobBar(brickId: string): () => void {
    const count = (by: number) =>
        bars.update((all) => {
            const next = new Map(all);
            const now = (next.get(brickId) ?? 0) + by;
            if (now > 0) next.set(brickId, now);
            else next.delete(brickId);
            return next;
        });
    count(1);
    return () => count(-1);
}

/**
 * Whether the person is sharing their screen: job names are left out then. The pill's host keeps it, so the pieces that
 * only draw a name don't pull in the media stores.
 */
export const screenShared = writable(false);
