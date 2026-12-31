import { writable } from "svelte/store";

/** A universe's Showcase or one of its collections; `offer` also opens "Offer your work" on it. */
export type ShowcaseDestination = { universeId: string; collectionId?: string; offer?: boolean };
export type Destination = {
    artifactId?: string;
    maker?: string;
    showcase?: ShowcaseDestination;
    /** A category, or "new" with only a tag. */
    shelf?: string;
    tag?: string;
};

// A one-shot destination. The window can be new, or already mounted behind an open page.
export const destination = writable<Destination | undefined>(undefined);
export const inDiscover = writable(false);
// One-shot: somebody asked for their own things ("All your artifacts"), so a window left on Discover turns to Yours.
export const yoursAsked = writable(false);

function show(to: Destination) {
    void import("../openYourArtifacts").then(({ openArtifactsWindow }) => {
        openArtifactsWindow();
        yoursAsked.set(false);
        destination.set(to);
    });
}

export function openDiscover(artifactId?: string, maker?: string) {
    show(maker ? { maker } : { artifactId });
}

export function openCategory(shelf: string, tag?: string) {
    show({ shelf, tag });
}

export function openShowcase(showcase: ShowcaseDestination) {
    show({ showcase });
}
