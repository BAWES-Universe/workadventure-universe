import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import { liveNowStore } from "./LivePlaces";

/** How many people are in the rooms of each universe right now, by its id. */
export const hereNowByUniverseStore: Readable<ReadonlyMap<string, number>> = derived(liveNowStore, ({ places }) => {
    const here = new Map<string, number>();
    for (const { universe, count } of places) {
        if (universe) here.set(universe.id, (here.get(universe.id) ?? 0) + count);
    }
    return here;
});
