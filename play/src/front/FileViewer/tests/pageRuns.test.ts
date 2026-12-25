import { beforeEach, describe, expect, it, vi } from "vitest";

/** The module as it is at a start of the game. */
async function start() {
    vi.resetModules();
    return import("../pageRuns");
}

describe("which web page files wait for a tap", () => {
    beforeEach(() => localStorage.clear());

    it("holds a page that was running when the game ended without closing", async () => {
        (await start()).runningPage("frozen.html|12");

        const next = await start();
        expect(next.isPageHeld("frozen.html|12")).toBe(true);
        // And still at the start after that, until the person runs it.
        expect((await start()).isPageHeld("frozen.html|12")).toBe(true);
        next.releasePage("frozen.html|12");
        expect(next.isPageHeld("frozen.html|12")).toBe(false);
    });

    it("forgets the running pages when the game is closed normally", async () => {
        (await start()).runningPage("week.html|40");
        window.dispatchEvent(new Event("pagehide"));

        expect((await start()).isPageHeld("week.html|40")).toBe(false);
    });

    it("forgets a page that is let go", async () => {
        const done = (await start()).runningPage("week.html|40");
        done();

        expect((await start()).isPageHeld("week.html|40")).toBe(false);
    });
});
