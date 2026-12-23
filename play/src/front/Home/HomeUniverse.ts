import { writable } from "svelte/store";
import { openHomeTab } from "./HomeTabs";

export type UniverseTab = "rooms" | "people" | "library";

export interface OpenUniverse {
    id: string;
    name: string;
    tab: UniverseTab;
}

const { subscribe, set, update } = writable<OpenUniverse | undefined>(undefined);

/** The universe whose page is open in Space (UniversePage.svelte). It stays open from one tab to another. */
export const homeUniverseStore = {
    subscribe,
    open({ id, name }: { id: string; name: string }, tab: UniverseTab = "rooms"): void {
        set({ id, name, tab });
        openHomeTab("space");
    },
    showTab(tab: UniverseTab): void {
        update((open) => open && { ...open, tab });
    },
    close(): void {
        set(undefined);
    },
};
