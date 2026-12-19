import { describe, expect, it } from "vitest";
import { BRICK_LOOKS } from "../../../../Chat/Bricks/Brick";
import { nativeBrickLook } from "../brickLook";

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
