import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The computer screen on a phone (item 53, mock approved 23 Dec), mounted as the game mounts it, with a stand-in viewer that records
 * every mouse and key message it is asked to send. WATCHING NEVER TOUCHES: every gesture, wheel, key and keyboard path is driven
 * while watching and the viewer must hear nothing; then the same after take over, to show the drive is not empty.
 */
const game = vi.hoisted(() => ({
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(brickId: string, action: string) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
    showBrickPhonePage: vi.fn<(brickId: string, size: { width: number; height: number }) => Promise<unknown>>(),
    hideBrickPhonePage: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickBrowserPage: vi.fn<(brickId: string) => Promise<unknown>>(),
    openBrickAddress: vi.fn<(brickId: string, address: string) => Promise<unknown>>(),
}));
const viewer = vi.hoisted(() => ({
    mouse: vi.fn<(x: number, y: number, buttons: number) => void>(),
    key: vi.fn<(keysym: number) => void>(),
    opened: 0,
    connect: undefined as (() => void) | undefined,
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../Computer/novnc", () => ({
    loadNoVnc: () =>
        Promise.resolve(
            class {
                viewOnly = false;
                scaleViewport = false;
                resizeSession = false;
                focusOnClick = false;
                background = "";
                constructor(target: HTMLElement) {
                    viewer.opened += 1;
                    target.appendChild(document.createElement("canvas"));
                }
                addEventListener(type: string, listener: () => void) {
                    if (type === "connect") viewer.connect = listener;
                }
                removeEventListener() {}
                disconnect() {}
                focus() {}
                sendKey(keysym: number) {
                    viewer.key(keysym);
                }
                _sendMouse(x: number, y: number, buttons: number) {
                    viewer.mouse(x, y, buttons);
                }
            }
        ),
}));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import BrickScreen from "../Computer/BrickScreen.svelte";
import BrickScreenView from "../Computer/BrickScreenView.svelte";
import BrickComputerBar from "../Computer/BrickComputerBar.svelte";
import { brickScreenStore } from "../Computer/BrickScreenStore";
import { warningMessageStore } from "../../../Stores/ErrorStore";
import { handBackScreen, loadBrickComputer } from "../Computer/BrickComputerStore";
import { KEY_ESCAPE } from "../Computer/screenKeys";
import { HOLD_MS, SCROLL_LEFT, SCROLL_RIGHT } from "../Computer/screenTouch";

const BRICK = "5a1e0c9d-1111-4222-8333-123412341234";

async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

let target: HTMLDivElement;
let piece: { $destroy: () => void } | undefined;

const find = (testId: string) => target.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function pointer(
    element: HTMLElement,
    type: string,
    id: number,
    x: number,
    y: number,
    pointerType = "touch",
    buttons = 1
) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons });
    Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: pointerType } });
    element.dispatchEvent(event);
}

/** Every way a person can reach for the computer from the screen: fingers, a plugged-in mouse, the wheel and the keyboard. */
async function reachForIt() {
    const layer = find("brickScreenTouch") as HTMLElement;
    const keys = find("brickScreenKeys") as HTMLTextAreaElement;
    pointer(layer, "pointerdown", 1, 40, 40);
    pointer(layer, "pointerup", 1, 40, 40);
    pointer(layer, "pointerdown", 1, 40, 40);
    pointer(layer, "pointerup", 1, 40, 40);
    pointer(layer, "pointerdown", 1, 60, 60);
    await new Promise<void>((resolve) => {
        setTimeout(resolve, HOLD_MS + 50);
    });
    pointer(layer, "pointerup", 1, 60, 60);
    pointer(layer, "pointerdown", 1, 100, 100);
    pointer(layer, "pointermove", 1, 100, 20);
    pointer(layer, "pointerup", 1, 100, 20);
    pointer(layer, "pointerdown", 1, 10, 10);
    pointer(layer, "pointerdown", 2, 90, 90);
    pointer(layer, "pointermove", 2, 150, 150);
    pointer(layer, "pointerup", 2, 150, 150);
    pointer(layer, "pointerup", 1, 10, 10);
    for (const type of ["pointerdown", "pointermove", "pointerup"]) pointer(layer, type, 9, 30, 30, "mouse");
    layer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 }));
    keys.focus();
    keys.value = `${keys.value}hello`;
    keys.dispatchEvent(new Event("input", { bubbles: true }));
    keys.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
}

