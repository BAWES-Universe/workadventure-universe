/**
 * What fingers do on a Brick's computer screen on a phone (mock "Brick's computer on a phone", slices 2 and 3).
 *
 * Two parts, both free of the page so they can be tested:
 *  - the view: how far the picture is zoomed and which part of it is in the box (kept as a centre in the picture's own 0..1 coordinates,
 *    so the same view still fits when the box changes size, for example when the phone turns);
 *  - the gestures: raw touches in, plain happenings out (a tap, a double tap, a press and hold, a drag, a pinch). What a happening does
 *    depends on who has the keyboard: while the person only watches, none of the happenings that reach the computer is ever called.
 */

export interface Point {
    x: number;
    y: number;
}

// ---- The view ----

export interface ZoomView {
    /** 1 shows the whole screen, as large as the box lets it be. */
    zoom: number;
    /** The middle of what is shown, in the picture's own coordinates (0..1 both ways). */
    cx: number;
    cy: number;
}

/** The box the picture is shown in, and the picture's own shape (width over height). */
export interface Geometry {
    boxWidth: number;
    boxHeight: number;
    aspect: number;
}

export const MAX_ZOOM = 4;
/** What a double tap zooms to. */
export const DOUBLE_TAP_ZOOM = 2.5;
export const FIT: ZoomView = { zoom: 1, cx: 0.5, cy: 0.5 };
/** A box this close to the picture's own shape (and the picture drawn to its width) is the one that hugs it. */
const ROUND_OFF = 0.0001;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** How big the picture is drawn at a zoom: whole at 1 (as large as fits the box), bigger after. */
export function pictureSize(zoom: number, g: Geometry): { width: number; height: number } {
    const aspect = g.aspect > 0 ? g.aspect : 1;
    const fitWidth = Math.max(ROUND_OFF, Math.min(g.boxWidth, g.boxHeight * aspect));
    return { width: fitWidth * zoom, height: (fitWidth / aspect) * zoom };
}

/** How much of the picture the box holds, each way (it can be more than 1 when the picture is smaller than the box). */
function span(zoom: number, g: Geometry): { x: number; y: number } {
    const size = pictureSize(zoom, g);
    return { x: g.boxWidth / size.width, y: g.boxHeight / size.height };
}

/** Keeps the zoom between the whole screen and the most, and the shown part inside the picture. */
export function clampView(view: ZoomView, g: Geometry): ZoomView {
    const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, 1, MAX_ZOOM);
    const shown = span(zoom, g);
    const axis = (centre: number, seen: number) =>
        seen >= 1 ? 0.5 : clamp(Number.isFinite(centre) ? centre : 0.5, seen / 2, 1 - seen / 2);
    return { zoom, cx: axis(view.cx, shown.x), cy: axis(view.cy, shown.y) };
}

/** Zooms to a new level and keeps the spot under (px, py) of the box (0..1 both ways) where it is. */
export function zoomAround(view: ZoomView, zoom: number, px: number, py: number, g: Geometry): ZoomView {
    const next = clamp(zoom, 1, MAX_ZOOM);
    const before = span(view.zoom, g);
    const after = span(next, g);
    const fx = view.cx + (px - 0.5) * before.x;
    const fy = view.cy + (py - 0.5) * before.y;
    return clampView({ zoom: next, cx: fx - (px - 0.5) * after.x, cy: fy - (py - 0.5) * after.y }, g);
}

/** Moves the view the way a finger drags the picture: the finger goes right, the picture goes right, so what is shown moves left. */
export function panView(view: ZoomView, dx: number, dy: number, g: Geometry): ZoomView {
    if (g.boxWidth <= 0 || g.boxHeight <= 0) return view;
    const size = pictureSize(view.zoom, g);
    return clampView({ zoom: view.zoom, cx: view.cx - dx / size.width, cy: view.cy - dy / size.height }, g);
}

/** A double tap: back to the whole screen when zoomed, else in on the spot that was tapped. */
export function doubleTapView(view: ZoomView, px: number, py: number, g: Geometry): ZoomView {
    return view.zoom > 1.05 ? FIT : zoomAround(view, DOUBLE_TAP_ZOOM, px, py, g);
}

