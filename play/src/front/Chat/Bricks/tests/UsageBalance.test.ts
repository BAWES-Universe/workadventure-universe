import { describe, expect, it } from "vitest";
import { i18nObject } from "../../../../i18n/i18n-util";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { parseUsage } from "../Usage";
import { creditRow } from "../UsageRows";
import { usageRows } from "../../../../i18n/ar-SA/brickUsage";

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

it("keeps unavailable credit out of spending in both languages", () => {
    const funds = balance({ spentMicros: 10_000, heldMicros: 240_000 })!;
    loadLocale("en-US");
    const english = i18nObject("en-US").chat.brick.usage;
    const en = creditRow(funds, english, "en-US");
    const ar = creditRow(funds, usageRows, "ar-SA");
    expect(en.hint).toContain("$0.01 spent · $0.24 held");
    expect(ar.hint).toMatch(/المصروف.*المحجوز/);
    expect(creditRow(balance({})!, english, "en-US").hint).not.toContain("spent");
});
