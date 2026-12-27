import { writable } from "svelte/store";

/**
 * True while this person is in a private call joined from a link ("Meet now"). The map then gets nothing from them: they
 * show as busy, which keeps them out of bubbles and keeps the game's camera and microphone off, so nobody who was not
 * let in hears the call.
 */
export const inPrivateCallStore = writable(false);
