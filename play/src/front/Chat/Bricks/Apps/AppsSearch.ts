import { writable } from "svelte/store";

/** What "Search apps" starts with when the Apps page opens from a card ("calendar"). The page clears it once read. */
export const appsSearchStart = writable<string | undefined>(undefined);

/** The name "Add your own app" starts with when the Apps page opens to add one. The page clears it once read. */
export const appsAddOwnStart = writable<string | undefined>(undefined);
