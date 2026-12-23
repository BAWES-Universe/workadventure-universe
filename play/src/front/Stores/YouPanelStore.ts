import { writable } from "svelte/store";

export type YouPanelTab = "name" | "avatar" | "companion";

/** The "You in this room" panel: the tab it is open on, or undefined while it is closed. */
export const youPanelStore = writable<YouPanelTab | undefined>(undefined);
