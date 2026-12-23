import { writable } from "svelte/store";

/** What "Search apps" starts with when the Apps page opens from a card ("calendar"). The page clears it once read. */
export const appsSearchStart = writable<string | undefined>(undefined);

/** The page opens from a run-out notice's "Connect my own": "Add a custom App" leads the page. The page clears it once read. */
export const appsOwnStart = writable(false);
