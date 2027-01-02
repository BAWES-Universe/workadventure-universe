import type { DoorLook } from "@workadventure/map-editor";
import { writable } from "svelte/store";

/** The door picked from the panel, waiting for a tap on the map. */
export const doorInHandStore = writable<DoorLook | undefined>(undefined);

/** The area id of the door whose settings are open. */
export const doorSelectedStore = writable<string | undefined>(undefined);

/** Where the picked door is on screen (its picture's box), for the Settings, Turn and Delete buttons under it. */
export const doorScreenBoxStore = writable<{ x: number; y: number; width: number; height: number } | undefined>(
    undefined
);

/** Changes when a door on the map changes, so the panel reads it again. */
export const doorRevisionStore = writable<number>(0);

export function doorsChanged(): void {
    doorRevisionStore.update((revision) => revision + 1);
}
