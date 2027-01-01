import { derived, writable } from "svelte/store";
import type { Readable } from "svelte/store";

/**
 * "Needs you" at the top of the Bricks page: whatever waits for the person, from any feature. A feature adds its rows
 * with `addNeedsYou`; the page draws them in the order the features were added, and no section when there is none.
 */
export interface NeedsYouRow {
    /** Unique across every source: "work:<id>". */
    key: string;
    title: string;
    sub?: string;
    /** The round picture: a Brick's look, or any picture's address (a person's avatar). */
    picture: { look: string | null } | { src: string | undefined };
    /** The words of the row's button; the row itself opens the same thing. */
    button?: string;
    open: () => void;
}

const sources = writable<Readable<NeedsYouRow[]>[]>([]);

/** Adds a feature's rows. Returns the function that removes them. */
export function addNeedsYou(source: Readable<NeedsYouRow[]>): () => void {
    sources.update((all) => [...all, source]);
    return () => sources.update((all) => all.filter((one) => one !== source));
}

export const needsYouStore: Readable<NeedsYouRow[]> = derived(
    sources,
    ($sources, set) => {
        if ($sources.length === 0) {
            set([]);
            return undefined;
        }
        return derived($sources, (lists) => lists.flat()).subscribe(set);
    },
    [] as NeedsYouRow[]
);
