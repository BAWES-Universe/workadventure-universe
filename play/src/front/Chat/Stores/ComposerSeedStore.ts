import { writable } from "svelte/store";

/**
 * Words another screen wants a chat's message box to start with ("Teach it in chat"). The box of that room takes them when it is
 * empty, and they are never sent by themselves.
 */
export const composerSeedStore = writable<{ roomId: string; text: string } | undefined>(undefined);
