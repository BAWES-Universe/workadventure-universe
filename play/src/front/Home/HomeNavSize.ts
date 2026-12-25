import { get, writable } from "svelte/store";

/**
 * The room the five tabs take (HomeNav.svelte): a bar that floats at the bottom of an upright phone, a rail down the
 * start side everywhere else. Both are 0 while there are no tabs, and everything is then laid out as it always was.
 */

/**
 * How much of the bottom of an upright phone the floating bar takes, the gaps around it included (--u-home-bar-space in
 * the styles). The page itself goes all the way down: what must stay in reach ends above this, what scrolls runs under
 * the bar. 0 while the bar is away (in a conversation).
 */
export const homeBarSpaceStore = writable(0);

/** How far down the page can be used: to the bottom of the window, or to the bar of tabs on an upright phone. */
export function pageHeight(): number {
    return window.innerHeight - get(homeBarSpaceStore);
}

/** The rail lies over the map, which keeps its size: the chat, the panels and the action bar start beside it. */
export const homeRailWidthStore = writable(0);

/** How far everything floats off the edges beside the compact rail (chat.scss). A computer has CHAT_FLOAT_INSET. */
export const COMPACT_INSET_PX = 8;

/** How much of the bar's end its buttons take. A panel that ends before them has the whole height of the screen. */
export const barButtonsWidthStore = writable(0);

/** On an upright phone with tabs, how much of the map's lower part an open page covers: the map is centred above it. */
export const mapCoveredBelowStore = writable(0);

/** How wide the room's pill among those buttons is (RoomPill.svelte): it can be shorter, the others can't. 0 = no pill. */
export const roomPillWidthStore = writable(0);

/** The shortest the room's pill gets: the eye, some of the name and the arrow. */
const SHORTEST_PILL_PX = 180;
/** The bar's own edge, and a gap. */
const BESIDE_PANEL_PX = 28;

export interface PanelAndBar {
    windowWidth: number;
    /** Where the open panel ends. */
    panelEnd: number;
    /** All the bar's buttons, the room's pill among them. */
    buttonsWidth: number;
    pillWidth: number;
}

/**
 * On a computer a panel has the whole height when it ends before the bar's buttons. The room's pill gives way first: the
 * answer is how wide it may be, or undefined when even the shortest pill does not fit and the panel opens under the bar.
 */
export function pillBesidePanel({ windowWidth, panelEnd, buttonsWidth, pillWidth }: PanelAndBar): number | undefined {
    if (buttonsWidth <= 0) return undefined;
    const others = Math.max(0, buttonsWidth - pillWidth);
    const left = windowWidth - panelEnd - BESIDE_PANEL_PX - others;
    return left >= (pillWidth > 0 ? SHORTEST_PILL_PX : 0) ? left : undefined;
}
