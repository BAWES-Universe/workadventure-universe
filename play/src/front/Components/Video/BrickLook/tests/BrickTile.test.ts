import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import type * as SpriteModule from "../brickSprite";

// The tests run the server build of Svelte, where onMount does nothing: the browser one is used here
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});
const sprite = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../brickSprite", async (original) => ({
    ...(await original<typeof SpriteModule>()),
    loadBrickSprite: sprite.load,
}));

import BrickTile from "../BrickTile.svelte";
import type { BotFeeling } from "../../../../Chat/Bots/BotMood";

function pen() {
    return {
        clearRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        drawImage: vi.fn(),
        fillRect: vi.fn(),
        imageSmoothingEnabled: true,
        fillStyle: "",
    };
}

describe("a Brick's own face in its tile", () => {
    let target: HTMLElement;
    let tile: BrickTile | undefined;
    let g: ReturnType<typeof pen>;
    let reduced = false;
    let motionListeners: Array<(event: { matches: boolean }) => void> = [];

    // Each drawing of the Brick saves the canvas state once
    const draws = () => g.save.mock.calls.length;
    const canvas = () => target.querySelector<HTMLCanvasElement>("[data-testid=brickTile]")!;
    const mount = (props: Partial<{ feeling: BotFeeling; talking: boolean; small: boolean; ready: boolean }> = {}) => {
        tile = new BrickTile({ target, props: { look: "brick-orange", ...props } });
        return tile;
    };
    /** Let the sprite load and the first drawing happen. */
    const settleLoad = async () => {
        await vi.advanceTimersByTimeAsync(0);
        await tick();
    };

    beforeEach(() => {
        vi.useFakeTimers({
            toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
        });
        reduced = false;
        motionListeners = [];
        // jsdom says a page is hidden unless told otherwise
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        window.matchMedia = vi.fn().mockImplementation(() => ({
            get matches() {
                return reduced;
            },
            addEventListener: (_: string, listener: (event: { matches: boolean }) => void) =>
                motionListeners.push(listener),
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia;
        // The first blink is at 5 s
        vi.spyOn(Math, "random").mockReturnValue(0);
        g = pen();
        HTMLCanvasElement.prototype.getContext = vi.fn(() => g) as never;
        const fake = document.createElement("canvas");
        sprite.load.mockResolvedValue({ body: fake, shadow: fake, canvas: fake, ink: "rgb(0,0,0)", poseKey: null });
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        tile?.$destroy();
        tile = undefined;
        target.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
        sprite.load.mockReset();
    });

    it("stays hidden until its first good drawing, then shows it", async () => {
        mount();
        expect(canvas().classList.contains("shown")).toBe(false);
        await settleLoad();
        expect(sprite.load).toHaveBeenCalled();
        expect(canvas().classList.contains("shown")).toBe(true);
        expect(draws()).toBe(1);
    });

    it("draws nothing more while the Brick rests, until its rare blink", async () => {
        mount();
        await settleLoad();
        await vi.advanceTimersByTimeAsync(4000);
        expect(draws()).toBe(1);
        // The first blink comes at 5 s: one drawing to close the eyes, one to open them again
        await vi.advanceTimersByTimeAsync(9000);
        expect(draws()).toBe(3);
        // The next is far off
        await vi.advanceTimersByTimeAsync(1000);
        expect(draws()).toBe(3);
    });

    it("keeps the picture when the Brick cannot be drawn", async () => {
        sprite.load.mockRejectedValue(new Error("no sheet"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        mount();
        await settleLoad();
        expect(canvas().classList.contains("shown")).toBe(false);
        expect(draws()).toBe(0);
        warn.mockRestore();
    });

    it("draws nothing when the device asks for less motion, and leaves the picture", async () => {
        reduced = true;
        mount();
        await settleLoad();
        await vi.advanceTimersByTimeAsync(20000);
        expect(draws()).toBe(0);
        expect(canvas().classList.contains("shown")).toBe(false);
    });

    it("gives the picture back when the device starts asking for less motion", async () => {
        mount();
        await settleLoad();
        expect(canvas().classList.contains("shown")).toBe(true);
        reduced = true;
        for (const listener of motionListeners) listener({ matches: true });
        await tick();
        expect(canvas().classList.contains("shown")).toBe(false);
    });

    it("moves while a step runs, and settles when it ends", async () => {
        mount();
        await settleLoad();
        tile!.$set({ feeling: { moodSeq: 0, work: "search" } });
        await tick();
        const before = draws();
        await vi.advanceTimersByTimeAsync(1000);
        expect(draws()).toBeGreaterThan(before + 5);
        tile!.$set({ feeling: undefined });
        await tick();
        await vi.advanceTimersByTimeAsync(100);
        const settled = draws();
        await vi.advanceTimersByTimeAsync(3000);
        expect(draws()).toBe(settled);
    });

    it("plays what a reply asks for once, then stops drawing", async () => {
        mount();
        await settleLoad();
        tile!.$set({ feeling: { moodSeq: 1, mood: "😄", cue: "confetti", cueFace: "happy", cueSeq: 1 } });
        await tick();
        await vi.advanceTimersByTimeAsync(800);
        expect(draws()).toBeGreaterThan(5);
        await vi.advanceTimersByTimeAsync(1500);
        const settled = draws();
        // Before the first rare blink at 5 s
        await vi.advanceTimersByTimeAsync(1500);
        expect(draws()).toBe(settled);
    });

    it("does not play a cue that was there before the tile was drawn", async () => {
        mount({ feeling: { moodSeq: 1, mood: "😄", cue: "confetti", cueFace: "happy", cueSeq: 7 } });
        await settleLoad();
        await vi.advanceTimersByTimeAsync(2000);
        expect(draws()).toBe(1);
    });

    it("draws nothing while the page is hidden, and the present when it comes back", async () => {
        mount();
        await settleLoad();
        tile!.$set({ feeling: { moodSeq: 0, work: "read" } });
        await tick();
        await vi.advanceTimersByTimeAsync(300);
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        document.dispatchEvent(new Event("visibilitychange"));
        const hiddenAt = draws();
        await vi.advanceTimersByTimeAsync(2000);
        expect(draws()).toBe(hiddenAt);
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(300);
        expect(draws()).toBeGreaterThan(hiddenAt);
    });

    it("stops everything when it is taken off the page in the middle of work", async () => {
        mount();
        await settleLoad();
        tile!.$set({ feeling: { moodSeq: 0, work: "write" } });
        await tick();
        await vi.advanceTimersByTimeAsync(300);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        tile!.$destroy();
        tile = undefined;
        const stopped = draws();
        // Neither the clock nor a timer is left to draw, and a page that comes back finds nothing listening
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(20000);
        document.dispatchEvent(new Event("visibilitychange"));
        expect(draws()).toBe(stopped);
    });

    it("stops its rare blink too when it is taken off the page at rest", async () => {
        mount();
        await settleLoad();
        expect(vi.getTimerCount()).toBe(1);
        tile!.$destroy();
        tile = undefined;
        expect(vi.getTimerCount()).toBe(0);
    });

    it("does not draw a Brick that finished loading after the tile was gone", async () => {
        let finish: (value: unknown) => void = () => undefined;
        sprite.load.mockReturnValue(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        mount();
        await tick();
        tile!.$destroy();
        tile = undefined;
        const fake = document.createElement("canvas");
        finish({ body: fake, shadow: fake, canvas: fake, ink: "rgb(0,0,0)", poseKey: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(draws()).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });
});
