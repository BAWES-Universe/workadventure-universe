import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Open browser" (item 54, mock approved 23 Dec): the owner uses their Brick's browser themselves. It counts as computer time and
 * the screen says so; it is handed back rather than stopped; Orbit closes it when idle. Mounted as the game mounts it, with a
 * stand-in viewer that records every key it is asked to send.
 */
const game = vi.hoisted(() => ({
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(brickId: string, action: string) => Promise<unknown>>(),
    openBrickBrowser: vi.fn<(brickId: string, title: string) => Promise<unknown>>(),
    getBrickBrowserPage: vi.fn<(brickId: string) => Promise<unknown>>(),
    forgetBrickSignIns: vi.fn<(brickId: string) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
    warn: vi.fn<(message: string) => void>(),
}));
const viewer = vi.hoisted(() => ({ key: vi.fn<(keysym: number, down?: boolean) => void>(), connects: true }));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("svelte-modals", () => ({ closeModal: vi.fn(), openModal: vi.fn() }));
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
                    target.appendChild(document.createElement("canvas"));
                }
                addEventListener(type: string, listener: () => void) {
                    if (type === "connect" && viewer.connects) queueMicrotask(listener);
                }
                removeEventListener() {}
                disconnect() {}
                focus() {}
                sendKey(keysym: number, code: string | null, down?: boolean) {
                    viewer.key(keysym, down);
                }
                _sendMouse() {}
            }
        ),
}));

import { get } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import ComputerGroup from "../Computer/ComputerGroup.svelte";
import BrickComputerBar from "../Computer/BrickComputerBar.svelte";
import BrickScreen from "../Computer/BrickScreen.svelte";
import { brickScreenStore, closeBrickScreen } from "../Computer/BrickScreenStore";
import { loadBrickComputer } from "../Computer/BrickComputerStore";
import { allJobs, jobControls, jobRowState, parseBrickComputer } from "../Computer/BrickComputer";
import { ADDRESS_MAX, keysForAddress, webAddress } from "../Computer/screenKeys";

const BRICK = "7f2c1d2e-1111-4222-8333-944455556666";
const brick = { id: BRICK, name: "Research Brick" };
const offered = { idleMinutes: 0, size: { cpu: 2, memoryGb: 4, diskGb: 4 } };
const computer = (over: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "resting",
        job: null,
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2027-01-01T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
        browser: offered,
        ...over,
    },
});
const ownBrowser = (over: Record<string, unknown> = {}) => ({
    id: "b1",
    title: "Your browser",
    kind: "browser",
    status: "waiting",
    control: "person",
    screenHeldByPerson: true,
    stepDone: 0,
    ...over,
});
const inHand = computer({ machine: "working", job: ownBrowser() });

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
const click = async (testId: string) => {
    (find(testId) as HTMLElement).click();
    await settle();
};

