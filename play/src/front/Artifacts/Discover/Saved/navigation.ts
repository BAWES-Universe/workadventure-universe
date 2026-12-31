import { writable } from "svelte/store";
import { openDiscover } from "../open";

// Opening the same maker twice is a fresh read, including from a visit card
// shown before the artifact window has ever been mounted.
export const requestedMaker = writable<string | undefined>();
export function openMaker(handle: string) {
    openDiscover(undefined, handle);
}

// "Your page": the Yours tab, from its start
export const yoursRequest = writable(false);
export function openYourPage() {
    void import("../../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        yoursRequest.set(true);
    });
}
