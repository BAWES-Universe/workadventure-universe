import type { Writable } from "svelte/store";
import { writable } from "svelte/store";
import { SimpleCoWebsite } from "./SimpleCoWebsite";

export interface ShowcaseWorkSummary {
    title: string;
    kind: string;
    /** The universe whose Showcase it is in, and who made it. */
    universe: string;
    maker: string;
}

/**
 * A members-only Showcase entry, shown beside the map. As with a team copy, the server asks who may see it every time and
 * the window asks the server: nothing here is an address anyone could pass on.
 */
export class ShowcaseWorkCoWebsite extends SimpleCoWebsite {
    /** The version the Showcase listed when it was last asked for. */
    readonly version: Writable<number>;
    /** Counts the times this open window was asked for again: one that is not showing the work then asks again. */
    readonly asked = writable(0);
    readonly summary: Writable<ShowcaseWorkSummary>;

    constructor(
        public readonly universeId: string,
        public readonly entryId: string,
        summary: ShowcaseWorkSummary,
        version: number
    ) {
        super(new URL("about:blank"), false, undefined, undefined, true, true);
        this.version = writable(version);
        this.summary = writable(summary);
    }
}
