import { afterEach, describe, expect, it, vi } from "vitest";

describe("graphemeLength in a browser without Intl.Segmenter", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it("counts an emoji sequence, a flag, a skin tone and Arabic marks as one character each, like the Segmenter does", async () => {
        const real = Intl as unknown as Record<string, unknown>;
        const without: Record<string, unknown> = {};
        for (const key of Object.getOwnPropertyNames(Intl)) if (key !== "Segmenter") without[key] = real[key];
        vi.stubGlobal("Intl", without);
        vi.resetModules();
        const { graphemeLength, readText } = await import("../../src/ReplyCards/text");
        expect(graphemeLength("👨‍👩‍👧‍👦")).toBe(1);
        expect(graphemeLength("👍🏽")).toBe(1);
        expect(graphemeLength("🇰🇼🇬🇧")).toBe(2);
        expect(graphemeLength("❤️")).toBe(1);
        expect(graphemeLength("مُحَمَّد")).toBe(4);
        expect(graphemeLength("lamp")).toBe(4);
        // A caption of 72 family emoji is 72 characters: within the limit, as it is where the Segmenter exists
        expect(() => readText("👨‍👩‍👧‍👦".repeat(72), 72)).not.toThrow();
        expect(() => readText("👨‍👩‍👧‍👦".repeat(73), 72)).toThrow("too_long");
    });
});
