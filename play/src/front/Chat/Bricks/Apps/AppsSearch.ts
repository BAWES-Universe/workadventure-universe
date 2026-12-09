import { writable } from "svelte/store";

/** What "Search apps" starts with when the Apps page opens from a card ("calendar"). The page clears it once read. */
export const appsSearchStart = writable<string | undefined>(undefined);

/** The Brick the Apps page was opened for ("Connect an app" on that Brick's own Apps): an App connected there is added to it. */
export interface AppsForBrick {
    botId: string;
    botName: string;
}

/**
 * The Brick the Apps page is asked to open for: a Brick, or null when it is opened for no Brick (so a page still open for a Brick
 * stops being for it). Undefined while there is no request; the page clears it once read.
 */
export const appsForBrickStart = writable<AppsForBrick | null | undefined>(undefined);
