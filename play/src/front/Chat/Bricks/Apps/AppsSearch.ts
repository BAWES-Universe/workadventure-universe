import { writable } from "svelte/store";

/** What "Search apps" starts with when the Apps page opens from a card ("calendar"). The page clears it once read. */
export const appsSearchStart = writable<string | undefined>(undefined);

/** The group the Apps page opens on when a card sends the person to it ("search": the Search Apps list). The page clears it once read. */
export const appsGroupStart = writable<string | undefined>(undefined);
