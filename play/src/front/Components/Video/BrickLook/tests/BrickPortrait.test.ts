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

import BrickPortrait from "../BrickPortrait.svelte";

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

describe("a native Brick's picture and its face", () => {
    let target: HTMLElement;
    let portrait: BrickPortrait | undefined;
    let g: ReturnType<typeof pen>;
    let pictureWidth = 128;

    beforeEach(() => {
        vi.useFakeTimers({
            toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
        });
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        window.matchMedia = vi.fn().mockReturnValue({
            matches: false,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        }) as unknown as typeof window.matchMedia;
        // jsdom has no layout: say how wide the picture is
        Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => pictureWidth });
        g = pen();
        HTMLCanvasElement.prototype.getContext = vi.fn(() => g) as never;
        const fake = document.createElement("canvas");
        sprite.load.mockResolvedValue({ body: fake, shadow: fake, canvas: fake, ink: "rgb(0,0,0)", poseKey: null });
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(() => {
        portrait?.$destroy();
        portrait = undefined;
        target.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
        sprite.load.mockReset();
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    });

    /** Play a celebration and say whether any confetti was drawn, and how high the body went. */
    async function celebrate(width: number, small = false) {
        pictureWidth = width;
        portrait = new BrickPortrait({ target, props: { src: "", look: "brick-orange", small } });
        await vi.advanceTimersByTimeAsync(0);
        await tick();
        portrait.$set({ feeling: { moodSeq: 1, mood: "😄", cue: "confetti", cueFace: "happy", cueSeq: 1 } });
        await tick();
        await vi.advanceTimersByTimeAsync(1500);
        const confetti = g.fillRect.mock.calls.some(([, , w, h]) => (w === 3 && h === 1) || (w === 1 && h === 3));
        // The body is drawn at -31 minus its height off the ground
        const lift = Math.max(
            ...g.drawImage.mock.calls.filter((call) => call.length === 3 && call[2] <= -31).map(([, , y]) => -31 - y)
        );
        return { confetti, lift };
    }

    it("gives a big tile the full hop and the confetti", async () => {
        expect(await celebrate(128)).toEqual({ confetti: true, lift: 10 });
    });

    it("gives the 32 px camera-off picture of the narrow layout the low hop and no confetti", async () => {
        expect(await celebrate(32)).toEqual({ confetti: false, lift: 7 });
    });

    it("believes a layout that says its tile is small", async () => {
        expect(await celebrate(128, true)).toEqual({ confetti: false, lift: 7 });
    });

    it("shows the picture until the face is drawn, then only the face", async () => {
        portrait = new BrickPortrait({ target, props: { src: "", look: "brick-orange" } });
        const picture = () => target.querySelector(".hidden-picture");
        expect(picture()).toBeNull();
        await vi.advanceTimersByTimeAsync(0);
        await tick();
        expect(picture()).not.toBeNull();
    });
});
