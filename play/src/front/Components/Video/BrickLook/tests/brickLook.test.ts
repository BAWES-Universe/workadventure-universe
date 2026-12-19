import { describe, expect, it } from "vitest";
import { BRICK_LOOKS } from "../../../../Chat/Bricks/Brick";
import { isSmallBrickTile, nativeBrickLook } from "../brickLook";

describe("which tiles get a Brick's own face", () => {
    it("gives it to a bot wearing exactly one of the twelve Brick looks", () => {
        for (const look of BRICK_LOOKS) expect(nativeBrickLook("bot-1", [{ id: look }])).toBe(look);
    });

    it("keeps the picture for a person, even one with a Brick's look", () => {
        expect(nativeBrickLook("5e9a-uuid", [{ id: "brick-orange" }])).toBeUndefined();
        expect(nativeBrickLook(undefined, [{ id: "brick-orange" }])).toBeUndefined();
    });

    it("keeps the picture for a Brick wearing a Woka outfit, an unknown look or more than one layer", () => {
        expect(nativeBrickLook("bot-1", [{ id: "color_22" }])).toBeUndefined();
        expect(nativeBrickLook("bot-1", [{ id: "brick-purple" }])).toBeUndefined();
        expect(nativeBrickLook("bot-1", [{ id: "color_22" }, { id: "eyes_23" }])).toBeUndefined();
        expect(nativeBrickLook("bot-1", [{ id: "brick-orange" }, { id: "eyes_23" }])).toBeUndefined();
        expect(nativeBrickLook("bot-1", [])).toBeUndefined();
        expect(nativeBrickLook("bot-1", undefined)).toBeUndefined();
    });
});

describe("which tiles are small", () => {
    it("treats the 32 px picture of the narrow layout as small, and the next size as big", () => {
        expect(isSmallBrickTile(32, false)).toBe(true);
        expect(isSmallBrickTile(47, false)).toBe(true);
        expect(isSmallBrickTile(64, false)).toBe(false);
        expect(isSmallBrickTile(128, false)).toBe(false);
    });

    it("believes the layout when it says small, and does not guess before the picture is measured", () => {
        expect(isSmallBrickTile(128, true)).toBe(true);
        expect(isSmallBrickTile(0, false)).toBe(false);
    });
});
