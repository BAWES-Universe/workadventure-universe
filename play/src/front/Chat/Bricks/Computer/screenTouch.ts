/**
 * What fingers on a Brick's screen do (item 53, mock approved 23 Dec). Two different things, never mixed:
 *
 *  - WATCHING only ever moves the person's own view (pinch, double tap, drag). Nothing here can reach the computer: every path to it
 *    goes through `click`, `hold`, `drag`, `scroll` below, and each of those asks `inControl()` first.
 *  - IN CONTROL (after Take over): tap clicks, press and hold right-clicks (hold and drag to select or drag), one finger scrolls the
 *    page, two fingers zoom and move the view.
 *
 * Points are in the box's own coordinates. The page turns them into points of the computer's screen.
 */

export interface Point {
    x: number;
    y: number;
}

/** Mouse buttons as the screen protocol (RFB) counts them. */
export const BUTTON_LEFT = 1;
export const BUTTON_RIGHT = 4;
export const SCROLL_UP = 8;
export const SCROLL_DOWN = 16;
export const SCROLL_LEFT = 32;
export const SCROLL_RIGHT = 64;

export interface ScreenTouchDeps {
    /** Whether the keyboard and mouse are the person's right now. Read at the moment of every send, never remembered. */
    inControl(): boolean;
    /** Whether the point is on the computer's picture, not beside it: nothing is pressed from outside. */
    onPicture?(point: Point): boolean;
    /** Sends the mouse to the computer: where it is, and which buttons are down. */
    send(point: Point, buttons: number): void;
    /** Moves the person's own view. */
    pan(dx: number, dy: number): void;
    /** Zooms the person's own view around a point, moving it by `by` too. */
    pinch(factor: number, at: Point, by: Point): void;
    /** Zooms in on a point, or back to Fit. */
    toggleZoom(at: Point): void;
    /** A click or right-click landed here: the ring shows where. */
    landed(point: Point, right: boolean): void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    now?: () => number;
}

export interface ScreenTouch {
    down(id: number, point: Point): void;
    move(id: number, point: Point): void;
    up(id: number, point: Point): void;
    /** The system took the finger away: nothing it was about to do is done, and a button held down is let go. */
    cancel(id: number): void;
    /** The screen changed hands or closed: everything in progress is dropped. */
    reset(): void;
}

/** A finger that moved less than this has not started to drag. */
export const SLOP_PX = 10;
/** Press and hold, the time phones themselves use. */
export const HOLD_MS = 500;
/** Two taps this close in time and place are a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 30;
/** How far a finger drags for one step of the computer's scroll wheel. */
export const SCROLL_STEP_PX = 24;

type Phase =
    | "idle"
    /** One finger is down and has not decided what it is. */
    | "pressed"
    /** Held long enough to be a right click, not yet lifted or moved. */
    | "held"
    /** The left button is down on the computer and follows the finger. */
    | "dragging"
    /** Scrolling the page on the computer, or moving the view while watching. */
    | "scrolling"
    | "panning"
    | "pinching"
    /** After two fingers: the one left does nothing until it is lifted. */
    | "spent";

