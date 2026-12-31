import { describe, expect, it } from "vitest";
import { fewAtATime } from "../fewAtATime";

describe("a message's files going to the uploader", () => {
    it("go three at a time, and answer in the files' order", async () => {
        let under = 0;
        let most = 0;
        const results = await fewAtATime([30, 5, 20, 1, 10], async (wait) => {
            most = Math.max(most, ++under);
            await new Promise<void>((resolve) => {
                setTimeout(resolve, wait);
            });
            under--;
            if (wait === 20) throw new Error("refused");
            return wait;
        });

        expect(most).toBe(3);
        expect(results.map((r) => (r.status === "fulfilled" ? r.value : "no"))).toEqual([30, 5, "no", 1, 10]);
    });
});
