/**
 * Where the picture of a Brick's screen sits on a phone (item 53): fitted to the space, zoomed with two fingers or a double tap, and
 * moved by dragging. Pure numbers, so it can be tested: the component only draws what this says.
 *
 * `zoom` 1 is Fit (the whole screen). `x` and `y` are the picture's top left inside the box that shows it, never more than 0 once the
 * picture is larger than the box.
 */

export interface Size {
    width: number;
    height: number;
}

export interface ScreenViewState {
    zoom: number;
    x: number;
    y: number;
}

/** How far a double tap zooms in, as the mock shows it ("Fit · 2.4×"). */
export const DOUBLE_TAP_ZOOM = 2.4;
/** The most a pinch zooms: past the screen's own size on a narrow phone, which is as far as there is anything to see. */
export const MAX_ZOOM = 4;

export const FIT: ScreenViewState = { zoom: 1, x: 0, y: 0 };

/** The scale at which the whole screen fits the space. */
export function fitScale(screen: Size, space: Size): number {
    if (screen.width <= 0 || screen.height <= 0 || space.width <= 0 || space.height <= 0) return 0;
    return Math.min(space.width / screen.width, space.height / screen.height);
}

export interface Placed {
    /** The box that shows the picture: it hugs the picture at Fit and grows to use the free height when zoomed. */
    box: Size;
    /** The picture itself, which is what the viewer scales the screen to. */
    picture: Size;
    x: number;
    y: number;
}

export function place(view: ScreenViewState, screen: Size, space: Size): Placed {
    const scale = fitScale(screen, space) * view.zoom;
    const picture = { width: screen.width * scale, height: screen.height * scale };
    const box = { width: space.width, height: Math.min(space.height, picture.height) };
    return {
        box,
        picture,
        x: picture.width <= box.width ? (box.width - picture.width) / 2 : clamp(view.x, box.width - picture.width, 0),
        y: picture.height <= box.height ? 0 : clamp(view.y, box.height - picture.height, 0),
    };
}

/** The view after a zoom that keeps the point under `at` (in the box's own coordinates) under the fingers, and moves it by `by`. */
export function zoomAt(
    view: ScreenViewState,
    zoom: number,
    at: { x: number; y: number },
    screen: Size,
    space: Size,
    by: { x: number; y: number } = { x: 0, y: 0 }
): ScreenViewState {
    const before = place(view, screen, space);
    const next = clamp(zoom, 1, MAX_ZOOM);
    if (next === 1) return FIT;
    const ratio = next / view.zoom;
    const moved = {
        zoom: next,
        x: at.x - (at.x - before.x) * ratio + by.x,
        y: at.y - (at.y - before.y) * ratio + by.y,
    };
    const after = place(moved, screen, space);
    return { zoom: next, x: after.x, y: after.y };
}

export function panBy(view: ScreenViewState, dx: number, dy: number, screen: Size, space: Size): ScreenViewState {
    if (view.zoom === 1) return view;
    const now = place(view, screen, space);
    const moved = place({ zoom: view.zoom, x: now.x + dx, y: now.y + dy }, screen, space);
    return { zoom: view.zoom, x: moved.x, y: moved.y };
}

/** The part of the screen that is in the box, as shares of the whole (0 to 1): what the small map outlines. */
export function visibleShare(placed: Placed): { left: number; top: number; width: number; height: number } {
    const { box, picture, x, y } = placed;
    if (picture.width <= 0 || picture.height <= 0) return { left: 0, top: 0, width: 1, height: 1 };
    return {
        left: Math.max(0, -x) / picture.width,
        top: Math.max(0, -y) / picture.height,
        width: Math.min(1, box.width / picture.width),
        height: Math.min(1, box.height / picture.height),
    };
}

/** "2.4" for the chip: one decimal, and no ".0". */
export const zoomText = (zoom: number): string => String(Math.round(zoom * 10) / 10);

function clamp(value: number, low: number, high: number): number {
    return Math.min(high, Math.max(low, value));
}
