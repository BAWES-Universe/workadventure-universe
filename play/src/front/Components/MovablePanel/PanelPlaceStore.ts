import { readable, writable } from "svelte/store";
import type { Writable } from "svelte/store";
import { localUserStore } from "../../Connection/LocalUserStore";
import { DESKTOP_LAYOUT_MIN_WIDTH } from "../../Stores/BarInViewStore";
import type { PanelPlace, Rect } from "./panelGeometry";

/**
 * Panels can be moved and resized on a computer: a desktop-wide window and a mouse or trackpad. Phones and tablets keep
 * the panels where they are, whatever was saved.
 */
export const movablePanelsStore = readable(false, (set) => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia(`(min-width: ${DESKTOP_LAYOUT_MIN_WIDTH}px) and (pointer: fine)`);
    const update = () => set(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
});

export type PanelId = "chat" | "orbit";

/** Where each panel was last left on this computer; null is where it has always been. */
function createPanelPlaceStore(id: PanelId): Writable<PanelPlace | null> {
    const store = writable<PanelPlace | null>(localUserStore.getPanelPlace(id));
    return {
        subscribe: store.subscribe,
        set: (place) => {
            localUserStore.setPanelPlace(id, place);
            store.set(place);
        },
        update: (updater) =>
            store.update((current) => {
                const place = updater(current);
                localUserStore.setPanelPlace(id, place);
                return place;
            }),
    };
}

export const chatPlaceStore = createPanelPlaceStore("chat");
export const orbitPlaceStore = createPanelPlaceStore("orbit");

/** A panel is being dragged or resized: it is the one in front, wherever it passes. */
export const panelDraggingStore = writable(false);

/** While a panel is dragged against a side: the box it takes if let go there. */
export const dockPreviewStore = writable<Rect | null>(null);
