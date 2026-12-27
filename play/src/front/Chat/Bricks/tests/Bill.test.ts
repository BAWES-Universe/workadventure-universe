import { describe, expect, it } from "vitest";
import { billDay, readBill } from "../Bill";
import { parseUsage } from "../Usage";

const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.test";
const until = "2026-12-31T12:00:00.000Z";

describe("bills", () => {
    it("reads a bill only from a Brick's own message, with a dollar price", () => {
        const content = { "universe.bill": { until, price: "$1,200.50" } };
        expect(readBill(BOT, content)).toEqual({ until, price: "$1,200.50" });
        expect(readBill("@alice:matrix.test", content)).toBeUndefined();
        expect(readBill(BOT, { "universe.bill": { until, price: "pay now" } })).toBeUndefined();
        expect(billDay(until, "en-US")).toBe("31 December");
    });

    it("keeps the Usage page's bills, each with the one id it has", () => {
        const usage = parseUsage({
            chat: { left: 1, words: "plenty" },
            bills: [
                { grantKey: "g1", until, price: "$20" },
                { lotId: "l1", until, price: null },
                { until, price: "$3" },
                { grantKey: "g2", until: "soon", price: "$3" },
            ],
        });
        expect(usage?.bills).toEqual([
            { grantKey: "g1", until, price: "$20" },
            { lotId: "l1", until, price: null },
        ]);
        expect(parseUsage({ chat: { left: 1, words: "plenty" } })?.bills).toEqual([]);
    });
});
