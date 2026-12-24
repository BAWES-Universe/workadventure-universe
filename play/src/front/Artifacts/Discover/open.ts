import { writable } from "svelte/store";

// A one-shot destination. The window can be new, or already mounted behind an open page.
export const destination = writable<{ artifactId?: string } | undefined>(undefined);
export const inDiscover = writable(false);

export function openDiscover(artifactId?: string) {
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        destination.set({ artifactId });
    });
}
