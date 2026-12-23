import type { Readable } from "svelte/store";
import { derived } from "svelte/store";
import { chatSheetLayoutStore } from "../Chat/ChatSheetStore";
import { highlightFullScreen } from "../Stores/ActionsCamStore";
import { DESKTOP_LAYOUT_MIN_WIDTH } from "../Stores/BarInViewStore";
import { windowSize } from "../Stores/CoWebsiteStore";
import { highlightedEmbedScreen } from "../Stores/HighlightedEmbedScreenStore";
import { mapEditorToolbarInUseStore } from "../Stores/MapEditorStore";

/** A bar at the bottom (an upright phone), or a rail down the start side: a computer's, or a compact one on small screens. */
export type HomeNavPlace = "bar" | "floating" | "compact";

/** Where the tabs are drawn. Undefined while something takes the whole screen: they step aside and come back. */
export const homeNavPlaceStore: Readable<HomeNavPlace | undefined> = derived(
    [chatSheetLayoutStore, windowSize, mapEditorToolbarInUseStore, highlightFullScreen, highlightedEmbedScreen],
    ([$uprightPhone, $windowSize, $editingRoom, $fullScreen, $highlighted]) => {
        if ($fullScreen && $highlighted) return undefined;
        const wide = $windowSize.width >= DESKTOP_LAYOUT_MIN_WIDTH;
        // The room editor takes a phone's or a small window's whole screen until Done, as it does with the bar.
        if ($editingRoom && !wide) return undefined;
        if ($uprightPhone) return "bar";
        return wide ? "floating" : "compact";
    }
);
