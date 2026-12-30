import { writable } from "svelte/store";

/**
 * Words the game puts into one chat's message box for the person to finish ("Take me to "), with the cursor after them.
 * Taken by that box once it is ready, and never over something already typed.
 */
export const composerStarterStore = writable<{ roomId: string; words: string } | undefined>(undefined);
