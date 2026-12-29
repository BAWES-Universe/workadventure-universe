import { describe, expect, it } from "vitest";
import { AreaData, ExitPropertyData } from "../src/types";
import { DOOR_STYLES, DOOR_THRESHOLD_HEIGHT, doorArea, doorOf, doorSize } from "../src/Doors";

const exit = { id: "e", type: "exit", url: "/@/a/b/c", areaName: "" } as const;

describe("doors", () => {
    it("keeps an exit saved before doors existed as it was", () => {
        expect(ExitPropertyData.parse(exit)).toEqual(exit);
        const area = AreaData.parse({
            id: "a",
            name: "Exit",
            x: 0,
            y: 0,
            width: 32,
            height: 32,
            visible: true,
            properties: [exit],
        });
        expect(doorOf(area)).toBeUndefined();
    });

    it("saves and reads a door's look", () => {
        const door = { style: "butterfly", size: "l", color: "#22d3ee", turned: true, label: "Lantern Souk" } as const;
        expect(ExitPropertyData.parse({ ...exit, door })).toEqual({ ...exit, door });
    });

    it("sizes a built-in door in three steps and keeps the shape of an uploaded picture", () => {
        const wood = DOOR_STYLES.find((style) => style.id === "wood");
        expect(doorSize({ style: "wood" })).toEqual({ width: wood?.width, height: wood?.height });
        expect(doorSize({ style: "wood", size: "s" }).width).toBeLessThan(doorSize({ style: "wood" }).width);
        expect(doorSize({ style: "wood", size: "l" }).width).toBeGreaterThan(doorSize({ style: "wood" }).width);
        expect(doorSize({ style: "own" }, { width: 50, height: 100 })).toEqual({ width: 104, height: 208 });
    });

    it("puts the strip people walk into under the middle of the picture", () => {
        const box = doorArea({ style: "butterfly" }, 500, 400);
        // Whole pixels: a strip of odd width sits half a pixel off centre.
        expect(Math.abs(box.x + box.width / 2 - 500)).toBeLessThanOrEqual(0.5);
        expect(box.y + box.height).toBe(400);
        expect(box.height).toBe(DOOR_THRESHOLD_HEIGHT);
        expect(box.width).toBeGreaterThanOrEqual(32);
    });
});
