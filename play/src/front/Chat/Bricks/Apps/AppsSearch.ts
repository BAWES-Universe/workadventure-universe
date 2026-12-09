import { writable } from "svelte/store";

/** What "Search apps" starts with when the Apps page opens from a card ("calendar"). The page clears it once read. */
export const appsSearchStart = writable<string | undefined>(undefined);

/** The Brick the Apps page was opened for ("Connect an app" on that Brick's own Apps): an App connected there is added to it. */
export interface AppsForBrick {
    botId: string;
    botName: string;
}

/** The Brick the Apps page opens for, if any. The page clears it once read. */
export const appsForBrickStart = writable<AppsForBrick | undefined>(undefined);
