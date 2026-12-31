import { writable } from "svelte/store";

// A one-shot destination. The window can be new, or already mounted behind an open page.
export const destination = writable<{ artifactId?: string; maker?: string } | undefined>(undefined);
export const inDiscover = writable(false);

export function openDiscover(artifactId?: string, maker?: string) {
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        destination.set(maker ? { maker } : { artifactId });
    });
}
