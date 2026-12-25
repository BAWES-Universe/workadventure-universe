import { describe, expect, it } from "vitest";
import { framingOf, isPainted, middleForDoor, placeInFrame } from "../../../src/front/Home/Pictures/PictureFraming";

/** A picture of one floor colour, with `furniture` where given. */
function picture(width: number, height: number, colourAt: (x: number, y: number) => number): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const colour = colourAt(x, y);
            pixels.set([colour >> 16, (colour >> 8) & 255, colour & 255, 255], (y * width + x) * 4);
        }
    }
    return pixels;
}

describe("framingOf", () => {
    it("shows the part with the most in it, not the bare floor", () => {
        const pixels = picture(1280, 640, (x, y) =>
            x > 800 && x < 900 && y > 256 && y < 352 && (x + y) % 8 < 4 ? 0xffffff : 0x202040
        );
        const { spot, painted } = framingOf(pixels, 1280, 640);
        expect(Math.abs(spot.x - 850)).toBeLessThanOrEqual(64);
        expect(Math.abs(spot.y - 304)).toBeLessThanOrEqual(64);
        expect(painted).toBe(false);
    });

    it("tells a painting from small coloured squares", () => {
        expect(isPainted(picture(320, 320, (x, y) => (x * 7919 + y * 104729) & 0xffffff))).toBe(true);
        expect(isPainted(picture(320, 320, (x, y) => ((x >> 3) + (y >> 3)) % 4))).toBe(false);
    });
});

describe("a picture kept smaller than the room", () => {
    it("is a painting, and knows its door and its scale", () => {
        const framing = framingOf(
            picture(320, 320, () => 0x202040),
            320,
            320,
            { x: 40, y: 300 },
            0.5
        );
        expect(framing).toMatchObject({ painted: true, scale: 0.5, door: { x: 40, y: 300 } });
    });
    it("has its door in the middle when nobody says where it is", () => {
        expect(
            framingOf(
                picture(320, 160, () => 0x202040),
                320,
                160
            )
        ).toMatchObject({
            door: { x: 160, y: 80 },
            scale: 1,
        });
    });
});

describe("middleForDoor", () => {
    it("puts the door under the feet of whoever stands in the picture", () => {
        const frame = { width: 400, height: 200 };
        const door = { x: 500, y: 600 };
        const middle = middleForDoor(door, frame, 2, { across: 0.25, feet: 30 });
        const { left, top } = placeInFrame({ width: 1000, height: 1000 }, middle, frame, 2);
        expect(door.x * 2 + left).toBe(100);
        expect(door.y * 2 + top).toBe(170);
    });
});

describe("placeInFrame", () => {
    const frame = { width: 200, height: 100 };

    it("puts the point in the middle", () => {
        expect(placeInFrame({ width: 1000, height: 1000 }, { x: 500, y: 500 }, frame, 1)).toEqual({
            left: -400,
            top: -450,
            width: 1000,
            height: 1000,
        });
    });

    it("leaves no part of the frame empty at the picture's edge, or with a small picture", () => {
        expect(placeInFrame({ width: 1000, height: 1000 }, { x: 0, y: 1000 }, frame, 1)).toMatchObject({
            left: 0,
            top: -900,
        });
        expect(placeInFrame({ width: 100, height: 100 }, { x: 50, y: 50 }, frame, 1)).toMatchObject({
            width: 200,
            height: 200,
            left: 0,
        });
    });
});