beforeEach(() => {
    loadLocale("en-US");
    setLocale("en-US");
    window.localStorage.clear();
    viewer.mouse.mockClear();
    viewer.key.mockClear();
    viewer.opened = 0;
    game.getBrickComputerJobActivity.mockReset().mockResolvedValue({
        job: { id: "j1", background: false },
        steps: [],
    });
    game.screenTicketForBrick.mockReset().mockResolvedValue({ ticket: "t" });
    game.screenSocketUrl.mockReset().mockReturnValue("ws://screen.test/s");
    game.brickComputerAction.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal(
        "WebSocket",
        class {
            readyState = 0;
            send() {}
            close() {}
        }
    );
    target = document.createElement("div");
    document.body.appendChild(target);
    // The drawn screen has a size, as in a browser: what is inside it can be told from what is beside it
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        width: 390,
        height: 244,
    } as DOMRect);
});

afterEach(() => {
    piece?.$destroy();
    piece = undefined;
    target.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("watching from a phone never touches the computer", () => {
    it("sends nothing to the viewer for any finger, mouse, wheel or key; the same after take over does", async () => {
        const view = new BrickScreenView({
            target,
            props: { brickId: BRICK, title: "Taxi Brick's computer", inControl: false, active: true, handheld: true },
        });
        piece = view;
        await settle();
        expect(viewer.opened).toBe(1);

        await reachForIt();
        view.pressKey(KEY_ESCAPE);
        view.openKeyboard();
        expect(viewer.mouse).not.toHaveBeenCalled();
        expect(viewer.key).not.toHaveBeenCalled();

        view.$set({ inControl: true });
        await settle();
        await reachForIt();
        view.pressKey(KEY_ESCAPE);
        expect(viewer.mouse).toHaveBeenCalled();
        expect(viewer.key).toHaveBeenCalledWith(KEY_ESCAPE);

        // Handed back: quiet again
        view.$set({ inControl: false });
        await settle();
        viewer.mouse.mockClear();
        viewer.key.mockClear();
        await reachForIt();
        view.pressKey(KEY_ESCAPE);
        expect(viewer.mouse).not.toHaveBeenCalled();
        expect(viewer.key).not.toHaveBeenCalled();
    });

    it("meets a finger with its own layer, not the viewer, and shows no tap mark while watching", async () => {
        piece = new BrickScreenView({
            target,
            props: { brickId: BRICK, title: "t", inControl: false, active: true, handheld: true },
        });
        await settle();
        expect(find("brickScreenTouch")).not.toBeNull();
        expect(find("brickScreenTapMark")).toBeNull();
    });

    it("presses nothing from beside the picture, lets go of a held mouse button, and keeps the wheel's direction", async () => {
        piece = new BrickScreenView({
            target,
            props: { brickId: BRICK, title: "t", inControl: true, active: true, handheld: true },
        });
        await settle();
        const layer = find("brickScreenTouch") as HTMLElement;
        const sent = () => viewer.mouse.mock.calls.splice(0);

        // Below the picture (it is 244 high): a tap and a mouse press are not the computer's, also when dragged onto it
        pointer(layer, "pointerdown", 1, 40, 300);
        pointer(layer, "pointerup", 1, 40, 300);
        pointer(layer, "pointerdown", 2, 40, 300, "mouse", 1);
        pointer(layer, "pointermove", 2, 40, 100, "mouse", 1);
        pointer(layer, "pointerup", 2, 40, 100, "mouse", 0);
        expect(sent()).toEqual([]);

        // A drag that began on the picture stops at its edge; a button the system takes away is let go, once
        pointer(layer, "pointerdown", 2, 40, 100, "mouse", 1);
        pointer(layer, "pointermove", 2, 40, 300, "mouse", 1);
        pointer(layer, "pointercancel", 2, 40, 300, "mouse", 0);
        pointer(layer, "lostpointercapture", 2, 40, 300, "mouse", 0);
        expect(sent()).toEqual([
            [40, 100, 1],
            [40, 243, 1],
            [40, 243, 0],
        ]);
        pointer(layer, "pointerdown", 2, 40, 100, "mouse", 1);
        pointer(layer, "lostpointercapture", 2, 40, 100, "mouse", 1);
        expect(sent()).toEqual([
            [40, 100, 1],
            [40, 100, 0],
        ]);

        const roll = (deltaX: number, deltaY: number) =>
            layer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY }));
        roll(-50, 0);
        roll(50, 0);
        expect(sent().map(([, , buttons]) => buttons)).toEqual([SCROLL_LEFT, 0, SCROLL_RIGHT, 0]);
    });

    it("adds nothing for a mouse: the screen stays as it was", async () => {
        piece = new BrickScreenView({ target, props: { brickId: BRICK, title: "t", inControl: true, active: true } });
        await settle();
        expect(find("brickScreenTouch")).toBeNull();
        expect(find("brickScreenKeys")).toBeNull();
    });
});

