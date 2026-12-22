import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const brick = { suggests: ({ name }: { name: string }) => `${name} suggests` };
    return { default: readable({ chat: { brick } }), locale: readable("en-US") };
});
vi.mock("../../../../external-modules/admin-api/index", () => ({
    canOpenOrbit: () => false,
    openOrbitPage: vi.fn(),
}));

import { goalPauseTypedNote, type GoalPause } from "../../../Bots/GoalPause";
import GoalPauseCard from "../GoalPauseCard.svelte";

describe("the paused check's card asking how often", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeEach(() => {
        target = document.body.appendChild(document.createElement("div"));
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    function show(intervals: GoalPause["intervals"]) {
        const pause: GoalPause = {
            sender: "@bot_b:matrix.test",
            botId: "b",
            stage: "less",
            canRaise: false,
            resumesAt: new Date(Date.now() + 3_600_000).toISOString(),
            intervals,
        };
        shown = new GoalPauseCard({ target, props: { pause, name: "Nora", onSay: vi.fn() } });
    }

    it("says to tap one when there is one to tap", () => {
        show([1440]);
        expect(target.querySelectorAll("button")).toHaveLength(1);
        expect(target.textContent).toContain(goalPauseTypedNote(false));
    });

    it("does not say to tap one when there is none", () => {
        show([]);
        expect(target.textContent).toContain("How often should I check?");
        expect(target.querySelectorAll("button")).toHaveLength(0);
        expect(target.textContent).not.toContain(goalPauseTypedNote(false));
    });
});
