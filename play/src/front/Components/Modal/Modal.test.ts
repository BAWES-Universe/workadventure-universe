import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import {
    modalFullScreenStore,
    modalIframeStore,
    modalIframeWindowStore,
    modalVisibilityStore,
} from "../../Stores/ModalStore";
import { orbitPlaceStore } from "../MovablePanel/PanelPlaceStore";
import Modal from "./Modal.svelte";

vi.mock("../../Api/IframeListener", () => ({
    iframeListener: {
        registerIframe: vi.fn(),
        unregisterIframe: vi.fn(),
        sendModalCloseTriggered: vi.fn(),
    },
}));

// Where the panel was left is kept by LocalUserStore, which reads the game's settings from the page.
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const { reposition } = vi.hoisted(() => ({ reposition: vi.fn() }));

const { gameSize, windowInFront } = vi.hoisted(() => {
    // Plain stores: the real ones read the game's settings from the page.
    const store = <T>(value: T) => {
        const subscribers = new Set<(v: T) => void>();
        return {
            subscribe(run: (v: T) => void) {
                subscribers.add(run);
                run(value);
                return () => subscribers.delete(run);
            },
            set(next: T) {
                value = next;
                subscribers.forEach((run) => run(value));
            },
        };
    };
    return { gameSize: store({ width: 1440, height: 900 }), windowInFront: store(false) };
});

vi.mock("../../Stores/CoWebsiteStore", () => ({
    canvasSize: gameSize,
    windowSize: gameSize,
    openHereInFrontOfOrbitStore: windowInFront,
}));

vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: {
        currentStartedRoom: { mapUrl: "https://play.example.com/map.json" },
        tryGetCurrentGameScene: () => ({ reposition }),
    },
}));