const computer = (over: Record<string, unknown>) => ({
    computer: {
        available: true,
        on: true,
        machine: "working",
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2026-12-31T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
        job: {
            id: "j1",
            title: "Booking a museum visit",
            status: "running",
            stepDone: 1,
            stepTotal: 3,
            stepLabel: "Booking a museum visit",
            control: "brick",
            ...over,
        },
    },
});

async function openScreen(job: Record<string, unknown>) {
    vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
            matches: query === "(pointer: coarse)",
            addEventListener: () => {},
            removeEventListener: () => {},
        }))
    );
    game.getBrickComputer.mockReset().mockResolvedValue(computer(job));
    await loadBrickComputer(BRICK);
    piece = new BrickScreen({ target, props: { brick: { id: BRICK, name: "Milo" }, onClose: vi.fn() } });
    await settle();
}

describe("the screen's page on a phone", () => {
    it("watching: says nothing reaches the computer, offers Take over, and no keys", async () => {
        await openScreen({});
        expect(find("brickScreenWatchHint")?.textContent).toContain(
            get(LL).chat.brick.screenTouch.watchNothing({ name: "Milo" })
        );
        expect(find("brickScreenTakeOver")).not.toBeNull();
        expect(find("brickScreenKeyRow")).toBeNull();
        expect(find("brickScreenHandBar")).toBeNull();
        find("brickScreenWatchHint")?.querySelector("button")?.click();
        await settle();
        expect(find("brickScreenWatchHint")).toBeNull();
    });

    it("keeps background work watch-only until Take over is confirmed and restores it on Hand back", async () => {
        game.getBrickComputerJobActivity.mockResolvedValue({
            job: { id: "j1", background: true, backgroundStep: "Preparing tickets" },
            steps: [],
        });
        await openScreen({});
        expect(find("brickScreenBackgroundStep")?.textContent).toContain("Preparing tickets");
        expect(find("brickScreenKeyRow")).toBeNull();
        expect(game.screenTicketForBrick).toHaveBeenCalledWith(BRICK, "watch");
        expect(game.brickComputerAction).not.toHaveBeenCalled();

        game.brickComputerAction.mockResolvedValueOnce(
            computer({ status: "waiting", control: "person", waitingFor: "control" })
        );
        find("brickScreenTakeOver")?.click();
        expect(find("brickScreenKeyRow")).toBeNull();
        expect(game.screenTicketForBrick).not.toHaveBeenCalledWith(BRICK, "input");
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "take-over");
        expect(game.screenTicketForBrick).toHaveBeenCalledWith(BRICK, "input");
        expect(find("brickScreenBackground")).toBeNull();
        expect(find("brickScreenKeyRow")).not.toBeNull();

        game.brickComputerAction.mockResolvedValueOnce(computer({}));
        find("brickScreenHandBack")?.click();
        // The bar and the card use this same action, even if Watch closes before the answer.
        expect(await handBackScreen(BRICK)).toBeUndefined();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(2);
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
        expect(game.screenTicketForBrick).toHaveBeenLastCalledWith(BRICK, "watch");
        expect(find("brickScreenKeyRow")).toBeNull();
        expect(find("brickScreenBackgroundStep")?.textContent).toContain("Preparing tickets");
    });

    it("shows each hint once on a device", async () => {
        await openScreen({});
        expect(find("brickScreenWatchHint")).not.toBeNull();
        piece?.$destroy();
        piece = undefined;
        await openScreen({});
        expect(find("brickScreenWatchHint")).toBeNull();
    });

    it("in control: its own bar with one Hand back, the keys a phone lacks, and they reach the computer", async () => {
        await openScreen({ status: "waiting", control: "person", waitingFor: "control" });
        expect(find("brickScreenHandBar")?.textContent).toContain(get(LL).chat.brick.screenTouch.inControlTitle());
        expect(target.querySelectorAll('[data-testid="brickScreenHandBack"]')).toHaveLength(1);
        expect(find("brickScreenTakeOver")).toBeNull();
        expect(find("brickScreenControlHint")).not.toBeNull();
        const keys = find("brickScreenKeyRow")?.querySelectorAll("button");
        expect(keys).toHaveLength(4);
        keys?.[1].click();
        expect(viewer.key).toHaveBeenCalledWith(KEY_ESCAPE);
        keys?.[0].click();
        await settle();
        expect(document.activeElement).toBe(find("brickScreenKeys"));
        expect(find("brickScreenTypingNote")).not.toBeNull();
        expect(keys?.[0].textContent).toContain(get(LL).chat.brick.screenTouch.hide());
        find("brickScreenHandBack")?.click();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
    });
});

