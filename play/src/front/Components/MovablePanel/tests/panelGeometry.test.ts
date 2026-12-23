import { describe, expect, it } from "vitest";
import {
    cornerColumnRect,
    overlaps,
    shownRect,
    dockedRect,
    floatingHeight,
    keepOnScreen,
    moveRect,
    PanelPlaceSchema,
    placeStyle,
    resizeRect,
} from "../panelGeometry";

const area = { width: 1440, height: 900 };
const limits = { minWidth: 320, minHeight: 320 };
const rect = { x: 500, y: 200, width: 400, height: 500 };

describe("moving a panel", () => {
    it("follows the pointer and floats where it is let go", () => {
        expect(moveRect(rect, 30, -20, area)).toEqual({ rect: { ...rect, x: 530, y: 180 }, dock: null });
    });

    it("never goes off the screen or over the bar", () => {
        expect(moveRect(rect, 0, -5000, area).rect.y).toBe(96);
        expect(moveRect(rect, 0, 5000, area).rect.y).toBe(900 - 16 - 500);
        expect(moveRect(rect, -5000, 0, area).rect.x).toBe(16);
        expect(moveRect(rect, 5000, 0, area).rect.x).toBe(1440 - 16 - 400);
    });

    it("locks to a side only once pushed past the gap beside it", () => {
        expect(moveRect(rect, 16 - 500, 0, area).dock).toBeNull();
        expect(moveRect(rect, 16 - 500 - 9, 0, area).dock).toBe("left");
        expect(moveRect(rect, 1440 - 16 - 400 - 500, 0, area).dock).toBeNull();
        expect(moveRect(rect, 1440 - 16 - 400 - 500 + 9, 0, area).dock).toBe("right");
    });

    it("takes the full height under the bar when locked to a side", () => {
        expect(dockedRect("right", 400, area)).toEqual({ x: 1024, y: 96, width: 400, height: 788 });
        expect(dockedRect("left", 4000, area)).toEqual({ x: 16, y: 96, width: 1408, height: 788 });
    });

    it("floats at the height it had, or a part of the screen the first time", () => {
        expect(floatingHeight(500, area)).toBe(500);
        expect(floatingHeight(2000, area)).toBe(788);
        expect(floatingHeight(null, area)).toBe(591);
        expect(floatingHeight(null, { width: 1920, height: 1400 })).toBe(640);
    });
});

describe("resizing a panel", () => {
    it("moves the dragged edges and leaves the opposite ones", () => {
        expect(resizeRect(rect, "se", 40, 50, area, limits)).toEqual({ x: 500, y: 200, width: 440, height: 550 });
        expect(resizeRect(rect, "nw", -40, -50, area, limits)).toEqual({ x: 460, y: 150, width: 440, height: 550 });
    });

    it("stops at its smallest size and at the screen's gaps", () => {
        expect(resizeRect(rect, "w", 1000, 0, area, limits)).toEqual({ ...rect, x: 580, width: 320 });
        expect(resizeRect(rect, "e", 5000, 0, area, limits).width).toBe(1440 - 16 - 500);
        expect(resizeRect(rect, "n", 0, -5000, area, limits)).toEqual({ ...rect, y: 96, height: 604 });
        expect(resizeRect(rect, "s", 0, 5000, area, limits).height).toBe(900 - 16 - 200);
    });
});

describe("a window made smaller", () => {
    it("keeps the panel whole and on screen", () => {
        expect(keepOnScreen({ x: 900, y: 600, width: 800, height: 900 }, { width: 1024, height: 700 })).toEqual({
            x: 208,
            y: 96,
            width: 800,
            height: 588,
        });
    });

    it("limits a saved place in CSS, so a bigger window gives it back", () => {
        const place = { docked: null, x: 700, y: 300, width: 420, height: 500 };
        expect(placeStyle(place, 420)).toBe(
            "width: min(420px, 100% - 32px); max-width: min(420px, 100% - 32px); " +
                "left: max(16px, min(700px, 100% - 16px - min(420px, 100% - 32px))); right: auto; " +
                "top: max(96px, min(300px, 100% - 16px - min(500px, 100% - 112px))); height: min(500px, 100% - 112px);"
        );
        expect(placeStyle({ ...place, docked: "left" }, 420)).toContain("left: 16px; right: auto;");
        expect(placeStyle({ ...place, docked: "right" }, null)).toBe("right: 16px; left: auto;");
    });

    it("ignores a saved place it cannot read", () => {
        expect(PanelPlaceSchema.safeParse({ docked: "top", x: 0, y: 0, width: null, height: null }).success).toBe(
            false
        );
    });
});

describe("what lies under a moved panel", () => {
    it("knows the box a panel shows in, wherever it was left", () => {
        expect(shownRect(null, "left", 335, area)).toEqual(dockedRect("left", 335, area));
        const place = { docked: null, x: 700, y: 300, width: 420, height: 500 };
        expect(shownRect(place, "left", 420, area)).toEqual({ x: 700, y: 300, width: 420, height: 500 });
        expect(shownRect({ ...place, docked: "right" }, "left", 420, area)).toEqual(dockedRect("right", 420, area));
    });

    it("tells panels that cross from panels that are apart, and a panel over the corner buttons", () => {
        const left = dockedRect("left", 335, area);
        const right = dockedRect("right", 475, area);
        expect(overlaps(left, right)).toBe(false);
        expect(overlaps(left, { ...right, x: 300 })).toBe(true);
        expect(overlaps(right, cornerColumnRect(area))).toBe(true);
        expect(overlaps(left, cornerColumnRect(area))).toBe(false);
    });
});