describe("Orbit's live modal frame", () => {
    let modal: Modal | undefined;
    let target: HTMLDivElement;

    beforeEach(() => {
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe = vi.fn();
                disconnect = vi.fn();
            }
        );
        target = document.createElement("div");
        document.body.append(target);
        modalIframeStore.set({
            title: "Orbit",
            src: "https://admin.example.com/admin",
            allow: null,
            allowApi: true,
            position: "right",
            allowFullScreen: true,
        });
    });

    afterEach(() => {
        modal?.$destroy();
        target.remove();
        modalIframeStore.set(null);
        modalIframeWindowStore.set(null);
        modalFullScreenStore.set(false);
        reposition.mockClear();
        gameSize.set({ width: 1440, height: 900 });
        windowInFront.set(false);
        modalVisibilityStore.set(false);
        orbitPlaceStore.set(null);
        vi.unstubAllGlobals();
    });

    it("changes pages inside the same iframe", async () => {
        modal = new Modal({ target });
        await tick();
        const iframe = target.querySelector("iframe")!;

        modalIframeStore.update((current) => ({ ...current!, src: "https://admin.example.com/admin/profile" }));
        await tick();

        expect(target.querySelector("iframe") === iframe).toBe(true);
        expect(iframe.src).toBe("https://admin.example.com/admin/profile");
    });

    it("keeps its frame and place while it closes, and closes cleanly, when the store is emptied at once", async () => {
        // Opening Explore or the menu closes the panel and empties the store in one turn.
        modal = new Modal({ target });
        await tick();
        const iframe = target.querySelector("iframe")!;

        modalIframeStore.set(null);
        await tick();

        expect(target.querySelector("iframe") === iframe).toBe(true);
        expect(target.querySelector(".menu-container")?.classList.contains("right")).toBe(true);
        expect(() => modal?.$destroy()).not.toThrow();
        modal = undefined;
        expect(target.querySelector(".menu-container")).toBeNull();
    });

    it("takes its side of the screen like the chat, so the player stays in view beside it", async () => {
        modal = new Modal({ target });
        await tick();
        const panel = target.querySelector(".menu-container")!;

        expect(panel.classList.contains("screen-blocker")).toBe(true);
        expect(reposition).toHaveBeenCalled();

        // The full-screen view covers the whole map: nothing is left to centre the player in.
        reposition.mockClear();
        modalFullScreenStore.set(true);
        await tick();
        expect(panel.classList.contains("screen-blocker")).toBe(false);
        expect(reposition).toHaveBeenCalled();

        // Closing gives the map back.
        reposition.mockClear();
        modal.$destroy();
        modal = undefined;
        expect(reposition).toHaveBeenCalled();
    });

    it("does not take a side when it is a centred window", async () => {
        modalIframeStore.update((current) => ({ ...current!, position: "center" }));
        modal = new Modal({ target });
        await tick();

        expect(target.querySelector(".menu-container")?.classList.contains("screen-blocker")).toBe(false);
    });

    it("offers the full-screen view where the game is desktop wide, whatever the chat takes", async () => {
        const fullScreenButton = () => target.querySelector<HTMLButtonElement>('[aria-label="Open full-screen view"]');
        modal = new Modal({ target });
        await tick();
        expect(fullScreenButton()?.classList.contains("flex")).toBe(true);
        expect(fullScreenButton()?.classList.contains("hidden")).toBe(false);

        // A room website beside the game leaves it narrower than a desktop: no full-screen view.
        gameSize.set({ width: 900, height: 900 });
        await tick();
        expect(fullScreenButton()?.classList.contains("hidden")).toBe(true);
    });

    it("closes on Esc, unless the window of files and links is in front, which takes the key", async () => {
        modal = new Modal({ target });
        await tick();
        modalVisibilityStore.set(true);

        windowInFront.set(true);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(get(modalVisibilityStore)).toBe(true);

        windowInFront.set(false);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(get(modalVisibilityStore)).toBe(false);
    });

    it("leaves an Esc another window already used alone", async () => {
        modal = new Modal({ target });
        await tick();
        modalVisibilityStore.set(true);

        const used = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
        used.preventDefault();
        window.dispatchEvent(used);

        expect(get(modalVisibilityStore)).toBe(true);
    });

    describe("on a computer", () => {
        beforeEach(() => {
            vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: fine") }));
        });

        const panel = () => target.querySelector<HTMLElement>(".menu-container")!;

        const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height } as DOMRect);

        /** A mouse event under a pointer's name: jsdom has no pointer events. */
        const pointer = (type: string, x: number, y: number) =>
            new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });

        it("has a top bar with its buttons, and is where it always was until moved", async () => {
            modal = new Modal({ target });
            await tick();

            expect(target.querySelector('[data-testid="panelBar"]')).not.toBeNull();
            expect(target.querySelector('[data-testid="panelReset"]')).toBeNull();
            expect(target.querySelector(".modal-bar-tools")).not.toBeNull();
            expect(panel().getAttribute("style")).toBeFalsy();
        });

        it("is dragged and put back without its page being loaded again", async () => {
            modal = new Modal({ target });
            await tick();
            const iframe = target.querySelector("iframe")!;
            panel().getBoundingClientRect = () => box(600, 96, 400, 600);

            target.querySelector('[data-testid="panelBar"]')!.dispatchEvent(pointer("pointerdown", 700, 110));
            window.dispatchEvent(pointer("pointermove", 500, 150));
            window.dispatchEvent(pointer("pointerup", 500, 150));
            await tick();
            await tick();

            expect(get(orbitPlaceStore)).toMatchObject({ docked: null, x: 400, width: 400 });
            expect(panel().getAttribute("style")).toContain("left: max(16px, min(400px");
            expect(panel().classList.contains("screen-blocker")).toBe(true);
            expect(document.body.classList.contains("panel-dragging")).toBe(false);
            expect(reposition).toHaveBeenCalled();
            expect(target.querySelector("iframe") === iframe).toBe(true);

            target.querySelector<HTMLButtonElement>('[data-testid="panelReset"]')!.click();
            await tick();
            await tick();

            expect(get(orbitPlaceStore)).toBeNull();
            expect(panel().getAttribute("style")).toBeFalsy();
            expect(target.querySelector("iframe") === iframe).toBe(true);
        });

        it("locks to the side it is pushed against", async () => {
            modal = new Modal({ target });
            await tick();
            panel().getBoundingClientRect = () => box(600, 96, 400, 600);

            target.querySelector('[data-testid="panelBar"]')!.dispatchEvent(pointer("pointerdown", 700, 110));
            window.dispatchEvent(pointer("pointermove", 20, 110));
            window.dispatchEvent(pointer("pointerup", 20, 110));
            await tick();

            expect(get(orbitPlaceStore)).toMatchObject({ docked: "left", width: 400 });
            expect(panel().getAttribute("style")).toContain("left: 16px; right: auto;");
        });

        it("moves with the arrow keys, which do not reach the game, and goes back with Home", async () => {
            modal = new Modal({ target });
            await tick();
            panel().getBoundingClientRect = () => box(500, 200, 400, 400);
            const grip = target.querySelector('[data-testid="panelGrip"]')!;
            const heardByGame = vi.fn();
            window.addEventListener("keydown", heardByGame);

            const left = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
            grip.dispatchEvent(left);
            await tick();
            expect(get(orbitPlaceStore)).toMatchObject({ docked: null, x: 476, y: 200 });
            // No animation on a placed panel: a held key measures where it is, not where it is sliding from.
            expect(panel().classList.contains("!transition-none")).toBe(true);
            expect(left.defaultPrevented).toBe(true);

            grip.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
            await tick();
            expect(get(orbitPlaceStore)).toBeNull();
            expect(heardByGame).not.toHaveBeenCalled();
            window.removeEventListener("keydown", heardByGame);
        });

        it("leaves a window a map script opened as it was", async () => {
            modalIframeStore.update((current) => ({ ...current!, title: "A map's page" }));
            modal = new Modal({ target });
            await tick();

            expect(target.querySelector('[data-testid="panelBar"]')).toBeNull();
            expect(target.querySelector(".modal-tools")).not.toBeNull();
        });
    });
});
