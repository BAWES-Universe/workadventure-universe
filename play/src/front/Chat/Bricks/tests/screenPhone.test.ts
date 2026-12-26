import { describe, expect, it, vi } from "vitest";

/**
 * Using a Brick's computer from a phone (item 53): what fingers do, where the picture sits, and what the phone keyboard sends. The
 * first thing held is that watching never touches the computer, whatever the fingers do.
 */
import {
    BUTTON_LEFT,
    BUTTON_RIGHT,
    DOUBLE_TAP_MS,
    HOLD_MS,
    SCROLL_DOWN,
    SCROLL_LEFT,
    SCROLL_RIGHT,
    SCROLL_UP,
    createScreenTouch,
    type Point,
    type ScreenTouch,
} from "../Computer/screenTouch";
import { FIT, MAX_ZOOM, panBy, place, visibleShare, zoomAt, zoomText } from "../Computer/screenView";
import { KEY_BACKSPACE, KEY_ENTER, KEY_TAB, keysForChange, keysymOf } from "../Computer/screenKeys";

function fingers(inControl: boolean) {
    const state = { inControl, at: 1000 };
    const sent: [number, number, number][] = [];
    const deps = {
        inControl: () => state.inControl,
        send: vi.fn((point: Point, buttons: number) => void sent.push([point.x, point.y, buttons])),
        pan: vi.fn(),
        pinch: vi.fn(),
        toggleZoom: vi.fn(),
        landed: vi.fn(),
        now: () => state.at,
    };
    return { state, sent, deps, touch: createScreenTouch(deps) };
}

const tap = (touch: ScreenTouch, x = 100, y = 100) => {
    touch.down(1, { x, y });
    touch.up(1, { x, y });
};

/** Everything a person's fingers can do, one after another. */
function everyGesture(touch: ScreenTouch, state: { at: number }) {
    tap(touch);
    state.at += 100;
    tap(touch);
    state.at += 1000;
    // press and hold, then let go; press and hold, then drag
    touch.down(1, { x: 50, y: 50 });
    vi.advanceTimersByTime(HOLD_MS + 10);
    touch.up(1, { x: 50, y: 50 });
    touch.down(1, { x: 50, y: 50 });
    vi.advanceTimersByTime(HOLD_MS + 10);
    touch.move(1, { x: 120, y: 120 });
    touch.up(1, { x: 120, y: 120 });
    // one finger dragged every way
    touch.down(1, { x: 200, y: 200 });
    touch.move(1, { x: 200, y: 100 });
    touch.move(1, { x: 300, y: 300 });
    touch.up(1, { x: 300, y: 300 });
    // two fingers, and the one that stays
    touch.down(1, { x: 100, y: 100 });
    touch.down(2, { x: 200, y: 100 });
    touch.move(2, { x: 300, y: 140 });
    touch.up(2, { x: 300, y: 140 });
    touch.move(1, { x: 10, y: 10 });
    touch.up(1, { x: 10, y: 10 });
    // taken away by the system, and dropped
    touch.down(1, { x: 5, y: 5 });
    touch.cancel(1);
    touch.down(1, { x: 5, y: 5 });
    touch.reset();
}

