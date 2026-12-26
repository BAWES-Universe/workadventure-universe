import { describe, expect, it } from "vitest";
import { csvOf, dayStart, weekStart } from "../SalesWords";

describe("the sales screen's days and export", () => {
    it("never lets a buyer's words run as a formula, and keeps commas and quotes inside their field", () => {
        expect(csvOf([["=1+1", "@x", "-2", "a,b", 'say "hi"', "plain"]])).toBe(
            '\uFEFF\'=1+1,\'@x,\'-2,"a,b","say ""hi""",plain\r\n'
        );
    });

    it("starts the week on the place's own first day", () => {
        // A Friday
        const now = new Date(2026, 11, 25, 15, 30);
        expect(dayStart(now)).toEqual(new Date(2026, 11, 25));
        expect(weekStart(now, "en-GB")).toEqual(new Date(2026, 11, 21));
        expect(weekStart(now, "en-US")).toEqual(new Date(2026, 11, 20));
        expect(weekStart(new Date(2026, 11, 20, 9), "en-US")).toEqual(new Date(2026, 11, 20));
    });
});