export function createScreenTouch(deps: ScreenTouchDeps): ScreenTouch {
    const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const now = deps.now ?? (() => Date.now());

    const fingers = new Map<number, Point>();
    let phase: Phase = "idle";
    let start: Point = { x: 0, y: 0 };
    let last: Point = { x: 0, y: 0 };
    let holdTimer: unknown;
    let pressedAt = 0;
    let scrollX = 0;
    let scrollY = 0;
    let lastTap: { at: number; point: Point } | undefined;

    const onPicture = (point: Point) => deps.onPicture?.(point) ?? true;
    const send = (point: Point, buttons: number) => {
        if (deps.inControl()) deps.send(point, buttons);
    };

    function stopHold() {
        if (holdTimer !== undefined) clearTimer(holdTimer);
        holdTimer = undefined;
    }

    /** Lets go of a button held on the computer, where the finger last was. */
    function letGo() {
        if (phase === "dragging") send(last, 0);
    }

    function two(): [Point, Point] {
        const [first, second] = [...fingers.values()];
        return [first, second];
    }
    const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const apart = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

    function scroll(dx: number, dy: number) {
        // The page follows the finger: a finger going up reads further down
        scrollX += dx;
        scrollY += dy;
        while (Math.abs(scrollY) >= SCROLL_STEP_PX) {
            const button = scrollY < 0 ? SCROLL_DOWN : SCROLL_UP;
            scrollY += scrollY < 0 ? SCROLL_STEP_PX : -SCROLL_STEP_PX;
            send(start, button);
            send(start, 0);
        }
        while (Math.abs(scrollX) >= SCROLL_STEP_PX) {
            const button = scrollX < 0 ? SCROLL_RIGHT : SCROLL_LEFT;
            scrollX += scrollX < 0 ? SCROLL_STEP_PX : -SCROLL_STEP_PX;
            send(start, button);
            send(start, 0);
        }
    }

    function tap(point: Point) {
        if (deps.inControl()) {
            if (!onPicture(point)) return;
            // Sent at once: a second tap right after is the computer's own double click
            send(point, BUTTON_LEFT);
            send(point, 0);
            deps.landed(point, false);
            return;
        }
        const at = now();
        // A finger that rested is not a tap, so it never pairs with the next one into a double tap
        if (at - pressedAt >= HOLD_MS) {
            lastTap = undefined;
            return;
        }
        if (lastTap && at - lastTap.at <= DOUBLE_TAP_MS && apart(lastTap.point, point) <= DOUBLE_TAP_PX) {
            lastTap = undefined;
            deps.toggleZoom(point);
        } else {
            lastTap = { at, point };
        }
    }

    return {
        down(id, point) {
            fingers.set(id, point);
            if (fingers.size === 1) {
                phase = "pressed";
                pressedAt = now();
                start = point;
                last = point;
                scrollX = 0;
                scrollY = 0;
                stopHold();
                if (deps.inControl() && onPicture(point))
                    holdTimer = setTimer(() => {
                        holdTimer = undefined;
                        if (phase === "pressed" && deps.inControl()) phase = "held";
                    }, HOLD_MS);
                return;
            }
            stopHold();
            letGo();
            lastTap = undefined;
            phase = "pinching";
        },
        move(id, point) {
            const before = fingers.get(id);
            if (!before) return;
            if (phase === "pinching" && fingers.size >= 2) {
                const [a, b] = two();
                const centre = middle(a, b);
                const width = apart(a, b);
                fingers.set(id, point);
                const [c, d] = two();
                const next = middle(c, d);
                deps.pinch(width > 0 ? apart(c, d) / width : 1, centre, { x: next.x - centre.x, y: next.y - centre.y });
                return;
            }
            fingers.set(id, point);
            const dx = point.x - last.x;
            const dy = point.y - last.y;
            if (phase === "pressed") {
                if (apart(point, start) < SLOP_PX) return;
                stopHold();
                phase = deps.inControl() ? "scrolling" : "panning";
            } else if (phase === "held") {
                if (apart(point, start) < SLOP_PX) return;
                phase = "dragging";
                send(start, BUTTON_LEFT);
            }
            if (phase === "scrolling") scroll(dx, dy);
            else if (phase === "panning") deps.pan(dx, dy);
            else if (phase === "dragging") send(point, BUTTON_LEFT);
            last = point;
        },
        up(id, point) {
            if (!fingers.delete(id)) return;
            stopHold();
            if (fingers.size > 0) {
                if (phase === "pinching" && fingers.size === 1) phase = "spent";
                return;
            }
            if (phase === "pressed") tap(start);
            else if (phase === "held" && deps.inControl()) {
                send(start, BUTTON_RIGHT);
                send(start, 0);
                deps.landed(start, true);
            } else if (phase === "dragging") {
                last = point;
                send(point, 0);
            }
            phase = "idle";
        },
        cancel(id) {
            if (!fingers.delete(id)) return;
            stopHold();
            letGo();
            phase = fingers.size > 0 ? "spent" : "idle";
        },
        reset() {
            stopHold();
            letGo();
            fingers.clear();
            lastTap = undefined;
            phase = "idle";
        },
    };
}