/** A phone held upright, or sideways: only the finger and the orientation queries are answered. */
function phone(sideways = false) {
    vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
            matches: query === "(pointer: coarse)" || (sideways && query.includes("landscape")),
            addEventListener: () => {},
            removeEventListener: () => {},
        }))
    );
}

/** The room the picture has: jsdom lays nothing out, so every element says it is this big. */
function room(width: number, height: number) {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

async function openOnPhone(job: Record<string, unknown>, sideways = false) {
    phone(sideways);
    game.getBrickComputer.mockReset().mockResolvedValue(computer(job));
    await loadBrickComputer(BRICK);
    piece = new BrickScreen({ target, props: { brick: { id: BRICK, name: "Milo" }, onClose: vi.fn() } });
    await settle();
}

const MINE = { status: "waiting", control: "person", waitingFor: "control" };

describe("a website as a phone page (items 26 and 27)", () => {
    beforeEach(() => {
        game.showBrickPhonePage.mockReset().mockResolvedValue({ page: { width: 390, height: 660, top: 0 } });
        game.hideBrickPhonePage.mockReset().mockResolvedValue({ off: true });
        game.getBrickBrowserPage.mockReset().mockResolvedValue({ page: { host: "nodejs.org", secure: true } });
        room(390, 660);
    });
    afterEach(() => vi.restoreAllMocks());

    it("an address typed over the phone page is opened by Orbit: no key reaches the website", async () => {
        game.openBrickAddress.mockReset().mockResolvedValue({ opened: true });
        await openOnPhone(MINE);
        const box = find("brickScreenBrowserAddress") as HTMLInputElement;
        const type = async (value: string) => {
            box.dispatchEvent(new FocusEvent("focus"));
            box.value = value;
            box.dispatchEvent(new Event("input", { bubbles: true }));
            box.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            await settle();
        };
        viewer.key.mockClear();
        await type("example.com/a");
        expect(game.openBrickAddress).toHaveBeenCalledWith(BRICK, "https://example.com/a");
        await type("how to bake bread");
        expect(game.openBrickAddress).toHaveBeenLastCalledWith(
            BRICK,
            "https://www.google.com/search?q=how%20to%20bake%20bread"
        );
        // "Whole screen" asked for and not answered: the browser still fills the screen, so still no key
        game.hideBrickPhonePage.mockImplementation(() => Promise.reject(new Error("away")));
        find("brickScreenMore")?.click();
        await settle();
        find("brickScreenWholeScreen")?.click();
        await settle();
        await type("example.org");
        expect(game.openBrickAddress).toHaveBeenLastCalledWith(BRICK, "https://example.org/");
        expect(viewer.key).not.toHaveBeenCalled();
        // It had worked and only the answer was lost: asked again, the computer says so, and the keys reach the address bar
        game.hideBrickPhonePage.mockReset().mockResolvedValue({ off: true });
        game.openBrickAddress.mockClear();
        viewer.connect?.();
        await settle();
        await type("example.net");
        expect(game.hideBrickPhonePage).toHaveBeenCalledWith(BRICK);
        expect(game.openBrickAddress).not.toHaveBeenCalled();
        expect(viewer.key).toHaveBeenCalled();
    });

    it("in control: asks for the page at the size of the room, and Back to the whole screen turns it off", async () => {
        await openOnPhone(MINE);
        expect(game.showBrickPhonePage).toHaveBeenCalledTimes(1);
        expect(game.showBrickPhonePage).toHaveBeenCalledWith(BRICK, { width: 390, height: 660 });
        // Nothing to choose while it is shown: the screen is the website, with the address above it
        expect(find("brickScreenViewChoice")).toBeNull();
        expect((find("brickScreenBrowserAddress") as HTMLInputElement).value).toBe("nodejs.org");
        find("brickScreenMore")?.click();
        await settle();
        find("brickScreenWholeScreen")?.click();
        await settle();
        expect(game.hideBrickPhonePage).toHaveBeenCalledWith(BRICK);
        expect(find("brickScreenWhole")?.getAttribute("aria-pressed")).toBe("true");
        find("brickScreenPhonePage")?.click();
        await settle();
        expect(game.showBrickPhonePage).toHaveBeenCalledTimes(2);
    });

    it("watching: never asks for it, and Phone page waits for Take over", async () => {
        await openOnPhone({});
        expect(game.showBrickPhonePage).not.toHaveBeenCalled();
        expect((find("brickScreenPhonePage") as HTMLButtonElement).disabled).toBe(true);
        expect(find("brickScreenViewChoice")).not.toBeNull();
    });

    it("says so and keeps the whole screen when the page cannot be shown", async () => {
        const warn = vi.spyOn(warningMessageStore, "addWarningMessage");
        game.showBrickPhonePage.mockRejectedValue(new Error("no"));
        await openOnPhone(MINE);
        expect(warn).toHaveBeenCalledWith(get(LL).chat.brick.screenTouch.phonePageFailed());
        expect(find("brickScreenWhole")?.getAttribute("aria-pressed")).toBe("true");
    });

    it("sideways: the screen with a row of buttons beside it, and no phone page", async () => {
        await openOnPhone(MINE, true);
        expect(find("brickScreenRail")).not.toBeNull();
        expect(find("brickScreenZoom")).not.toBeNull();
        expect(find("brickScreenKeyboard")).not.toBeNull();
        expect(find("brickScreenHandBack")).not.toBeNull();
        expect(game.showBrickPhonePage).not.toHaveBeenCalled();
    });

    it("the chat card: what waits and Open browser, which takes over as it opens", async () => {
        phone();
        game.getBrickComputer
            .mockReset()
            .mockResolvedValue(computer({ status: "waiting", control: "brick", waitingFor: "control" }));
        game.brickComputerAction.mockReset().mockResolvedValue({});
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick: { id: BRICK, name: "Milo" } } });
        await settle();
        expect(find("brickComputerCard")?.textContent).toContain(get(LL).chat.brick.computer.waitingForYou());
        find("brickComputerBarWatch")?.click();
        expect(get(brickScreenStore)).toMatchObject({ id: BRICK, takeOver: true });
        const opened = get(brickScreenStore);
        piece.$destroy();
        piece = new BrickScreen({ target, props: { brick: opened as { id: string; name: string }, onClose: vi.fn() } });
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "take-over");
    });
});
