import { get, writable } from "svelte/store";
import { homeNavShownStore } from "../../Home/HomePanelStore";

// A one-shot destination. The window can be new, or already mounted behind an open page.
export const destination = writable<{ artifactId?: string; maker?: string } | undefined>(undefined);
export const inDiscover = writable(false);

export function openDiscover(artifactId?: string, maker?: string) {
    if (get(homeNavShownStore)) {
        // With the tabs, Discover is a tab of its own (DiscoverTab.svelte).
        destination.set(maker ? { maker } : { artifactId });
        void import("../../Home/HomeTabs").then(({ openHomeTab }) => openHomeTab("discover"));
        return;
    }
    void import("../openYourArtifacts").then(({ openYourArtifacts }) => {
        openYourArtifacts();
        destination.set(maker ? { maker } : { artifactId });
    });
}
