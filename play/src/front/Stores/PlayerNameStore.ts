import { writable } from "svelte/store";

/** The player's own name, as GameManager holds it, for what is on screen while it changes. */
export const playerNameStore = writable("");
