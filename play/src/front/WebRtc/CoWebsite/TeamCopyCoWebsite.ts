import type { Writable } from "svelte/store";
import { writable } from "svelte/store";
import { SimpleCoWebsite } from "./SimpleCoWebsite";

export interface TeamCopySummary {
    title: string;
    kind: string;
    /** The team's name, once the window knows it. */
    team: string;
}

/**
 * A team copy from a team's Library, shown beside the map. The server asks who is in the team every time, and the window
 * asks the server: nothing here is an address anyone could pass on.
 */
export class TeamCopyCoWebsite extends SimpleCoWebsite {
    /** The version of the team copy being looked at; undefined is the team's newest. */
    readonly version: Writable<number | undefined>;
    readonly summary: Writable<TeamCopySummary>;
    /** The latest version the Library listed when this open window was asked for again. */
    readonly newest = writable(0);

    constructor(
        public readonly teamId: string,
        public readonly itemId: string,
        summary: TeamCopySummary,
        version?: number
    ) {
        super(new URL("about:blank"), false, undefined, undefined, true, true);
        this.version = writable(version);
        this.summary = writable(summary);
    }
}
