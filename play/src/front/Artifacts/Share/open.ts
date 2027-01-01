import { writable } from "svelte/store";

/** A creation whose window is to open with Share showing; taken once by that window. */
export const shareRequest = writable<string | undefined>(undefined);

/**
 * Opens a creation with the Share panel showing: the same panel, under the same rules (only its owner sees it, and only a
 * version that has been on screen is published). For Yours, the maker page, a Brick's page and Discover.
 */
export function openSharePanel(artifactId: string, title = ""): void {
    shareRequest.set(artifactId);
    void import("../openArtifact").then(({ openArtifactForShare }) => openArtifactForShare(artifactId, title));
}
