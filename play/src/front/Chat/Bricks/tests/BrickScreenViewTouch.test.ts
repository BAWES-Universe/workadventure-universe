import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The phone's touch layer on the computer screen (mock "Brick's computer on a phone"): while the person only watches, nothing the
 * fingers do reaches the computer; once they have taken over, a tap clicks and a drag scrolls.
 */
const game = vi.hoisted(() => ({
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
}));
// The tests run Svelte's server build, where onMount does nothing; this piece opens its screen on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

const fakes = vi.hoisted(() => {
    class FakeRfb {
        static all: FakeRfb[] = [];
        viewOnly = false;
        scaleViewport = false;
        resizeSession = true;
        focusOnClick = false;
        background = "";
        keys: number[] = [];
        mouse: string[] = [];
        listeners: Record<string, Array<(event: Event) => void>> = {};
        canvas: HTMLCanvasElement;
        constructor(public target: HTMLElement) {
            FakeRfb.all.push(this);
            this.canvas = document.createElement("canvas");
            target.appendChild(this.canvas);
            // What the real viewer does with the mouse events on its picture (it only acts when not view only)
            for (const type of ["mousemove", "mousedown", "mouseup", "wheel"]) {
                this.canvas.addEventListener(type, (event) => {
                    if (!this.viewOnly) this.mouse.push(type);
                    event.stopPropagation();
                });
            }
        }
        sendKey(keysym: number) {
            if (!this.viewOnly) this.keys.push(keysym);
        }
        addEventListener(type: string, listener: (event: Event) => void) {
            (this.listeners[type] ??= []).push(listener);
        }
        removeEventListener() {}
        disconnect() {}
        fire(type: string) {
            for (const listener of this.listeners[type] ?? []) listener(new Event(type));
        }
    }
    class FakeSocket {
        static all: FakeSocket[] = [];
        readyState = 1;
        sent: string[] = [];
        constructor(public url: string) {
            FakeSocket.all.push(this);
        }
        send(data: string) {
            this.sent.push(data);
        }
    }
    return { FakeRfb, FakeSocket };
});
vi.mock("../Computer/novnc", () => ({ loadNoVnc: () => Promise.resolve(fakes.FakeRfb) }));

import BrickScreenView from "../Computer/BrickScreenView.svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { HOLD_MS } from "../Computer/BrickScreenTouch";

function touchEvent(type: string, points: Array<[number, number]>): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", {
        value: points.map(([clientX, clientY]) => ({ clientX, clientY })),
    });
    return event;
}

const settle = async () => {
    await Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => Promise.resolve());
    await tick();
};

