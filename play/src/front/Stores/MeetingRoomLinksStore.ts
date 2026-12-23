import { writable } from "svelte/store";

/** The meeting room settings (by property id) of the areas we stand in. */
export const insideMeetingRoomsStore = writable<ReadonlySet<string>>(new Set());

export function setInsideMeetingRoom(propertyId: string, inside: boolean): void {
    insideMeetingRoomsStore.update((ids) => {
        const next = new Set(ids);
        if (inside) next.add(propertyId);
        else next.delete(propertyId);
        return next;
    });
}

/** Counts changes to the map's areas, so what is read from them is read again. */
export const mapAreasChangedStore = writable(0);
