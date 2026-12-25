import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The module as a window of the game has it when it starts. */
async function start() {
    vi.resetModules();
    return import("../pageRuns");
}

function show(state: "visible" | "hidden"): void {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
}

/** Time passes for the game while the first window is frozen: the clock moves, its timers do not run. */
const later = () => vi.setSystemTime(Date.now() + 60_000);

describe("which web page files wait for a tap", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("holds a page that was running when the game stopped without closing", async () => {
        (await start()).runningPage("frozen.html|12");
        later();

        const next = await start();
        expect(next.isPageHeld("frozen.html|12")).toBe(true);
        // And still at the start after that, until the person runs it.
        expect((await start()).isPageHeld("frozen.html|12")).toBe(true);
        next.releasePage("frozen.html|12");
        expect(next.isPageHeld("frozen.html|12")).toBe(false);
    });

    it("leaves alone the pages of another window that is still alive", async () => {
        (await start()).runningPage("week.html|40");
        await vi.advanceTimersByTimeAsync(30_000);

        expect((await start()).isPageHeld("week.html|40")).toBe(false);
    });

    it("holds nothing for a window that was closed or put away", async () => {
        (await start()).runningPage("week.html|40");
        window.dispatchEvent(new Event("pagehide"));
        later();
        expect((await start()).isPageHeld("week.html|40")).toBe(false);

        (await start()).runningPage("tour.html|50");
        show("hidden");
        later();
        expect((await start()).isPageHeld("tour.html|50")).toBe(false);
    });

    it("forgets a page that is let go", async () => {
        const done = (await start()).runningPage("week.html|40");
        done();
        later();

        expect((await start()).isPageHeld("week.html|40")).toBe(false);
    });
});
