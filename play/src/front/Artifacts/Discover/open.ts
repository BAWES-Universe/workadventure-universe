import { writable } from "svelte/store";

// A one-shot destination. The window can be new, or already mounted behind an open page.
export const destination = writable<{ artifactId?: string; maker?: string } | undefined>(undefined);
export const inDiscover = writable(false);
// One-shot: somebody asked for their own things ("All your artifacts"), so a window left on Discover turns to Yours.
export const yoursAsked = writable(false);

export function openDiscover(artifactId?: string, maker?: string) {
    void import("../openYourArtifacts").then(({ openArtifactsWindow }) => {
        openArtifactsWindow();
        yoursAsked.set(false);
        destination.set(maker ? { maker } : { artifactId });
    });
}
