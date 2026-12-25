import { describe, expect, it } from "vitest";
import { whereMostStand } from "../../../src/front/Home/LookAtPeople";

describe("whereMostStand", () => {
    it("is nowhere without people", () => {
        expect(whereMostStand([])).toBeUndefined();
    });

    it("is on someone who is alone", () => {
        expect(whereMostStand([{ x: 40, y: 900 }])).toEqual({ x: 40, y: 900 });
    });

    it("is in the middle of the larger group, not between two groups", () => {
        const alone = { x: 4000, y: 4000 };
        expect(whereMostStand([alone, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 250 }])).toEqual({
            x: 150,
            y: 150,
        });
    });
});
