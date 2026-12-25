import { describe, expect, it } from "vitest";
import { roomBelowMap } from "../../../src/front/Home/MapUnderControls";

describe("roomBelowMap", () => {
    const view = { mapHeight: 1000, viewHeight: 800, covered: 150 };

    it("lets the map run to the edge of the screen while the avatar is far enough above it", () => {
        expect(roomBelowMap({ ...view, avatarY: 500 })).toBe(0);
        expect(roomBelowMap({ ...view, avatarY: 810 })).toBe(0);
    });

    it("comes up only as far as the avatar needs on the last rows", () => {
        expect(roomBelowMap({ ...view, avatarY: 900 })).toBe(90);
        expect(roomBelowMap({ ...view, avatarY: 995 })).toBe(150);
    });

    it("keeps a view that is larger than the map whole, and a small map in the middle", () => {
        expect(roomBelowMap({ mapHeight: 700, viewHeight: 800, covered: 150, avatarY: 100 })).toBe(100);
        expect(roomBelowMap({ mapHeight: 300, viewHeight: 800, covered: 150, avatarY: 100 })).toBe(150);
    });

    it("lets all of the map come up while there is no avatar yet", () => {
        expect(roomBelowMap({ ...view, avatarY: undefined })).toBe(150);
    });
});
