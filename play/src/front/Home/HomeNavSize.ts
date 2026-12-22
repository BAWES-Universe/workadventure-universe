import { get, writable } from "svelte/store";

/**
 * The room the five tabs take (HomeNav.svelte): a bar at the bottom of an upright phone, a rail down the start side
 * everywhere else. Both are 0 while there are no tabs, and everything is then laid out as it always was.
 */

/** On an upright phone the page itself ends where the bar starts, as it starts below the installed app's title bar. */
export const homeBarHeightStore = writable(0);

/** How far down the page goes: to the bottom of the window, or to the tabs' bar on an upright phone. */
export function pageHeight(): number {
    return window.innerHeight - get(homeBarHeightStore);
}

/** The rail lies over the map, which keeps its size: the chat, the panels and the action bar start beside it. */
export const homeRailWidthStore = writable(0);

/** How much of the bar's end its buttons take. A panel that ends before them has the whole height of the screen. */
export const barButtonsWidthStore = writable(0);

/** On an upright phone with tabs, how much of the map's lower part an open sheet covers: the map is centred above it. */
export const mapCoveredBelowStore = writable(0);
