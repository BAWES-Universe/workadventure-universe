import { writable } from "svelte/store";

/** Counts the times what a card was told about its version stopped being true: cards on screen then ask again. */
export const picturesForgotten = writable(0);
