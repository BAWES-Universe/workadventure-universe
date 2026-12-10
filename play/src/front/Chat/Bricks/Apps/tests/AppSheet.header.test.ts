import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

import Harness from "./AppSheetHeaderHarness.svelte";

describe("what a sheet shows above its title", () => {
    let view: Harness | undefined;
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        document.body.innerHTML = "";
    });

    it("keeps clear of the close button, as the title does", async () => {
        view = new Harness({ target: document.body });
        await tick();
        const header = document.querySelector<HTMLElement>(".sh-header");
        expect(header).not.toBeNull();
        expect(header?.classList.contains("with-x")).toBe(true);
        expect(header?.querySelector('[data-testid="about"]')).not.toBeNull();
    });

    it("needs no room when the sheet has no close button", async () => {
        view = new Harness({ target: document.body, props: { closeLabel: "" } });
        await tick();
        expect(document.querySelector(".sh-header")?.classList.contains("with-x")).toBe(false);
    });
});
