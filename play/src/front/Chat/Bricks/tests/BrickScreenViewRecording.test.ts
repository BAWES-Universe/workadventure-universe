import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The computer screen stays out of session recordings: its box carries the class the recorder is told to leave out, so nothing under it
 * (the picture, however it is drawn) is recorded.
 */
const game = vi.hoisted(() => ({
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

import BrickScreenView from "../Computer/BrickScreenView.svelte";
import { KEEP_OUT_OF_RECORDINGS } from "../../../Administration/AnalyticsPrivacy";

describe("the computer screen and session recordings", () => {
    let piece: { $destroy: () => void } | undefined;
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
    });

    it("keeps the box that holds the picture under the keep-out class", async () => {
        game.screenTicketForBrick.mockResolvedValue(null);
        const target = document.createElement("div");
        document.body.appendChild(target);
        piece = new BrickScreenView({
            target,
            props: { brickId: "b1", title: "Taxi Brick", inControl: false, active: true },
        });
        await tick();
        const box = target.querySelector<HTMLElement>('[data-testid="brickScreenView"]');
        expect(box?.classList.contains(KEEP_OUT_OF_RECORDINGS)).toBe(true);
        // The picture's own element is inside that box, so it goes with it
        expect(box?.querySelector(".bsv-target")).not.toBeNull();
        piece.$destroy();
        piece = undefined;
        target.remove();
    });
});