beforeAll(() => {
    loadLocale("en-US");
    setLocale("en-US");
});
beforeEach(() => {
    vi.clearAllMocks();
    closeBrickScreen();
    game.getBrickComputerJobActivity.mockResolvedValue({ job: { id: "b1", background: false }, steps: [] });
    game.getBrickBrowserPage.mockResolvedValue({ page: { host: "museum.example", secure: true } });
    game.screenTicketForBrick.mockResolvedValue({ ticket: "t" });
    game.screenSocketUrl.mockReturnValue("wss://screen.invalid");
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(() => {
    piece?.$destroy();
    piece = undefined;
    target.remove();
});

async function read(view: unknown): Promise<void> {
    game.getBrickComputer.mockResolvedValue(view);
    await loadBrickComputer(BRICK);
    await settle();
}

async function showCard(view: unknown): Promise<void> {
    await read(view);
    piece = new ComputerGroup({ target, props: { brick, open: true, onToggle: vi.fn() } });
    await settle();
}

describe("what is typed over a phone page", () => {
    it("is searched for when it is no address, short enough to open and never ending on half a character", () => {
        for (const typed of ["ا".repeat(400), "😀".repeat(400), "half \uD83D of one", "a b ".repeat(2000)]) {
            const address = webAddress(typed);
            expect(address.startsWith("https://www.google.com/search?q=")).toBe(true);
            expect(address.length).toBeLessThanOrEqual(2000);
        }
    });
});

describe("the Brick page", () => {
    it("at rest shows its Home page, the button, and that the time counts", async () => {
        await showCard(computer());
        expect(find("brickHomePreview")?.textContent).toContain("2 CPU · 4 GB memory · 4 GB disk");
        expect(find("brickComputerOpenBrowser")?.textContent?.trim()).toBe("Open browser");
        const counts = find("brickComputerBrowserCounts")?.textContent ?? "";
        expect(counts).toContain("counts as computer time, until you hand back");
        // Never closed for being idle, as it starts: nothing about closing is said
        expect(counts).not.toContain("closes by itself");
    });

    it("says after how long it closes when the limit is set", async () => {
        await showCard(computer({ browser: { ...offered, idleMinutes: 15 } }));
        expect(find("brickComputerBrowserCounts")?.textContent).toContain("closes by itself after 15 idle minutes");
    });

    it("offers nothing when Orbit does not, and nothing over a job of Brick's", async () => {
        await showCard(computer({ browser: undefined }));
        expect(find("brickComputerOpenBrowser")).toBeNull();
        expect(find("brickHomePreview")).toBeNull();
        piece?.$destroy();
        await showCard(
            computer({
                machine: "working",
                job: { id: "j1", title: "Book the table", status: "running", control: "brick", stepDone: 0 },
            })
        );
        expect(find("brickComputerOpenBrowser")).toBeNull();
        expect(find("brickComputerStop")).not.toBeNull();
    });

    it("opens the browser and then its screen", async () => {
        await showCard(computer());
        game.openBrickBrowser.mockImplementation(() => {
            game.getBrickComputer.mockResolvedValue(inHand);
            return Promise.resolve({ job: ownBrowser() });
        });
        await click("brickComputerOpenBrowser");
        expect(game.openBrickBrowser).toHaveBeenCalledWith(BRICK, "Your browser");
        expect(get(brickScreenStore)?.id).toBe(BRICK);
    });

    it("says why it could not open, and opens no screen", async () => {
        await showCard(computer());
        game.openBrickBrowser.mockRejectedValue(Object.assign(new Error("busy"), { status: 409, reason: "busy" }));
        await click("brickComputerOpenBrowser");
        expect(game.warn).toHaveBeenCalledWith("Research Brick is using the computer. Try again when it's done.");
        expect(get(brickScreenStore)).toBeUndefined();
    });

    it("an open browser is handed back, never stopped", async () => {
        await showCard(inHand);
        expect(find("brickComputerState")?.textContent).toContain("You're using it");
        expect(find("brickComputerState")?.textContent).toContain("counts as computer time");
        expect(find("brickComputerStop")).toBeNull();
        game.brickComputerAction.mockResolvedValue({ job: ownBrowser({ status: "stopped" }) });
        await click("brickComputerHandBack");
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
    });
});

describe("kept sign-ins", () => {
    it("says they are kept and forgets them from the Brick's page", async () => {
        await showCard(computer({ signInsKept: true }));
        expect(find("brickComputerSignIns")?.textContent).toContain("kept until you forget them");
        expect(find("brickComputerSignIns")?.textContent).toContain("goals and tasks use them too");
        game.forgetBrickSignIns.mockResolvedValue(computer());
        await click("brickComputerForgetSignIns");
        expect(game.forgetBrickSignIns).toHaveBeenCalledWith(BRICK);
        expect(find("brickComputerSignIns")).toBeNull();
    });

    it("can be forgotten while the computer is turned off, and says so when it could not", async () => {
        await showCard(computer({ on: false, signInsKept: true }));
        game.forgetBrickSignIns.mockRejectedValue(new Error("offline"));
        game.getBrickComputer.mockResolvedValue(computer({ on: false, signInsKept: true }));
        await click("brickComputerForgetSignIns");
        expect(game.warn).toHaveBeenCalledWith("Your sign-ins could not be forgotten. Try again.");
        expect(find("brickComputerSignIns")).not.toBeNull();
    });

    it("offers nothing when none are kept, and reads in Arabic", async () => {
        await showCard(computer());
        expect(find("brickComputerSignIns")).toBeNull();
        piece?.$destroy();
        loadLocale("ar-SA");
        setLocale("ar-SA");
        await showCard(computer({ signInsKept: true }));
        expect(find("brickComputerForgetSignIns")?.textContent).toContain("نسيان تسجيلات الدخول");
        setLocale("en-US");
    });
});

describe("the bar above the chat", () => {
    it("shares one Hand back while the person switches from the card to the bar", async () => {
        await showCard(inHand);
        let finish!: (result: unknown) => void;
        game.brickComputerAction.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        await click("brickComputerHandBack");
        piece?.$destroy();
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect((find("brickComputerBarHandBack") as HTMLButtonElement).disabled).toBe(true);
        await click("brickComputerBarHandBack");
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
        finish({ job: ownBrowser({ status: "stopped" }) });
        await settle();
        expect((find("brickComputerBarHandBack") as HTMLButtonElement).disabled).toBe(false);
    });

    it("leaves Hand back disabled until the browser is in the person's hands", async () => {
        await read(computer({ machine: "working", job: ownBrowser({ screenHeldByPerson: false }) }));
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect((find("brickComputerBarHandBack") as HTMLButtonElement).disabled).toBe(true);
        await click("brickComputerBarHandBack");
        expect(game.brickComputerAction).not.toHaveBeenCalled();
    });

    it("says it counts, and hands back instead of stopping", async () => {
        await read(inHand);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(find("brickComputerBar")?.textContent).toContain("You're using the browser · counts as computer time");
        expect(find("brickComputerBarStop")).toBeNull();
        game.brickComputerAction.mockResolvedValue({ job: ownBrowser({ status: "stopped" }) });
        await click("brickComputerBarHandBack");
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
    });
});

describe("the screen", () => {
    async function showScreen(view: unknown, onClose = vi.fn()) {
        await read(view);
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        return onClose;
    }

    it("has back, reload and the address, and says what a sign-in there can do", async () => {
        await showScreen(inHand);
        expect(find("brickScreenHandBar")?.textContent).toContain("You're in control");
        expect(find("brickScreenHandBar")?.textContent).toContain("museum.example");
        expect((find("brickScreenBrowserAddress") as HTMLInputElement).value).toBe("museum.example");
        expect(find("brickScreenBrowserLock")).not.toBeNull();
        const note = find("brickScreenBrowserNote")?.textContent ?? "";
        const kept = find("brickScreenBrowserKept")?.textContent ?? "";
        expect(kept).toContain("kept until you forget them");
        expect(kept).toContain("goals and tasks use them too");
        expect(note).toContain("counts as computer time until you hand back");

        await click("brickScreenBrowserBack");
        expect(viewer.key.mock.calls).toEqual([
            [0xffe9, true],
            [0xff51, undefined],
            [0xffe9, false],
        ]);
        viewer.key.mockClear();
        await click("brickScreenBrowserReload");
        expect(viewer.key.mock.calls).toEqual([[0xffc2, undefined]]);
    });

    it("still says sign-ins are kept while the phone's keyboard is open", async () => {
        vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }));
        await showScreen(inHand);
        await click("brickScreenKeyboard");
        expect(find("brickScreenKeyboard")?.getAttribute("aria-pressed")).toBe("true");
        expect(find("brickScreenBrowserNote")).toBeNull();
        expect(find("brickScreenBrowserKept")?.textContent).toContain("kept until you forget them");
        vi.unstubAllGlobals();
    });

    it("types an address into the computer's browser and goes there", async () => {
        await showScreen(inHand);
        const box = find("brickScreenBrowserAddress") as HTMLInputElement;
        box.dispatchEvent(new FocusEvent("focus"));
        box.value = "a.io";
        box.dispatchEvent(new Event("input"));
        await settle();
        (box.form as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
        await settle();
        expect(viewer.key.mock.calls.map(([key]) => key)).toEqual([
            0xffe3, 0x6c, 0xffe3, 97, 46, 105, 111, 0xffff, 0xff0d,
        ]);
    });

    it("holds the address and the keys until the screen is connected, so nothing typed is lost", async () => {
        viewer.connects = false;
        try {
            await showScreen(inHand);
            const box = find("brickScreenBrowserAddress") as HTMLInputElement;
            // Read-only, not turned off: a box that is turned off loses focus, and with it what was typed
            expect([box.readOnly, box.disabled]).toEqual([true, false]);
            (box.form as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
            await settle();
            expect(viewer.key).not.toHaveBeenCalled();
            expect((find("brickScreenBrowserBack") as HTMLButtonElement).disabled).toBe(true);
            expect((find("brickScreenBrowserReload") as HTMLButtonElement).disabled).toBe(true);
        } finally {
            viewer.connects = true;
        }
    });

    it("closes with the browser when handed back", async () => {
        const onClose = await showScreen(inHand);
        game.brickComputerAction.mockResolvedValue({ job: ownBrowser({ status: "stopped" }) });
        await click("brickScreenHandBack");
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
        expect(onClose).toHaveBeenCalled();
    });

    it("says the browser is closed when it goes while the screen is open (closed for being idle)", async () => {
        await showScreen(inHand);
        await read(computer());
        expect(find("brickScreenBrowserClosed")?.textContent).toContain("The browser is closed");
        expect(find("brickScreenBrowserRow")).toBeNull();
    });

    it("has no browser row before the screen is theirs, and sends nothing then", async () => {
        await showScreen(computer({ machine: "working", job: ownBrowser({ status: "running", control: "brick" }) }));
        expect(find("brickScreenBrowserRow")).toBeNull();
        expect(find("brickScreenStop")).toBeNull();
        expect(find("brickScreenTakeOver")).toBeNull();
        expect(find("brickScreenBrowserOpening")?.textContent).toContain("Opening your browser");
        expect(viewer.key).not.toHaveBeenCalled();
        expect(game.getBrickBrowserPage).not.toHaveBeenCalled();
    });

    it("has no browser row on a job of Brick's that was taken over", async () => {
        await showScreen(
            computer({
                machine: "working",
                job: { id: "j1", title: "Book", status: "waiting", control: "person", stepDone: 0 },
            })
        );
        expect(find("brickScreenBrowserRow")).toBeNull();
        expect(game.getBrickBrowserPage).not.toHaveBeenCalled();
    });
});

describe("what Orbit says, and what is typed", () => {
    it("reads the own browser as its own thing: no pause or cancel", () => {
        const view = parseBrickComputer(inHand);
        expect(view?.browser).toEqual(offered);
        const [own] = allJobs(view);
        expect(own.kind).toBe("browser");
        expect(view && jobRowState(view, own)).toBe("browsing");
        expect(jobControls(view, "b1")).toEqual([]);
    });

    it("types no control characters and nothing for an empty address, and never more than the longest address", () => {
        expect(keysForAddress("   ")).toEqual([]);
        expect(keysForAddress("a\nb\u0000").map((stroke) => stroke.key)).toEqual([
            0xffe3, 0x6c, 0xffe3, 97, 98, 0xffff, 0xff0d,
        ]);
        expect(keysForAddress("x".repeat(ADDRESS_MAX + 50))).toHaveLength(ADDRESS_MAX + 5);
    });
});
