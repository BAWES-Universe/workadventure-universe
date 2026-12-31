import { writable } from "svelte/store";
import { openDiscover } from "../open";

// Opening the same maker twice is a fresh read, including from a visit card
// shown before the artifact window has ever been mounted.
export const requestedMaker = writable<string | undefined>();
export function openMaker(handle: string) {
    openDiscover(undefined, handle);
}
