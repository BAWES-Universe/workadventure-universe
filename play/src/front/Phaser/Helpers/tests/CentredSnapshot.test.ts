import { describe, expect, it } from "vitest";
import { centringShift } from "../CentredSnapshot";

/** A picture with the given columns drawn on, one row high. */
function drawn(width: number, columns: number[], alpha = 255): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(width * 4);
    for (const x of columns) pixels[x * 4 + 3] = alpha;
    return pixels;
}

describe("centring a woka's picture", () => {
    it("moves a drawing that sits left of centre to the right, and the other way round", () => {
        expect(centringShift(drawn(32, [2, 21]), 32, 1)).toBe(4);
        expect(centringShift(drawn(32, [10, 29]), 32, 1)).toBe(-4);
    });

    it("leaves a centred or empty picture where it is", () => {
        expect(centringShift(drawn(32, [8, 23]), 32, 1)).toBe(0);
        expect(centringShift(drawn(32, []), 32, 1)).toBe(0);
    });

    it("does not count pixels too faint to see", () => {
        expect(centringShift(drawn(32, [0], 4), 32, 1)).toBe(0);
    });
});
