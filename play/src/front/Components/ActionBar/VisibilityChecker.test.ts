import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import VisibilityChecker from "./VisibilityChecker.svelte";

// Invoke the browser mount callback once the DOM exists in this Node runner.
const mount = vi.hoisted(() => vi.fn<(start: () => () => void) => void>());
vi.mock("svelte", async (original) => ({
    ...(await original<typeof SvelteRuntime>()),
    onMount: mount,
}));

afterEach(() => vi.unstubAllGlobals());

describe("Tools in the desktop meeting bar", () => {
    it("gives the space back when folded, ignoring a bar hidden by fullscreen", async () => {
        let intersect!: (visible: boolean, available: number) => void;
        const observe = vi.fn();
        const disconnect = vi.fn();
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe = vi.fn();
                unobserve = vi.fn();
            }
        );
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(callback: (entries: { isIntersecting: boolean; rootBounds: { width: number } }[]) => void) {
                    intersect = (isIntersecting, available) =>
                        callback([{ isIntersecting, rootBounds: { width: available } }]);
                }
                observe = observe;
                unobserve = vi.fn();
                disconnect = disconnect;
            }
        );
        const parent = document.createElement("div");
        const changed = vi.fn();
        const button = new VisibilityChecker({
            target: parent,
            props: { parent, collapse: false, width: 98, onVisibilityChange: changed },
        });
        const cleanup = mount.mock.calls[0][0]();
        try {
            await tick();
            const box = parent.firstElementChild as HTMLElement;
            intersect(false, 0);
            await tick();
            expect(changed).not.toHaveBeenCalled();
            intersect(false, 150);
            await tick();
            expect(changed).toHaveBeenLastCalledWith(false);
            button.$set({ collapse: true, width: 98 });
            await tick();
            expect(box.classList.contains("invisible")).toBe(true);
            expect(box.style.marginInlineStart).toBe("-98px");
            intersect(true, 150);
            expect(changed).toHaveBeenCalledTimes(1);
            button.$set({ collapse: false });
            await tick();
            expect(observe).toHaveBeenCalledTimes(2);
            intersect(true, 310);
            await tick();
            expect(changed).toHaveBeenLastCalledWith(true);
            expect(box.style.marginInlineStart).toBe("");
        } finally {
            cleanup();
            button.$destroy();
        }
        expect(disconnect).toHaveBeenCalledOnce();
    });
});
