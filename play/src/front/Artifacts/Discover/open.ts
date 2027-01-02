import { writable } from "svelte/store";

// A one-shot destination. The window can be new, or already mounted behind an open page.
// `yours`: the maker's own card, shown first and marked "Yours", with the way back to its Share panel.
export const destination = writable<{ artifactId?: string; maker?: string; yours?: boolean } | undefined>(undefined);
export const inDiscover = writable(false);

export function openDiscover(artifactId?: string, maker?: string, yours?: boolean) {
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        destination.set(maker ? { maker } : yours ? { artifactId, yours } : { artifactId });
    });
}