describe("touch on the computer screen of a phone", () => {
    let piece: { $destroy: () => void; getInput: () => unknown; $set: (props: object) => void } | undefined;
    let host: HTMLElement;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        fakes.FakeRfb.all = [];
        fakes.FakeSocket.all = [];
        game.screenTicketForBrick.mockResolvedValue({ ticket: "t" });
        game.screenSocketUrl.mockImplementation((ticket) => `wss://bots.test/screen?ticket=${ticket}`);
        vi.stubGlobal("WebSocket", fakes.FakeSocket);
        vi.useFakeTimers();
        host = document.createElement("div");
        document.body.appendChild(host);
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        host.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    async function open(inControl: boolean) {
        piece = new BrickScreenView({
            target: host,
            props: {
                brickId: "b1",
                title: "Taxi Brick",
                inControl,
                active: true,
                touch: true,
                onToggleFull: () => undefined,
            },
        }) as unknown as typeof piece;
        await settle();
        const screen = fakes.FakeRfb.all[0];
        screen.fire("connect");
        await settle();
        return screen;
    }

    const touch = (canvas: HTMLElement, type: string, ...points: Array<[number, number]>) => {
        const event = touchEvent(type, points);
        canvas.dispatchEvent(event);
        return event;
    };

    it("sends nothing to the computer while the person only watches, whatever the fingers do", async () => {
        const screen = await open(false);
        expect(screen.viewOnly).toBe(true);
        const canvas = screen.canvas;
        // A tap, a double tap, a press and hold, a drag, a drag after a hold, and two fingers
        touch(canvas, "touchstart", [50, 50]);
        touch(canvas, "touchend");
        vi.advanceTimersByTime(100);
        touch(canvas, "touchstart", [52, 51]);
        touch(canvas, "touchend");
        vi.advanceTimersByTime(1000);
        touch(canvas, "touchstart", [50, 50]);
        vi.advanceTimersByTime(HOLD_MS + 100);
        touch(canvas, "touchmove", [120, 120]);
        touch(canvas, "touchend");
        touch(canvas, "touchstart", [50, 50]);
        touch(canvas, "touchmove", [50, 200]);
        touch(canvas, "touchend");
        touch(canvas, "touchstart", [50, 50], [150, 50]);
        touch(canvas, "touchmove", [20, 50], [180, 50]);
        touch(canvas, "touchend");
        await settle();
        expect(screen.mouse).toEqual([]);
        expect(screen.keys).toEqual([]);
        // The page sent nothing of its own on the screen's socket either (no input ticket, no keys)
        expect(fakes.FakeSocket.all.flatMap((socket) => socket.sent)).toEqual([]);
        expect(piece?.getInput()).toBeUndefined();
    });

    it("takes the touches itself: the viewer's own touch handling never sees them, and the page does not scroll or zoom under them", async () => {
        const screen = await open(false);
        const seenByViewer = vi.fn();
        screen.canvas.addEventListener("touchstart", seenByViewer);
        const event = touch(screen.canvas, "touchstart", [10, 10]);
        screen.canvas.removeEventListener("touchstart", seenByViewer);
        expect(event.defaultPrevented).toBe(true);
        expect(seenByViewer).not.toHaveBeenCalled();
    });

    it("tells a tap while watching that it went nowhere", async () => {
        const screen = await open(false);
        touch(screen.canvas, "touchstart", [10, 10]);
        touch(screen.canvas, "touchend");
        await settle();
        expect(host.querySelector('[data-testid="brickScreenNote"]')?.textContent).toBe(
            "Just watching. Tap Take over to use it."
        );
        expect(host.querySelector('[data-testid="brickScreenWatchingLabel"]')?.textContent).toContain("Watching");
        expect(screen.mouse).toEqual([]);
    });

    it("clicks on a tap, right-clicks on a hold and scrolls on a drag once the person has taken over", async () => {
        const screen = await open(true);
        expect(screen.viewOnly).toBe(false);
        touch(screen.canvas, "touchstart", [50, 60]);
        touch(screen.canvas, "touchend");
        expect(screen.mouse).toEqual(["mousemove", "mousedown", "mouseup"]);
        screen.mouse.length = 0;
        touch(screen.canvas, "touchstart", [50, 60]);
        vi.advanceTimersByTime(HOLD_MS + 10);
        expect(screen.mouse).toEqual(["mousemove", "mousedown", "mouseup"]);
        touch(screen.canvas, "touchend");
        screen.mouse.length = 0;
        touch(screen.canvas, "touchstart", [50, 60]);
        touch(screen.canvas, "touchmove", [50, 160]);
        touch(screen.canvas, "touchend");
        expect(screen.mouse).toEqual(["wheel"]);
        await settle();
        expect(host.querySelector('[data-testid="brickScreenArrow"]')).not.toBeNull();
        // The mouse never went anywhere on the watching label's account: it is not shown in control
        expect(host.querySelector('[data-testid="brickScreenWatchingLabel"]')).toBeNull();
    });

    it("stops sending the moment the keyboard is handed back, even in the middle of a drag", async () => {
        const screen = await open(true);
        touch(screen.canvas, "touchstart", [50, 60]);
        vi.advanceTimersByTime(HOLD_MS + 10);
        touch(screen.canvas, "touchmove", [120, 60]);
        screen.mouse.length = 0;
        piece?.$set({ inControl: false });
        await settle();
        touch(screen.canvas, "touchmove", [160, 60]);
        touch(screen.canvas, "touchend");
        expect(screen.mouse).toEqual([]);
        expect(piece?.getInput()).toBeUndefined();
    });
    it("does not act on a finger that was placed while watching once control arrives: no click, no scroll, no right-click", async () => {
        const screen = await open(false);
        touch(screen.canvas, "touchstart", [50, 60]);
        piece?.$set({ inControl: true });
        await settle();
        touch(screen.canvas, "touchmove", [50, 200]);
        vi.advanceTimersByTime(HOLD_MS + 10);
        touch(screen.canvas, "touchend");
        await settle();
        expect(screen.mouse).toEqual([]);
        // The next tap is the person's own, with control
        touch(screen.canvas, "touchstart", [50, 60]);
        touch(screen.canvas, "touchend");
        expect(screen.mouse).toEqual(["mousemove", "mousedown", "mouseup"]);
    });
    it("does not carry a finger held in control over a dropped and returned connection: no drag, click or scroll on the new one", async () => {
        const first = await open(true);
        touch(first.canvas, "touchstart", [50, 60]);
        vi.advanceTimersByTime(HOLD_MS + 10);
        touch(first.canvas, "touchmove", [120, 60]);
        first.mouse.length = 0;
        // The connection drops while the finger is still down, and the screen opens again
        first.fire("disconnect");
        // The viewer takes its picture away with the connection
        first.canvas.remove();
        await settle();
        vi.advanceTimersByTime(60_000);
        await settle();
        const second = fakes.FakeRfb.all[1];
        expect(second).toBeDefined();
        second.fire("connect");
        await settle();
        expect(piece?.getInput()).toBeDefined();
        touch(second.canvas, "touchmove", [160, 60]);
        touch(second.canvas, "touchmove", [160, 140]);
        touch(second.canvas, "touchend");
        await settle();
        expect(first.mouse).toEqual([]);
        expect(second.mouse).toEqual([]);
        // The next touch is the person's own
        touch(second.canvas, "touchstart", [50, 60]);
        touch(second.canvas, "touchend");
        expect(second.mouse).toEqual(["mousemove", "mousedown", "mouseup"]);
    });
});
