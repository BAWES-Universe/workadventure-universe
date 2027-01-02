import { get, writable } from "svelte/store";

/** Counts the times what a card was told about its version stopped being true: cards on screen then ask again. */
export const picturesForgotten = writable(0);

/** The highest version of each page a card was drawn for: only that card may still call its version new. */
export const newestCards = writable<ReadonlyMap<string, number>>(new Map());

export function sawCard(id: string, version: number): void {
    const newest = get(newestCards);
    if ((newest.get(id) ?? 0) < version) newestCards.set(new Map(newest).set(id, version));
}
