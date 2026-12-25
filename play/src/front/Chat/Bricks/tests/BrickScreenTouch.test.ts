import { describe, expect, it, vi } from "vitest";
import {
    DOUBLE_TAP_ZOOM,
    FIT,
    HOLD_MS,
    MAX_ZOOM,
    clampView,
    createGestures,
    doubleTapView,
    panView,
    pictureSize,
    shownPart,
    zoomAround,
    zoomLabel,
    type Geometry,
    type GestureHost,
    type Point,
} from "../Computer/BrickScreenTouch";

// A box that hugs the picture (the phone, watching), and a tall one (zoomed in, with the free height used)
const hugging: Geometry = { boxWidth: 300, boxHeight: 187.5, aspect: 1.6 };
const tall: Geometry = { boxWidth: 300, boxHeight: 500, aspect: 1.6 };

describe("the zoomed view of a Brick's screen", () => {
    it("starts on the whole screen and never zooms out past it or in past the most", () => {
        expect(clampView({ zoom: 0.4, cx: 0, cy: 9 }, hugging)).toEqual(FIT);
        expect(clampView({ zoom: 99, cx: 0.5, cy: 0.5 }, hugging).zoom).toBe(MAX_ZOOM);
    });

    it("keeps the spot under the fingers where it is while zooming", () => {
        const next = zoomAround(FIT, 2, 0.75, 0.25, hugging);
        // The point of the picture that was at (0.75, 0.25) of the box is still there
        const size = pictureSize(next.zoom, hugging);
        expect(next.cx + (0.75 - 0.5) * (hugging.boxWidth / size.width)).toBeCloseTo(0.75);
        expect(next.cy + (0.25 - 0.5) * (hugging.boxHeight / size.height)).toBeCloseTo(0.25);
    });

    it("never shows past the edge of the picture", () => {
        const zoomed = zoomAround(FIT, 2, 1, 1, hugging);
        expect(zoomed.cx).toBeCloseTo(0.75);
        expect(zoomed.cy).toBeCloseTo(0.75);
        const dragged = panView(zoomed, -10_000, -10_000, hugging);
        expect(dragged.cx).toBeCloseTo(0.75);
        expect(dragged.cy).toBeCloseTo(0.75);
    });

    it("moves like a finger drags the picture: finger right, view left", () => {
        const view = zoomAround(FIT, 2, 0.5, 0.5, hugging);
        const moved = panView(view, 60, 0, hugging);
        expect(moved.cx).toBeLessThan(view.cx);
        expect(moved.cy).toBe(view.cy);
    });

    it("in a taller box than the picture, shows all of the picture up and down until it is zoomed past the box", () => {
        // At 1 the picture is 300 x 187.5 in a box 500 tall: all of it, centred
        expect(shownPart(FIT, tall)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
        expect(clampView({ zoom: 1, cx: 0.9, cy: 0.1 }, tall)).toEqual(FIT);
        // At 2 the picture is 600 x 375: sideways it is cut, up and down it still fits the 500
        const view = zoomAround(FIT, 2, 0.5, 0.5, tall);
        expect(shownPart(view, tall).w).toBeCloseTo(0.5);
        expect(shownPart(view, tall).h).toBe(1);
        expect(view.cy).toBe(0.5);
    });

    it("zooms in on a double tap and goes back to the whole screen on the next", () => {
        const zoomed = doubleTapView(FIT, 0.5, 0.5, hugging);
        expect(zoomed.zoom).toBe(DOUBLE_TAP_ZOOM);
        expect(doubleTapView(zoomed, 0.5, 0.5, hugging)).toEqual(FIT);
    });

    it("says what part is shown and how far it is zoomed", () => {
        expect(shownPart(FIT, hugging)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
        expect(shownPart({ zoom: 2, cx: 0.75, cy: 0.25 }, hugging)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
        expect(zoomLabel(2.4)).toBe("2.4×");
        expect(zoomLabel(2)).toBe("2×");
    });
});

function setup(control: { on: boolean }) {
    let now = 1000;
    const timers: Array<{ fn: () => void; at: number; live: boolean }> = [];
    const calls: string[] = [];
    const spies = {
        pinch: vi.fn((ratio: number) => calls.push(`pinch ${ratio.toFixed(2)}`)),
        pan: vi.fn((dx: number, dy: number) => calls.push(`pan ${dx},${dy}`)),
        watchTap: vi.fn(() => calls.push("watchTap")),
        watchDoubleTap: vi.fn(() => calls.push("watchDoubleTap")),
        click: vi.fn((at: Point) => calls.push(`click ${at.x},${at.y}`)),
        rightClick: vi.fn(() => calls.push("rightClick")),
        holdBegin: vi.fn(() => calls.push("holdBegin")),
        holdEnd: vi.fn(() => calls.push("holdEnd")),
        dragStart: vi.fn(() => calls.push("dragStart")),
        dragMove: vi.fn((at: Point) => calls.push(`dragMove ${at.x},${at.y}`)),
        dragEnd: vi.fn(() => calls.push("dragEnd")),
        scroll: vi.fn((_at: Point, dx: number, dy: number) => calls.push(`scroll ${dx},${dy}`)),
    };
    const host: GestureHost = {
        control: () => control.on,
        now: () => now,
        setTimer: (fn, ms) => {
            const timer = { fn, at: now + ms, live: true };
            timers.push(timer);
            return timer;
        },
        clearTimer: (handle) => {
            (handle as { live: boolean }).live = false;
        },
        ...spies,
    };
    const gestures = createGestures(host);
    return {
        host: spies,
        gestures,
        calls,
        advance(ms: number) {
            now += ms;
            for (const timer of timers) {
                if (timer.live && timer.at <= now) {
                    timer.live = false;
                    timer.fn();
                }
            }
        },
    };
}

const p = (x: number, y: number): Point => ({ x, y });

/** The calls that reach the computer: clicks, drags, the wheel. */
const REACHES_COMPUTER = [
    "click",
    "rightClick",
    "holdBegin",
    "holdEnd",
    "dragStart",
    "dragMove",
    "dragEnd",
    "scroll",
] as const;

describe("fingers on the screen while the person only watches", () => {
    it("never calls anything that reaches the computer, whatever the fingers do", () => {
        const t = setup({ on: false });
        // A tap, a double tap, a press and hold, a drag, a drag after a hold, and a pinch
        t.gestures.update("start", [p(10, 10)]);
        t.gestures.update("end", []);
        t.advance(100);
        t.gestures.update("start", [p(12, 11)]);
        t.gestures.update("end", []);
        t.gestures.update("start", [p(50, 50)]);
        t.advance(HOLD_MS + 200);
        t.gestures.update("move", [p(90, 90)]);
        t.gestures.update("move", [p(150, 150)]);
        t.gestures.update("end", []);
        t.gestures.update("start", [p(50, 50), p(100, 100)]);
        t.gestures.update("move", [p(40, 40), p(120, 120)]);
        t.gestures.update("end", []);
        for (const name of REACHES_COMPUTER) expect(t.host[name]).not.toHaveBeenCalled();
    });

    it("says a tap went nowhere, zooms on a double tap, moves the view with one finger and pinches with two", () => {
        const t = setup({ on: false });
        t.gestures.update("start", [p(10, 10)]);
        t.gestures.update("end", []);
        expect(t.calls).toEqual(["watchTap"]);
        t.advance(100);
        t.gestures.update("start", [p(12, 11)]);
        t.gestures.update("end", []);
        expect(t.calls).toEqual(["watchTap", "watchDoubleTap"]);
        t.calls.length = 0;
        t.advance(2000);
        t.gestures.update("start", [p(100, 100)]);
        t.gestures.update("move", [p(130, 100)]);
        expect(t.calls).toEqual(["pan 30,0"]);
        t.gestures.update("move", [p(140, 110)]);
        expect(t.calls.at(-1)).toBe("pan 10,10");
        t.gestures.update("end", []);
        t.calls.length = 0;
        t.gestures.update("start", [p(100, 100), p(200, 100)]);
        t.gestures.update("move", [p(50, 100), p(250, 100)]);
        expect(t.calls).toEqual(["pinch 2.00"]);
    });

    it("makes no tap of a finger that wandered, and none of a second finger coming down", () => {
        const t = setup({ on: false });
        t.gestures.update("start", [p(10, 10)]);
        t.gestures.update("move", [p(10, 50)]);
        t.gestures.update("end", []);
        expect(t.host.watchTap).not.toHaveBeenCalled();
        t.gestures.update("start", [p(10, 10)]);
        t.gestures.update("start", [p(10, 10), p(80, 10)]);
        t.gestures.update("end", [p(10, 10)]);
        t.gestures.update("end", []);
        expect(t.host.watchTap).not.toHaveBeenCalled();
    });
});

describe("fingers on the screen once the person has taken over", () => {
    it("clicks where a tap lands and a quick second tap lands on the same spot", () => {
        const t = setup({ on: true });
        t.gestures.update("start", [p(100, 100)]);
        t.gestures.update("end", []);
        t.advance(120);
        t.gestures.update("start", [p(110, 104)]);
        t.gestures.update("end", []);
        expect(t.calls.filter((call) => call.startsWith("click"))).toEqual(["click 100,100", "click 100,100"]);
        expect(t.host.watchTap).not.toHaveBeenCalled();
    });

    it("right-clicks after a press and hold, but not a tap that was let go early", () => {
        const t = setup({ on: true });
        t.gestures.update("start", [p(100, 100)]);
        expect(t.host.holdBegin).toHaveBeenCalled();
        t.advance(HOLD_MS - 50);
        expect(t.host.rightClick).not.toHaveBeenCalled();
        t.advance(100);
        expect(t.host.rightClick).toHaveBeenCalledTimes(1);
        t.gestures.update("end", []);
        // The hold already was the click: letting go adds nothing
        expect(t.host.click).not.toHaveBeenCalled();
    });

    it("selects or drags when the finger goes on moving after the hold, and lets the button go at the end", () => {
        const t = setup({ on: true });
        t.gestures.update("start", [p(100, 100)]);
        t.advance(HOLD_MS + 10);
        t.gestures.update("move", [p(160, 100)]);
        t.gestures.update("move", [p(200, 100)]);
        t.gestures.update("end", []);
        expect(t.calls.filter((call) => !call.startsWith("holdBegin"))).toEqual([
            "rightClick",
            "dragStart",
            "dragMove 160,100",
            "dragMove 200,100",
            "dragEnd",
        ]);
    });

    it("scrolls the page with one finger and does not click or hold", () => {
        const t = setup({ on: true });
        t.gestures.update("start", [p(100, 100)]);
        t.gestures.update("move", [p(100, 140)]);
        t.gestures.update("move", [p(100, 150)]);
        t.advance(HOLD_MS + 10);
        t.gestures.update("end", []);
        expect(t.calls.filter((call) => call !== "holdBegin" && call !== "holdEnd")).toEqual([
            "scroll 0,40",
            "scroll 0,10",
        ]);
        expect(t.host.rightClick).not.toHaveBeenCalled();
    });

    it("zooms and moves the view with two fingers, and a second finger stops a hold that was starting", () => {
        const t = setup({ on: true });
        t.gestures.update("start", [p(100, 100)]);
        t.gestures.update("start", [p(100, 100), p(200, 100)]);
        t.advance(HOLD_MS + 10);
        expect(t.host.rightClick).not.toHaveBeenCalled();
        t.gestures.update("move", [p(50, 100), p(250, 100)]);
        expect(t.host.pinch).toHaveBeenCalled();
        expect(t.host.scroll).not.toHaveBeenCalled();
    });

    it("lets the button go when a drag is cut short (a second finger, a cancelled touch, or the hand back)", () => {
        const a = setup({ on: true });
        a.gestures.update("start", [p(100, 100)]);
        a.advance(HOLD_MS + 10);
        a.gestures.update("move", [p(200, 100)]);
        a.gestures.update("start", [p(200, 100), p(250, 100)]);
        expect(a.host.dragEnd).toHaveBeenCalledTimes(1);

        const b = setup({ on: true });
        b.gestures.update("start", [p(100, 100)]);
        b.advance(HOLD_MS + 10);
        b.gestures.update("move", [p(200, 100)]);
        b.gestures.update("cancel", []);
        expect(b.host.dragEnd).toHaveBeenCalledTimes(1);

        const c = setup({ on: true });
        c.gestures.update("start", [p(100, 100)]);
        c.advance(HOLD_MS + 10);
        c.gestures.update("move", [p(200, 100)]);
        c.gestures.reset();
        expect(c.host.dragEnd).toHaveBeenCalledTimes(1);
        // And a reset with nothing half done sends nothing
        c.gestures.reset();
        expect(c.host.dragEnd).toHaveBeenCalledTimes(1);
    });

    it("does not click when the keyboard was handed back between the finger going down and lifting", () => {
        const control = { on: true };
        const t = setup(control);
        t.gestures.update("start", [p(100, 100)]);
        control.on = false;
        t.gestures.update("end", []);
        // The finger began under other rules, so it is neither a click nor a tap that went nowhere
        expect(t.host.click).not.toHaveBeenCalled();
        expect(t.host.watchTap).not.toHaveBeenCalled();
        // The next touch works as usual
        t.gestures.update("start", [p(5, 5)]);
        t.gestures.update("end", []);
        expect(t.host.watchTap).toHaveBeenCalledTimes(1);
    });

    describe("a finger placed while only watching, when control arrives under it", () => {
        it("does not click when it lifts, and the next tap is the person's own", () => {
            const control = { on: false };
            const t = setup(control);
            t.gestures.update("start", [p(100, 100)]);
            control.on = true;
            t.gestures.update("end", []);
            expect(t.host.click).not.toHaveBeenCalled();
            expect(t.host.holdBegin).not.toHaveBeenCalled();
            t.gestures.update("start", [p(30, 40)]);
            t.gestures.update("end", []);
            expect(t.host.click).toHaveBeenCalledTimes(1);
            expect(t.host.click).toHaveBeenCalledWith(p(30, 40));
        });

        it("does not scroll or right-click when it moves or stays down", () => {
            const control = { on: false };
            const t = setup(control);
            t.gestures.update("start", [p(100, 100)]);
            control.on = true;
            t.gestures.update("move", [p(100, 180)]);
            t.advance(HOLD_MS + 50);
            t.gestures.update("move", [p(100, 260)]);
            t.gestures.update("end", []);
            for (const name of REACHES_COMPUTER) expect(t.host[name]).not.toHaveBeenCalled();
        });

        it("is not made a double click by a tap that came before control", () => {
            const control = { on: false };
            const t = setup(control);
            t.gestures.update("start", [p(100, 100)]);
            t.gestures.update("end", []);
            control.on = true;
            t.advance(100);
            t.gestures.update("start", [p(102, 100)]);
            t.gestures.update("end", []);
            expect(t.host.click).toHaveBeenCalledTimes(1);
            expect(t.host.click).toHaveBeenCalledWith(p(102, 100));
        });

        it("also holds for a second finger and a cancelled touch", () => {
            const control = { on: false };
            const t = setup(control);
            t.gestures.update("start", [p(100, 100)]);
            control.on = true;
            t.gestures.update("start", [p(100, 100), p(200, 200)]);
            t.gestures.update("move", [p(100, 100), p(260, 260)]);
            t.gestures.update("end", [p(100, 100)]);
            t.gestures.update("cancel", []);
            for (const name of REACHES_COMPUTER) expect(t.host[name]).not.toHaveBeenCalled();
            expect(t.host.pinch).not.toHaveBeenCalled();
        });
    });

    it("lets go of a touch that began in control when the keyboard goes back, even if the hand-back is not told to reset", () => {
        const control = { on: true };
        const t = setup(control);
        t.gestures.update("start", [p(10, 10)]);
        t.gestures.update("move", [p(10, 80)]);
        control.on = false;
        t.gestures.update("move", [p(10, 140)]);
        t.gestures.update("end", []);
        expect(t.host.scroll).toHaveBeenCalledTimes(1);
        expect(t.host.pan).not.toHaveBeenCalled();
    });
});