describe("fingers while watching", () => {
    it("send nothing at all to the computer, whatever they do", () => {
        vi.useFakeTimers();
        const { touch, deps, state } = fingers(false);
        everyGesture(touch, state);
        expect(deps.send).not.toHaveBeenCalled();
        expect(deps.landed).not.toHaveBeenCalled();
        // ...while they do move the person's own view
        expect(deps.pan).toHaveBeenCalled();
        expect(deps.pinch).toHaveBeenCalled();
        expect(deps.toggleZoom).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it("zoom on a double tap only, not on two separate taps", () => {
        const { touch, deps, state } = fingers(false);
        tap(touch);
        state.at += DOUBLE_TAP_MS + 1;
        tap(touch);
        expect(deps.toggleZoom).not.toHaveBeenCalled();
        state.at += 50;
        tap(touch);
        expect(deps.toggleZoom).toHaveBeenCalledTimes(1);
    });

    it("do not count a finger that rested as half of a double tap", () => {
        const { touch, deps, state } = fingers(false);
        touch.down(1, { x: 100, y: 100 });
        state.at += HOLD_MS + 200;
        touch.up(1, { x: 100, y: 100 });
        state.at += 100;
        tap(touch);
        expect(deps.toggleZoom).not.toHaveBeenCalled();
    });

    it("start sending only once the person has taken over", () => {
        const { touch, sent, state } = fingers(false);
        tap(touch);
        expect(sent).toEqual([]);
        state.inControl = true;
        tap(touch, 40, 60);
        expect(sent).toEqual([
            [40, 60, BUTTON_LEFT],
            [40, 60, 0],
        ]);
    });
});

describe("fingers after take over", () => {
    it("tap clicks, at once, and marks where", () => {
        const { touch, sent, deps } = fingers(true);
        tap(touch, 30, 40);
        expect(sent).toEqual([
            [30, 40, BUTTON_LEFT],
            [30, 40, 0],
        ]);
        expect(deps.landed).toHaveBeenCalledWith({ x: 30, y: 40 }, false);
    });

    it("press and hold right-clicks", () => {
        vi.useFakeTimers();
        const { touch, sent, deps } = fingers(true);
        touch.down(1, { x: 30, y: 40 });
        vi.advanceTimersByTime(HOLD_MS);
        touch.up(1, { x: 30, y: 40 });
        expect(sent).toEqual([
            [30, 40, BUTTON_RIGHT],
            [30, 40, 0],
        ]);
        expect(deps.landed).toHaveBeenCalledWith({ x: 30, y: 40 }, true);
        vi.useRealTimers();
    });

    it("hold then drag holds the left button until the finger lifts", () => {
        vi.useFakeTimers();
        const { touch, sent } = fingers(true);
        touch.down(1, { x: 10, y: 10 });
        vi.advanceTimersByTime(HOLD_MS);
        touch.move(1, { x: 60, y: 10 });
        touch.up(1, { x: 60, y: 10 });
        expect(sent).toEqual([
            [10, 10, BUTTON_LEFT],
            [60, 10, BUTTON_LEFT],
            [60, 10, 0],
        ]);
        vi.useRealTimers();
    });

    it("one finger scrolls the page the way the finger drags it, each way", () => {
        for (const [move, button] of [
            [{ x: 100, y: 70 }, SCROLL_DOWN],
            [{ x: 100, y: 130 }, SCROLL_UP],
            [{ x: 70, y: 100 }, SCROLL_RIGHT],
            [{ x: 130, y: 100 }, SCROLL_LEFT],
        ] as const) {
            const { touch, sent } = fingers(true);
            touch.down(1, { x: 100, y: 100 });
            touch.move(1, move);
            touch.up(1, move);
            expect(sent).toEqual([
                [100, 100, button],
                [100, 100, 0],
            ]);
        }
    });

    it("two fingers only move the view, and let go of a button that was held down", () => {
        vi.useFakeTimers();
        const { touch, sent, deps } = fingers(true);
        touch.down(1, { x: 10, y: 10 });
        vi.advanceTimersByTime(HOLD_MS);
        touch.move(1, { x: 60, y: 10 });
        touch.down(2, { x: 200, y: 10 });
        expect(sent.at(-1)).toEqual([60, 10, 0]);
        const before = sent.length;
        touch.move(2, { x: 260, y: 30 });
        touch.up(2, { x: 260, y: 30 });
        touch.move(1, { x: 0, y: 0 });
        touch.up(1, { x: 0, y: 0 });
        expect(sent).toHaveLength(before);
        expect(deps.pinch).toHaveBeenCalled();
        vi.useRealTimers();
    });

    it("sends nothing more once the screen is handed back mid-gesture", () => {
        const { touch, sent, state } = fingers(true);
        touch.down(1, { x: 100, y: 100 });
        state.inControl = false;
        touch.move(1, { x: 100, y: 20 });
        touch.up(1, { x: 100, y: 20 });
        tap(touch);
        expect(sent).toEqual([]);
    });
});

const screen = { width: 1440, height: 900 };
const phone = { width: 360, height: 500 };

describe("where the picture sits on a phone", () => {
    it("fits the width, with no bands, at Fit", () => {
        const placed = place(FIT, screen, phone);
        expect(placed.picture).toEqual({ width: 360, height: 225 });
        expect(placed.box).toEqual({ width: 360, height: 225 });
        expect([placed.x, placed.y]).toEqual([0, 0]);
        expect(visibleShare(placed)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    });

    it("zooms around the tapped spot, grows the box, and never shows past an edge", () => {
        const view = zoomAt(FIT, 2.4, { x: 180, y: 112.5 }, screen, phone);
        const placed = place(view, screen, phone);
        expect(placed.box.height).toBe(500);
        // the middle stays in the middle across
        expect(placed.x).toBeCloseTo(180 - 180 * 2.4);
        expect(placed.y).toBeGreaterThanOrEqual(placed.box.height - placed.picture.height);
        expect(placed.y).toBeLessThanOrEqual(0);
        const far = panBy(view, -10_000, -10_000, screen, phone);
        const edge = place(far, screen, phone);
        expect(edge.x).toBeCloseTo(edge.box.width - edge.picture.width);
        const share = visibleShare(edge);
        expect(share.left + share.width).toBeCloseTo(1);
    });

    it("stops at the most zoom, returns to Fit, and does not move at Fit", () => {
        expect(zoomAt(FIT, 100, { x: 0, y: 0 }, screen, phone).zoom).toBe(MAX_ZOOM);
        expect(zoomAt({ zoom: 2, x: -100, y: 0 }, 0.4, { x: 0, y: 0 }, screen, phone)).toEqual(FIT);
        expect(panBy(FIT, 50, 50, screen, phone)).toEqual(FIT);
        expect(zoomText(2.4)).toBe("2.4");
        expect(zoomText(2)).toBe("2");
    });
});

describe("what the phone keyboard sends", () => {
    it("sends the characters typed, in any language, and Backspace for those taken away", () => {
        expect(keysForChange("____ ", "____ ab")).toEqual([0x61, 0x62]);
        expect(keysForChange("____ ab", "____ a")).toEqual([KEY_BACKSPACE]);
        // autocorrect replaces a word
        expect(keysForChange("____ teh", "____ the")).toEqual([KEY_BACKSPACE, KEY_BACKSPACE, 0x68, 0x65]);
        expect(keysForChange("", "م")).toEqual([0x01000000 + 0x645]);
        expect(keysForChange("", "😀")).toEqual([0x01000000 + 0x1f600]);
        expect(keysForChange("😀", "")).toEqual([KEY_BACKSPACE]);
        expect(keysymOf("\n")).toBe(KEY_ENTER);
        expect(keysymOf("\t")).toBe(KEY_TAB);
    });
});
