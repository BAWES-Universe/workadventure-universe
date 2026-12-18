import { describe, expect, it } from "vitest";
import { parseUsage } from "../Usage";

const balance = (extra: Record<string, unknown>) =>
    parseUsage({
        chat: { left: 1, words: "plenty" },
        apps: {
            totalMicros: 2_000_000,
            availableMicros: 1_750_000,
            inProgressMicros: 140_000,
            ...extra,
        },
    })?.apps;

describe("funds used and funds held", () => {
    it("reads the admission split without treating a pending release as spending", () => {
        expect(balance({ spentMicros: 10_000, heldMicros: 240_000 })).toMatchObject({
            spentMicros: 10_000,
            heldMicros: 240_000,
            inProgressMicros: 140_000,
        });
    });
    it("does not infer a split from unavailable, missing or contradictory evidence", () => {
        for (const partial of [{}, { heldMicros: 240_000 }, { heldMicros: 240_000, spentMicros: 250_000 }]) {
            expect(balance(partial)).not.toHaveProperty("spentMicros");
            expect(balance(partial)).not.toHaveProperty("heldMicros");
        }
    });
});
