import { writable } from "svelte/store";

/**
 * Counts the times someone changed who can open one of their artifacts from this window (published it, took it back, or
 * changed who may open it), so a page that lists them by that looks again.
 */
export const artifactSharingChanges = writable(0);

export function artifactSharingChanged(): void {
    artifactSharingChanges.update((times) => times + 1);
}