/** The part of the picture that is in the box, as a rectangle of 0..1 (for the little map). */
export function shownPart(view: ZoomView, g: Geometry): { x: number; y: number; w: number; h: number } {
    const seen = span(view.zoom, g);
    const w = Math.min(1, seen.x);
    const h = Math.min(1, seen.y);
    return { x: clamp(view.cx - w / 2, 0, 1 - w), y: clamp(view.cy - h / 2, 0, 1 - h), w, h };
}

/** "2.4×": one digit after the point, and none when it is whole. */
export function zoomLabel(zoom: number): string {
    const rounded = Math.round(zoom * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}×`;
}

// ---- The gestures ----

/** How far a finger may wander and still be a tap or a hold (px). */
export const TOUCH_SLOP = 10;
/** How long a finger stays down before it is a press and hold (ms). */
export const HOLD_MS = 500;
/** Two taps this close in time and place are a double tap (ms, px). */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 40;

export interface GestureHost {
    /** The person has the keyboard and mouse. Read at the moment of each happening: nothing reaches the computer unless this is true. */
    control(): boolean;
    now(): number;
    setTimer(fn: () => void, ms: number): unknown;
    clearTimer(handle: unknown): void;

    // Both ways of using the screen: the view is the phone's own, and is never sent anywhere
    /** Two fingers: zoom by `ratio` around `at` and move the view by `move`. */
    pinch(ratio: number, at: Point, move: Point): void;
    /** One finger moves the view (only while watching). */
    pan(dx: number, dy: number): void;
    /** A tap while watching: it goes nowhere, and is told so. */
    watchTap(at: Point): void;
    /** A double tap while watching: zoom in there, or back to the whole screen. */
    watchDoubleTap(at: Point): void;

    // Only called while control() is true
    click(at: Point): void;
    rightClick(at: Point): void;
    /** A finger went down in control: a hold may be starting. */
    holdBegin(at: Point): void;
    /** The finger lifted or moved off before it became a hold. */
    holdEnd(): void;
    dragStart(at: Point): void;
    dragMove(at: Point): void;
    dragEnd(at: Point): void;
    /** One finger drags in control: the page on the computer scrolls. `dx`, `dy` are how far the finger moved. */
    scroll(at: Point, dx: number, dy: number): void;
}

type Phase = "idle" | "one" | "pan" | "scroll" | "held" | "drag" | "pinch";

export interface Gestures {
    /** Touches that are down after this event (`type` says what just happened). */
    update(type: "start" | "move" | "end" | "cancel", touches: Point[]): void;
    /** The person handed back, or the screen goes: whatever is half done is let go of. */
    reset(): void;
}

export function createGestures(host: GestureHost): Gestures {
    let phase: Phase = "idle";
    let startPoint: Point = { x: 0, y: 0 };
    let last: Point = { x: 0, y: 0 };
    let holdTimer: unknown;
    let holding = false;
    let lastTap: { at: Point; time: number } | undefined;
    let pinchDistance = 0;
    let pinchCenter: Point = { x: 0, y: 0 };
    let dragging = false;
    // What the person had when the touch began. A finger placed while only watching must never act as a click or scroll once control arrives, and the
    // other way round: any change ends the touch with nothing sent, and the finger is ignored until it lifts.
    let controlSeen = host.control();
    let fingers = 0;
    let ignoring = false;

    function stopHoldTimer() {
        if (holdTimer !== undefined) host.clearTimer(holdTimer);
        holdTimer = undefined;
    }

    function endHoldView() {
        if (holding) {
            holding = false;
            if (host.control()) host.holdEnd();
        }
    }

    function endDrag(at: Point) {
        if (!dragging) return;
        dragging = false;
        // The button goes up in any case: a drag that was left half done must not leave it pressed on the computer
        host.dragEnd(at);
    }

    function pinchState(touches: Point[]) {
        const [a, b] = touches;
        pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
        pinchCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }

    function reset() {
        stopHoldTimer();
        endHoldView();
        endDrag(last);
        phase = "idle";
        lastTap = undefined;
        // Fingers still down belong to a touch that began under other rules
        ignoring = fingers > 0;
    }

    function start(touches: Point[]) {
        if (touches.length >= 2) {
            // A second finger ends whatever one finger was doing, with nothing sent
            stopHoldTimer();
            endHoldView();
            endDrag(last);
            phase = "pinch";
            pinchState(touches);
            lastTap = undefined;
            return;
        }
        if (phase === "pinch") return;
        const point = touches[0];
        phase = "one";
        startPoint = point;
        last = point;
        if (host.control()) {
            holding = true;
            host.holdBegin(point);
            holdTimer = host.setTimer(() => {
                holdTimer = undefined;
                if (phase !== "one") return;
                phase = "held";
                // The ring is done: it right-clicks (and only if the person still has the screen)
                if (host.control()) host.rightClick(startPoint);
                holding = false;
            }, HOLD_MS);
        }
    }

    function move(touches: Point[]) {
        if (phase === "pinch") {
            if (touches.length < 2) return;
            const [a, b] = touches;
            const distance = Math.hypot(a.x - b.x, a.y - b.y);
            const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            if (pinchDistance > 0 && distance > 0) {
                host.pinch(distance / pinchDistance, pinchCenter, {
                    x: center.x - pinchCenter.x,
                    y: center.y - pinchCenter.y,
                });
            }
            pinchDistance = distance;
            pinchCenter = center;
            return;
        }
        if (touches.length === 0) return;
        const point = touches[0];
        const dx = point.x - last.x;
        const dy = point.y - last.y;
        const wandered = Math.hypot(point.x - startPoint.x, point.y - startPoint.y) > TOUCH_SLOP;
        if (phase === "one") {
            if (!wandered) return;
            stopHoldTimer();
            endHoldView();
            // The slop is part of the drag: it starts from where the finger first went down
            const sx = point.x - startPoint.x;
            const sy = point.y - startPoint.y;
            last = point;
            if (host.control()) {
                phase = "scroll";
                host.scroll(point, sx, sy);
            } else {
                phase = "pan";
                host.pan(sx, sy);
            }
            return;
        }
        last = point;
        if (phase === "pan") {
            host.pan(dx, dy);
        } else if (phase === "scroll") {
            if (host.control()) host.scroll(point, dx, dy);
        } else if (phase === "held") {
            // Still holding after the right-click, and now dragging: it selects or drags, from where the finger went down
            if (wandered && host.control()) {
                phase = "drag";
                dragging = true;
                host.dragStart(startPoint);
                host.dragMove(point);
            }
        } else if (phase === "drag") {
            if (host.control()) host.dragMove(point);
        }
    }

    function end(type: "end" | "cancel", touches: Point[]) {
        if (phase === "pinch") {
            if (touches.length === 0) phase = "idle";
            else if (touches.length >= 2) pinchState(touches);
            return;
        }
        if (touches.length > 0) return;
        stopHoldTimer();
        if (phase === "one") {
            endHoldView();
            if (type === "end") tap(last);
        } else if (phase === "drag") {
            endDrag(last);
        }
        phase = "idle";
    }

    function tap(point: Point) {
        const now = host.now();
        const again =
            lastTap &&
            now - lastTap.time <= DOUBLE_TAP_MS &&
            Math.hypot(point.x - lastTap.at.x, point.y - lastTap.at.y) <= DOUBLE_TAP_PX;
        if (host.control()) {
            // A quick second tap lands where the first did, so the computer reads it as a double click
            const at = again && lastTap ? lastTap.at : point;
            lastTap = again ? undefined : { at: point, time: now };
            host.click(at);
            return;
        }
        if (again) {
            lastTap = undefined;
            host.watchDoubleTap(point);
        } else {
            lastTap = { at: point, time: now };
            host.watchTap(point);
        }
    }

    return {
        update(type, touches) {
            const control = host.control();
            if (control !== controlSeen) {
                controlSeen = control;
                reset();
            }
            if (ignoring) {
                fingers = touches.length;
                if (type !== "start" && touches.length === 0) ignoring = false;
                return;
            }
            fingers = touches.length;
            if (type === "start") start(touches);
            else if (type === "move") move(touches);
            else end(type, touches);
            if (touches.length > 0) last = phase === "pinch" ? last : touches[0];
        },
        reset,
    };
}
