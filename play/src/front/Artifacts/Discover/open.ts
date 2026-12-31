import { writable } from "svelte/store";

// A one-shot destination. The window can be new, or already mounted behind an open page.
export interface DiscoverDestination {
    artifactId?: string;
    maker?: string;
    format?: "brick_template";
}
export const destination = writable<DiscoverDestination | undefined>(undefined);
export const inDiscover = writable(false);

export function openDiscover(artifactId?: string, maker?: string) {
    openAt(maker ? { maker } : { artifactId });
}

export function openBrickTemplates() {
    openAt({ format: "brick_template" });
}

function openAt(focus: DiscoverDestination) {
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        destination.set(focus);
    });
}
