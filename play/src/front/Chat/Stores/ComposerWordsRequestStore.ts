import { writable } from "svelte/store";

/** Words to put in one chat's message box, unsent, for the person to read and send: taken by that chat's screen when it shows. */
export const composerWordsRequestStore = writable<{ roomId: string; words: string } | undefined>(undefined);
