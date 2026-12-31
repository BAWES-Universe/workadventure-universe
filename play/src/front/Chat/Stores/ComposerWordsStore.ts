import { writable } from "svelte/store";

/** Words to put in one chat's box, ready to change and send; nothing is sent by itself. Taken once by that box. */
export const composerWordsStore = writable<{ roomId: string; words: string } | undefined>(undefined);
