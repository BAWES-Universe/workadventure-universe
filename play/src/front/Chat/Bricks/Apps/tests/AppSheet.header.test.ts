import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

    it("adds no box of its own, so a header that shows nothing leaves no gap above the title", async () => {
        view = new Harness({ target: document.body, props: { empty: true } });
        await tick();
        const header = document.querySelector<HTMLElement>(".sh-header");
        expect(header).not.toBeNull();
        expect(header?.children.length).toBe(0);
        // The styles are not applied in this test environment: the rule itself is pinned
        const source = readFileSync(resolve(process.cwd(), "src/front/Chat/Bricks/Apps/AppSheet.svelte"), "utf8");
        expect(source).toMatch(/\n\s*\.sh-header\s*\{[^}]*display:\s*contents/);
    });
});
