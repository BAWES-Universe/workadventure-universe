import { afterEach, describe, expect, it, vi } from "vitest";
import { swipeSideways } from "../../../src/front/Home/swipeSideways";

function touch(page: HTMLElement, type: string, x: number, y: number): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const at = [{ clientX: x, clientY: y }];
    Object.assign(event, { touches: type === "touchend" ? [] : at, changedTouches: at });
    page.dispatchEvent(event);
    return event;
}

function swipe(across: number, along: number, direction: "ltr" | "rtl" = "ltr") {
    const page = document.createElement("div");
    page.style.direction = direction;
    document.body.append(page);
    const onSwipe = vi.fn();
    swipeSideways(page, onSwipe);
    touch(page, "touchstart", 200, 200);
    const moved = touch(page, "touchmove", 200 + across, 200 + along);
    touch(page, "touchend", 200 + across, 200 + along);
    return { asked: onSwipe.mock.calls.flat(), browserKeptOut: moved.defaultPrevented };
}

describe("swipeSideways", () => {
    afterEach(() => document.body.replaceChildren());

    it("goes on to the next, and back", () => {
        expect(swipe(-120, 10)).toEqual({ asked: [1], browserKeptOut: true });
        expect(swipe(120, 10).asked).toEqual([-1]);
    });

    it("goes the other way in Arabic", () => {
        expect(swipe(120, 0, "rtl").asked).toEqual([1]);
    });

    it("leaves scrolling, and a tap that slipped, alone", () => {
        expect(swipe(-80, 120)).toEqual({ asked: [], browserKeptOut: false });
        expect(swipe(-40, 0).asked).toEqual([]);
    });
});
