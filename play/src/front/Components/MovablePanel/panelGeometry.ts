/**
 * Where the chat and Orbit sit on a computer once someone has moved them. Everything here is plain arithmetic on boxes
 * measured from the game's top left corner.
 */
import { z } from "zod";

/** The gap a panel keeps from the screen's sides and bottom (chat.scss and Modal.svelte use the same). */
export const PANEL_INSET = 16;
/** Panels open under the bar, and are never moved over it: its buttons stay within reach. */
export const PANEL_TOP = 96;
/** How far past the side gap a panel has to be pushed to lock to that side. */
export const DOCK_PUSH = 8;
/** One press of an arrow key. */
export const KEY_STEP = 24;
/** The height a panel takes the first time it is pulled off a side, if the screen has room for it. */
const FLOATING_HEIGHT = 640;

export type PanelSide = "left" | "right";
export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface Size {
    width: number;
    height: number;
}

export interface Rect extends Size {
    x: number;
    y: number;
}

/**
 * A panel that has been moved or resized. `docked` locks it to a side at full height; otherwise it floats at x, y.
 * `width` is the panel's own width once it has been changed (the chat keeps its width elsewhere and leaves it unused).
 * `height` is the height it floats at, kept while docked for the next time it is pulled off.
 */
export const PanelPlaceSchema = z.object({
    docked: z.enum(["left", "right"]).nullable(),
    x: z.number(),
    y: z.number(),
    width: z.number().nullable(),
    height: z.number().nullable(),
});
export type PanelPlace = z.infer<typeof PanelPlaceSchema>;

export interface PanelLimits {
    minWidth: number;
    minHeight: number;
}

function between(value: number, min: number, max: number): number {
    // A screen too small for the minimum keeps the panel on screen rather than at its minimum.
    return Math.max(Math.min(min, max), Math.min(value, max));
}

const maxWidth = (area: Size) => area.width - 2 * PANEL_INSET;
const maxHeight = (area: Size) => area.height - PANEL_TOP - PANEL_INSET;

/** The box a panel takes when it is locked to a side. */
export function dockedRect(side: PanelSide, width: number, area: Size): Rect {
    const shown = Math.min(width, maxWidth(area));
    return {
        x: side === "left" ? PANEL_INSET : area.width - PANEL_INSET - shown,
        y: PANEL_TOP,
        width: shown,
        height: maxHeight(area),
    };
}

/** The same box, kept whole on the screen and under the bar. */
export function keepOnScreen(rect: Rect, area: Size): Rect {
    const width = Math.min(rect.width, maxWidth(area));
    const height = Math.min(rect.height, maxHeight(area));
    return {
        x: between(rect.x, PANEL_INSET, area.width - PANEL_INSET - width),
        y: between(rect.y, PANEL_TOP, area.height - PANEL_INSET - height),
        width,
        height,
    };
}

/** The height a panel floats at: the one it had last, or a comfortable part of the screen. */
export function floatingHeight(remembered: number | null, area: Size): number {
    return Math.min(remembered ?? Math.min(FLOATING_HEIGHT, Math.round(maxHeight(area) * 0.75)), maxHeight(area));
}

/** Moving a panel. `dock` names the side it locks to if it is let go there. */
export function moveRect(start: Rect, dx: number, dy: number, area: Size): { rect: Rect; dock: PanelSide | null } {
    const x = start.x + dx;
    const dock =
        x < PANEL_INSET - DOCK_PUSH ? "left" : x + start.width > area.width - PANEL_INSET + DOCK_PUSH ? "right" : null;
    return { rect: keepOnScreen({ ...start, x, y: start.y + dy }, area), dock };
}

/** Dragging an edge or a corner: that side follows, the opposite one stays where it is. */
export function resizeRect(
    start: Rect,
    edge: ResizeEdge,
    dx: number,
    dy: number,
    area: Size,
    limits: PanelLimits
): Rect {
    let { x, y, width, height } = start;
    const right = x + width;
    const bottom = y + height;
    if (edge.includes("e")) {
        width = between(width + dx, limits.minWidth, area.width - PANEL_INSET - x);
    }
    if (edge.includes("w")) {
        width = between(width - dx, limits.minWidth, right - PANEL_INSET);
        x = right - width;
    }
    if (edge.includes("s")) {
        height = between(height + dy, limits.minHeight, area.height - PANEL_INSET - y);
    }
    if (edge.includes("n")) {
        height = between(height - dy, limits.minHeight, bottom - PANEL_TOP);
        y = bottom - height;
    }
    return { x, y, width, height };
}

/**
 * The inline style that puts a moved panel in its place. The limits are CSS, so a window made smaller keeps the panel
 * on screen, and made bigger again gives it back the place it had. Height and top are left to the stylesheet when the
 * panel is locked to a side.
 */
export function placeStyle(place: PanelPlace, width: number | null): string {
    const shownWidth = width === null ? "" : `min(${width}px, 100% - ${2 * PANEL_INSET}px)`;
    const size = width === null ? "" : `width: ${shownWidth}; max-width: ${shownWidth}; `;
    if (place.docked === "left") return `${size}left: ${PANEL_INSET}px; right: auto;`;
    if (place.docked === "right") return `${size}right: ${PANEL_INSET}px; left: auto;`;
    const height = `${place.height ?? FLOATING_HEIGHT}px`;
    const shownHeight = `min(${height}, 100% - ${PANEL_TOP + PANEL_INSET}px)`;
    const left = `max(${PANEL_INSET}px, min(${place.x}px, 100% - ${PANEL_INSET}px - ${shownWidth || "0px"}))`;
    const top = `max(${PANEL_TOP}px, min(${place.y}px, 100% - ${PANEL_INSET}px - ${shownHeight}))`;
    return `${size}left: ${left}; right: auto; top: ${top}; height: ${shownHeight};`;
}

/** The box a panel shows in, from where it was left: what the layout needs to know what lies under it. */
export function shownRect(place: PanelPlace | null, homeSide: PanelSide, width: number, area: Size): Rect {
    const side = place ? place.docked : homeSide;
    if (side !== null) return dockedRect(side, width, area);
    return keepOnScreen(
        { x: place?.x ?? 0, y: place?.y ?? 0, width, height: floatingHeight(place?.height ?? null, area) },
        area
    );
}

export function overlaps(a: Rect, b: Rect): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The zoom buttons and Express, in the bottom right corner of the game. */
export function cornerColumnRect(area: Size): Rect {
    const width = 80;
    const height = 280;
    return { x: area.width - width, y: area.height - height, width, height };
}

/** Orbit comes a third of the screen wide, and follows the screen until someone gives it a width (Modal.svelte). */
export const ORBIT_HOME_WIDTH_SHARE = 0.33;
