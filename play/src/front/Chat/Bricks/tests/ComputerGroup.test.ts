import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction:
        vi.fn<(brickId: string, action: string, shown?: { what: string; where: string }) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
    dismissBrickComputerNotice: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(() => Promise.resolve({})),
    warn: vi.fn<(message: string) => void>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the pieces read the computer on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
// The sheets that are open: each is destroyed at teardown (removing the host alone would leave its component, and its read of the computer, running into the next test)
const modals = vi.hoisted(() => new Set<{ $destroy: () => void }>());
// A sheet opened with svelte-modals is drawn into the page here, closed by its own close
vi.mock("svelte-modals", () => ({
    closeModal: vi.fn(),
    openModal: (
        component: new (options: { target: HTMLElement; props: Record<string, unknown> }) => { $destroy: () => void },
        props: Record<string, unknown> = {}
    ) => {
        const host = document.createElement("div");
        host.dataset.modal = "true";
        document.body.appendChild(host);
        const made = new component({
            target: host,
            props: {
                ...props,
                isOpen: true,
                close: () => {
                    modals.delete(made);
                    made.$destroy();
                    host.remove();
                },
            },
        });
        modals.add(made);
    },
}));
/** Destroys every sheet still open, then clears what is left of their hosts. */
const closeAllModals = () => {
    modals.forEach((modal) => modal.$destroy());
    modals.clear();
    document.querySelectorAll("[data-modal]").forEach((modal) => modal.remove());
};

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import ComputerGroup from "../Computer/ComputerGroup.svelte";
import BrickComputerBar from "../Computer/BrickComputerBar.svelte";
import BrickScreen from "../Computer/BrickScreen.svelte";
import { closeBrickScreen } from "../Computer/BrickScreenStore";
import { loadBrickComputer } from "../Computer/BrickComputerStore";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const brick = {
    id: BRICK,
    name: "Recipe Brick",
    description: "Keeps the family recipes",
    characterTextureId: "brick-orange",
    enabled: true,
    isDefault: false,
    createdAt: "2026-11-11T10:00:00.000Z",
    hello: null,
};
const computer = (over: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "resting",
        job: null,
        queued: [],
        month: { leftFraction: 0.8, unlimited: false, endsAt: "2026-12-01T00:00:00.000Z" },
        files: { bytes: 0, savedAt: null },
        ...over,
    },
});
const job = (over: Record<string, unknown> = {}) => ({
    id: "j1",
    title: "Book the table",
    status: "running",
    stepDone: 2,
    stepTotal: 5,
    stepLabel: "Opening the site",
    control: "brick",
    ...over,
});

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
}

describe("a Brick's computer on screen (#2000)", () => {
    let target: HTMLElement;
    let piece: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        closeBrickScreen();
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        target.remove();
        closeAllModals();
    });
    const inSheet = (id: string) => document.querySelector<HTMLElement>(`[data-modal] [data-testid="${id}"]`);

    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    async function showGroup(read: unknown) {
        game.getBrickComputer.mockResolvedValue(read);
        await loadBrickComputer(BRICK);
        const made = new ComputerGroup({ target, props: { brick, open: true, onToggle: () => undefined } });
        piece = made;
        await settle();
    }

    it("offers a computer that is off with what it is for and one button, and no switch", async () => {
        await showGroup(computer({ on: false, machine: "none" }));
        expect(text()).toContain("Computer");
        expect(text()).toContain("Give Recipe Brick a computer");
        expect(target.querySelector('input[type="checkbox"]')).toBeNull();
        game.brickComputerAction.mockResolvedValue(computer());
        byId("brickComputerGive")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "give");
    });

    it("says a server with no computers has none yet", async () => {
        await showGroup(computer({ available: false, on: false }));
        expect(byId("brickComputerNotOpen")).not.toBeNull();
        expect(byId("brickComputerGive")).toBeNull();
    });

    it("shows what a working computer is doing, with Stop and Watch, and the month in words", async () => {
        await showGroup(computer({ machine: "working", job: job() }));
        expect(text()).toContain("Book the table");
        expect(text()).toContain("step 2 of 5");
        expect(byId("brickComputerStop")).not.toBeNull();
        expect(byId("brickComputerWatch")?.textContent).toContain("Watch");
        expect(byId("brickComputerMonth")?.textContent).toMatch(/plenty|left/i);
        expect(text()).not.toMatch(/\$|credits|\d+ ?%/);
        game.brickComputerAction.mockResolvedValue(computer());
        byId("brickComputerStop")?.click();
        await settle();
        // One job: Stop ends it at once, as the approved mock draws it
        expect(inSheet("computerEndAsk")).toBeNull();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "stop", undefined, expect.any(String), ["j1"]);
    });

    it("CodeRabbit: Stop on the page is off while its request is on its way, so a second tap sends no second Stop", async () => {
        await showGroup(computer({ machine: "working", job: job() }));
        let answer!: (value: unknown) => void;
        game.brickComputerAction.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        byId("brickComputerStop")?.click();
        await settle();
        byId("brickComputerStop")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        answer(Promise.reject(new Error("nope")));
        await settle();
        warn.mockRestore();
        // over: a later tap is a new Stop
        game.brickComputerAction.mockResolvedValue(computer());
        byId("brickComputerStop")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(2);
    });

    it("offers Download on its files once a copy of them was saved, and not before", async () => {
        await showGroup(computer());
        expect(byId("brickComputerFiles")?.textContent).toContain("Nothing saved yet");
        expect(byId("brickComputerFilesDownload")).toBeNull();
        piece?.$destroy();
        await showGroup(computer({ files: { bytes: 1.2 * 1024 ** 3, savedAt: "2026-11-09T10:00:00.000Z" } }));
        expect(byId("brickComputerFiles")?.textContent).toContain("1.2 GB · kept between jobs");
        expect(byId("brickComputerFilesDownload")?.textContent?.trim()).toBe("Download");
        expect(byId("brickComputerFilesDownload")?.getAttribute("aria-label")).toBe("Download Its files");
    });

    it("warns when Orbit refuses", async () => {
        await showGroup(computer({ machine: "working", job: job() }));
        game.brickComputerAction.mockRejectedValue(new Error("nope"));
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        byId("brickComputerStop")?.click();
        await settle();
        expect(game.warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    it("has a bar only while the computer has something to do, and Take over when it waits for the person", async () => {
        game.getBrickComputer.mockResolvedValue(computer());
        await loadBrickComputer(BRICK);
        const first = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBar")).toBeNull();
        first.$destroy();
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: job({ status: "waiting", waitingFor: "details" }) })
        );
        await loadBrickComputer(BRICK);
        const second = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBar")).not.toBeNull();
        expect(byId("brickComputerBarStop")).not.toBeNull();
        expect(text()).toContain("Take over");
        second.$destroy();
    });

    it("says the person has the screen once they took over, and offers Hand back (one tap, no second while it goes) instead of Take over (8 Dec)", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: job({ title: "Avatar render", status: "waiting", waitingFor: "answer", control: "person" }),
            })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain("You have the screen · Avatar render waits for you");
        expect(text()).not.toContain("Take over");
        expect(text()).not.toContain("Waiting for you");
        expect(byId("brickComputerBarWatch")).toBeNull();
        expect(byId("brickComputerBarStop")).not.toBeNull();
        let answer: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockImplementation(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        byId("brickComputerBarHandBack")?.click();
        byId("brickComputerBarHandBack")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "hand-back");
        expect(byId("brickComputerBarHandBack")?.hasAttribute("disabled")).toBe(true);
        // Brick has it again: the bar is the usual one
        answer(computer({ machine: "working", job: job({ status: "running", control: "brick" }) }));
        await settle();
        expect(byId("brickComputerBarHandBack")).toBeNull();
        expect(byId("brickComputerBarWatch")).not.toBeNull();
    });

    it("keeps Take over while the job waits and Brick still has the screen, and while a check before the take over is asking", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: job({ status: "waiting", waitingFor: "signin", control: "brick" }) })
        );
        await loadBrickComputer(BRICK);
        const first = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(text()).toContain("Waiting for you");
        expect(text()).toContain("Take over");
        expect(byId("brickComputerBarHandBack")).toBeNull();
        first.$destroy();
        // The person is still watching while Orbit asks them about a program that is still running: the screen is not theirs yet
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: job({ status: "waiting", waitingFor: "signin", control: "person" }),
                check: { state: "blocked", restartOffered: true },
            })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBarHandBack")).toBeNull();
        expect(text()).toContain("Take over");
    });

    it("tells the person, on the page and in the chat, that a handover ended because nobody answered, and Dismiss clears both", async () => {
        const ended = computer({ notice: { jobId: "j9", how: "unanswered" } });
        await showGroup(ended);
        const bar = new BrickComputerBar({ target: document.body, props: { brick } });
        await settle();
        const inChat = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        expect(byId("brickComputerNotice")?.textContent).toContain("Recipe Brick's computer stopped waiting for you.");
        expect(byId("brickComputerNotice")?.textContent).toContain("Its files are kept.");
        expect(inChat("brickComputerBarNotice")?.textContent).toContain("stopped waiting for you");
        game.dismissBrickComputerNotice.mockResolvedValue(computer({ notice: null }));
        byId("brickComputerNoticeDismiss")?.click();
        await settle();
        expect(game.dismissBrickComputerNotice).toHaveBeenCalledWith(BRICK, "j9");
        // One dismiss: Orbit forgot that ending, so both lines go
        expect(byId("brickComputerNotice")).toBeNull();
        expect(inChat("brickComputerBarNotice")).toBeNull();
        bar.$destroy();
    });

    it("says in words that this month's computer time ran out, with no number, and never while a job runs", async () => {
        await showGroup(computer({ notice: { jobId: "j9", how: "month" } }));
        expect(byId("brickComputerNotice")?.textContent).toContain("This month's computer time ran out");
        expect(text()).not.toMatch(/\d+ ?(min|hour|%)|\$/);
        piece?.$destroy();
        // A job that runs has the card's own words, not the ending of an older one
        await showGroup(computer({ machine: "working", job: job(), notice: { jobId: "j9", how: "month" } }));
        expect(byId("brickComputerNotice")).toBeNull();
    });

    it("has the notice in the chat only when nothing is happening, and a dismiss that fails says so", async () => {
        game.getBrickComputer.mockResolvedValue(computer({ notice: { jobId: "j9", how: "unanswered" } }));
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBarNotice")?.textContent).toContain("stopped waiting for you");
        expect(byId("brickComputerBar")).toBeNull();
        game.dismissBrickComputerNotice.mockResolvedValue({ nothing: true });
        byId("brickComputerBarNoticeDismiss")?.click();
        await settle();
        // Orbit did not accept it: the notice stays, and is read again rather than guessed
        expect(byId("brickComputerBarNotice")).not.toBeNull();
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickComputerBarNotice")).toBeNull();
        expect(byId("brickComputerBar")).not.toBeNull();
    });

    it("counts only jobs that start by themselves as waiting on the bar: a paused one is not waiting", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: job(),
                queued: [
                    { id: "p1", title: "Visa form", status: "queued", queuedFor: "paused", pausedWhy: "person" },
                    { id: "w1", title: "Hotel", status: "queued", queuedFor: "turn" },
                ],
            })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain("Book the table");
        expect(byId("brickComputerBar")?.textContent).toContain("1 waiting");
    });

    it("says a job is paused on the bar when only paused jobs are left, and why when the month ran out", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({
                queued: [{ id: "p1", title: "Visa form", status: "queued", queuedFor: "paused", pausedWhy: "person" }],
            })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain("Visa form · paused");
        expect(byId("brickComputerBar")?.textContent).not.toContain("Waiting its turn");
        game.getBrickComputer.mockResolvedValue(
            computer({
                queued: [
                    { id: "p1", title: "Visa form", status: "queued", queuedFor: "paused", pausedWhy: "allowance" },
                ],
            })
        );
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain(
            "Visa form · paused · this month's computer time is used up"
        );
    });

    it("shows the screen only for a working computer, and the one tap names exactly what goes in", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: job({
                    status: "waiting",
                    waitingFor: "details",
                    control: "person",
                    ready: { what: "your name and phone", where: "the booking form" },
                }),
            })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        // The screen is the game's own viewer, opened with a ticket (not a frame on a link): it is in control for the person who took over
        expect(byId("brickScreenView")).not.toBeNull();
        expect(byId("brickScreenFrame")).toBeNull();
        expect(byId("brickScreenReady")?.textContent).toContain(
            "Your name and phone. One tap sends them to the booking form."
        );
        game.brickComputerAction.mockResolvedValue({ job: job({ control: "person" }) });
        byId("brickScreenFill")?.click();
        await settle();
        // What the screen showed goes with the tap, so Orbit refuses it if Brick named something else since
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "fill-details", {
            what: "your name and phone",
            where: "the booking form",
        });
    });

    it("asks for a new tap when the next page needs details, one tap a page", async () => {
        const waiting = (ready: { what: string; where: string } | null) =>
            computer({
                machine: "working",
                job: job({ status: "waiting", waitingFor: "details", control: "person", ...(ready ? { ready } : {}) }),
            });
        game.getBrickComputer.mockResolvedValue(waiting({ what: "your name", where: "the first page" }));
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        game.brickComputerAction.mockResolvedValue({ job: job({ control: "person" }) });
        byId("brickScreenFill")?.click();
        await settle();
        expect(byId("brickScreenReady")).toBeNull();
        // Brick names what the next page needs while the person is still in control
        game.getBrickComputer.mockResolvedValue(waiting({ what: "your passport number", where: "the second page" }));
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickScreenReady")?.textContent).toContain("Your passport number");
        expect(byId("brickScreenFill")).not.toBeNull();
    });

    it("asks for a tap again when another job names the same details, even if no read saw the gap", async () => {
        const waiting = (id: string) =>
            computer({
                machine: "working",
                job: job({
                    id,
                    status: "waiting",
                    waitingFor: "details",
                    control: "person",
                    ready: { what: "your name", where: "the first page" },
                }),
            });
        game.getBrickComputer.mockResolvedValue(waiting("j1"));
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        game.brickComputerAction.mockResolvedValue({ job: job({ control: "person" }) });
        byId("brickScreenFill")?.click();
        await settle();
        expect(byId("brickScreenReady")).toBeNull();
        // The next job asks for the very same thing, and the read goes straight from one job to the other
        game.getBrickComputer.mockResolvedValue(waiting("j2"));
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickScreenReady")).not.toBeNull();
        expect(byId("brickScreenFill")).not.toBeNull();
    });

    it("keeps the tap for the job it was made for when the answer comes after a read moved on to another job", async () => {
        const waiting = (id: string) =>
            computer({
                machine: "working",
                job: job({
                    id,
                    status: "waiting",
                    waitingFor: "details",
                    control: "person",
                    ready: { what: "your name", where: "the first page" },
                }),
            });
        game.getBrickComputer.mockResolvedValue(waiting("j1"));
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        let answer: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        byId("brickScreenFill")?.click();
        await settle();
        // Before the answer, a read goes straight to the next job, which names the same details
        game.getBrickComputer.mockResolvedValue(waiting("j2"));
        await loadBrickComputer(BRICK);
        await settle();
        answer({ job: job({ id: "j1", control: "person" }) });
        await settle();
        // The tap was for j1: j2 still has its details and its button
        expect(byId("brickScreenReady")).not.toBeNull();
        expect(byId("brickScreenFill")).not.toBeNull();
    });

    it("asks for a new tap when the same details come back on the same job while the answer to the tap is still on its way", async () => {
        const waiting = () =>
            computer({
                machine: "working",
                job: job({
                    id: "j1",
                    status: "waiting",
                    waitingFor: "details",
                    control: "person",
                    ready: { what: "your name", where: "the first page" },
                }),
            });
        game.getBrickComputer.mockResolvedValue(waiting());
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        let answer: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        byId("brickScreenFill")?.click();
        await settle();
        // Brick puts the details in, then names the same ones again: the answer to the tap has not come yet
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: job({ id: "j1", status: "running", control: "person" }) })
        );
        await loadBrickComputer(BRICK);
        await settle();
        game.getBrickComputer.mockResolvedValue(waiting());
        await loadBrickComputer(BRICK);
        await settle();
        answer({ job: job({ id: "j1", control: "person" }) });
        await settle();
        // The tap was for the first request: this one is new and has its own button
        expect(byId("brickScreenReady")).not.toBeNull();
        expect(byId("brickScreenFill")).not.toBeNull();
    });

    it("reads the computer again only when the Brick changes, not when the page hands over a new object for the same one", async () => {
        const OTHER = "9f8e7d6c-1111-4222-8333-000011112222";
        game.getBrickComputer.mockResolvedValue(computer());
        await showGroup(computer());
        const set = (props: object) => (piece as unknown as { $set: (props: object) => void }).$set(props);
        game.getBrickComputer.mockClear();
        // Typing in the name or the line replaces the Brick object, with the same id, over and over
        for (let i = 0; i < 10; i++) {
            set({ brick: { ...brick, name: `Recipe Brick ${i}` } });
            // eslint-disable-next-line no-await-in-loop
            await settle();
        }
        expect(game.getBrickComputer).not.toHaveBeenCalled();
        // Another Brick is read, and the first one is let go
        set({ brick: { ...brick, id: OTHER, name: "Other" } });
        await settle();
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        expect(game.getBrickComputer).toHaveBeenCalledWith(OTHER);
    });

    it("reads the Brick of a chat bar again only when the Brick changes", async () => {
        const OTHER = "9f8e7d6c-1111-4222-8333-000011112222";
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
        await loadBrickComputer(BRICK);
        piece = new BrickComputerBar({ target, props: { brick } });
        await settle();
        game.getBrickComputer.mockClear();
        const set = (props: object) => (piece as unknown as { $set: (props: object) => void }).$set(props);
        for (let i = 0; i < 10; i++) {
            set({ brick: { ...brick, name: `Recipe Brick ${i}` } });
            // eslint-disable-next-line no-await-in-loop
            await settle();
        }
        expect(game.getBrickComputer).not.toHaveBeenCalled();
        set({ brick: { ...brick, id: OTHER, name: "Other" } });
        await settle();
        expect(game.getBrickComputer).toHaveBeenCalledWith(OTHER);
    });

    it("follows the Brick that is shown when the page switches to another one, and stops reading the first", async () => {
        const OTHER = "9f8e7d6c-1111-4222-8333-000011112222";
        game.getBrickComputer.mockResolvedValue(computer());
        await showGroup(computer());
        expect(game.getBrickComputer).toHaveBeenCalledWith(BRICK);
        game.getBrickComputer.mockClear();
        (piece as unknown as { $set: (props: object) => void }).$set({ brick: { ...brick, id: OTHER, name: "Other" } });
        await settle();
        expect(game.getBrickComputer).toHaveBeenCalledWith(OTHER);
    });

    it("closes nothing when the answer to Stop comes after the screen went away or turned to another Brick", async () => {
        const OTHER = "9f8e7d6c-1111-4222-8333-000011112222";
        const working = computer({ machine: "working", job: job() });
        game.getBrickComputer.mockResolvedValue(working);
        await loadBrickComputer(BRICK);
        const onClose = vi.fn();
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        let stopped: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockReturnValue(
            new Promise((resolve) => {
                stopped = resolve;
            })
        );
        byId("brickScreenStop")?.click();
        await settle();
        // The screen goes away (another Brick's screen is open in its place) before Orbit answers
        piece.$destroy();
        piece = undefined;
        stopped({ job: job({ status: "stopped" }) });
        await settle();
        expect(onClose).not.toHaveBeenCalled();

        // The same when the screen stays but turns to another Brick
        game.getBrickComputer.mockResolvedValue(working);
        await loadBrickComputer(OTHER);
        const onClose2 = vi.fn();
        const second = new BrickScreen({ target, props: { brick, onClose: onClose2 } });
        await settle();
        let stopped2: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockReturnValue(
            new Promise((resolve) => {
                stopped2 = resolve;
            })
        );
        byId("brickScreenStop")?.click();
        await settle();
        (second as unknown as { $set: (props: object) => void }).$set({
            brick: { ...brick, id: OTHER, name: "Other" },
        });
        await settle();
        stopped2({ job: job({ status: "stopped" }) });
        await settle();
        expect(onClose2).not.toHaveBeenCalled();
        second.$destroy();
    });

    it("sends one Stop however often it is tapped while the first is pending, and the button works again once it is over, whatever came of it", async () => {
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
        await loadBrickComputer(BRICK);
        const onClose = vi.fn();
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        let answer: (value: unknown) => void = () => undefined;
        game.brickComputerAction.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        byId("brickScreenStop")?.click();
        await settle();
        byId("brickScreenStop")?.click();
        byId("brickScreenStop")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect((byId("brickScreenStop") as HTMLButtonElement | null)?.disabled).toBe(true);
        // Orbit refused: the screen stays, the button is on again, and a new tap is a new Stop
        answer(null);
        await settle();
        expect(onClose).not.toHaveBeenCalled();
        expect((byId("brickScreenStop") as HTMLButtonElement | null)?.disabled).toBe(false);
        game.brickComputerAction.mockResolvedValue({ job: job({ status: "stopped" }) });
        byId("brickScreenStop")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("still closes on Stop when the screen is still the one that was tapped", async () => {
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
        await loadBrickComputer(BRICK);
        const onClose = vi.fn();
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        game.brickComputerAction.mockResolvedValue({ job: job({ status: "stopped" }) });
        byId("brickScreenStop")?.click();
        await settle();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("asks first on the Watch screen when Stop would end several jobs, and closes only once they ended", async () => {
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: job(),
                queued: [{ id: "j2", title: "Hotel", status: "queued", queuedFor: "turn" }],
            })
        );
        await loadBrickComputer(BRICK);
        const onClose = vi.fn();
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        byId("brickScreenStop")?.click();
        await settle();
        expect(onClose).not.toHaveBeenCalled();
        expect(inSheet("computerEndAsk")?.textContent).toContain("Stop all 2 jobs?");
        game.brickComputerAction.mockResolvedValue(computer());
        inSheet("computerEndAskEnd")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "stop", undefined, expect.any(String), [
            "j1",
            "j2",
        ]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("says the last step is the person's even when what was filled in is confirmed (paying and submitting are always theirs)", async () => {
        const waiting = (over: Record<string, unknown>) =>
            computer({ machine: "working", job: job({ status: "waiting", control: "person", ...over }) });
        game.getBrickComputer.mockResolvedValue(
            waiting({ waitingFor: "details", ready: { what: "your name", where: "the form" } })
        );
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        game.brickComputerAction.mockResolvedValue({ job: job({ control: "person" }) });
        byId("brickScreenFill")?.click();
        await settle();
        // Brick has put it in, and now only paying is left
        game.getBrickComputer.mockResolvedValue(waiting({ waitingFor: "pay" }));
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickScreenLast")).not.toBeNull();
        expect(byId("brickScreenFilled")).toBeNull();
    });

    it("shows no screen for a computer that is resting, and does not ask for one to be woken", async () => {
        game.getBrickComputer.mockResolvedValue(computer());
        await loadBrickComputer(BRICK);
        piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
        await settle();
        expect(byId("brickScreenView")).toBeNull();
        expect(byId("brickScreenNone")).not.toBeNull();
        expect(game.brickComputerAction).not.toHaveBeenCalled();
    });

    describe("the honest check before a take over", () => {
        const waitingForYou = (check: Record<string, unknown> | null, over: Record<string, unknown> = {}) =>
            computer({
                machine: "working",
                job: job({ status: "waiting", waitingFor: "signin", control: "person", ...over }),
                ...(check ? { check } : {}),
            });
        /** The error Orbit's refusal gives the game: a 409 with a reason. */
        const refused = (reason: string) => Object.assign(new Error("refused"), { status: 409, reason });

        async function openScreen(read: unknown) {
            game.getBrickComputer.mockResolvedValue(read);
            await loadBrickComputer(BRICK);
            piece = new BrickScreen({ target, props: { brick, onClose: () => undefined } });
            await settle();
        }

        it.each([
            ["fencing", "waiting", "person"],
            ["returning", "waiting", "person"],
            ["returning", "running", "brick"],
        ])("repeated Take over during %s (%s, %s) only refreshes Watch", async (_, status, control) => {
            await openScreen(
                computer({
                    machine: "working",
                    screenChangingHands: true,
                    job: job({ status, control, screenHeldByPerson: false }),
                })
            );
            expect(byId("brickScreenHandBack")).toBeNull();
            expect(byId("brickScreenStop")).not.toBeNull();
            expect(byId("brickScreenTakeOver")?.textContent).toContain("Take over");
            game.getBrickComputer.mockClear();
            byId("brickScreenTakeOver")?.click();
            await settle();
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            expect(game.getBrickComputer).toHaveBeenCalledWith(BRICK);
            expect(game.screenTicketForBrick.mock.calls).toEqual([[BRICK, "watch"]]);

            game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job() }));
            await loadBrickComputer(BRICK);
            await settle();
            game.brickComputerAction.mockResolvedValue(waitingForYou(null, { screenHeldByPerson: true }));
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(game.brickComputerAction.mock.calls).toEqual([[BRICK, "take-over"]]);
            expect(byId("brickScreenHandBack")).not.toBeNull();
        });

        it("watches until input is confirmed and closing a dismissed check sends no control action (#2251)", async () => {
            const close = vi.fn();
            const initial = waitingForYou(null, { screenHeldByPerson: false });
            game.getBrickComputer.mockResolvedValue(initial);
            await loadBrickComputer(BRICK);
            piece = new BrickScreen({ target, props: { brick, onClose: close } });
            await settle();
            expect(game.screenTicketForBrick.mock.calls).toEqual([[BRICK, "watch"]]);
            expect(byId("brickScreenHandBack")).toBeNull();

            game.getBrickComputer.mockResolvedValue(waitingForYou({ state: "blocked", restartOffered: true }));
            await loadBrickComputer(BRICK);
            await settle();
            expect(byId("brickScreenNotNow")).not.toBeNull();
            byId("brickScreenNotNow")?.click();
            await settle();
            byId("edit-panel-back")?.click();
            await settle();
            expect(close).toHaveBeenCalledTimes(1);
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            expect(game.screenTicketForBrick.mock.calls).toEqual([[BRICK, "watch"]]);
        });

        it("does not carry a dismissed takeover check into a new same-title attempt (#2251)", async () => {
            const blocked = { state: "blocked", restartOffered: true };
            await openScreen(waitingForYou(blocked));
            byId("brickScreenNotNow")?.click();
            await settle();
            expect(byId("brickScreenBlock")).toBeNull();
            game.getBrickComputer.mockResolvedValue(waitingForYou(blocked, { id: "j2" }));
            await loadBrickComputer(BRICK);
            await settle();
            expect(byId("brickScreenBlock")).not.toBeNull();
            expect(game.brickComputerAction).not.toHaveBeenCalled();
        });

        it("drops a late ticket and asks afresh only when the active attempt changes (#2249)", async () => {
            let late!: (answer: unknown) => void;
            game.screenTicketForBrick.mockReturnValueOnce(
                new Promise((resolve) => {
                    late = resolve;
                })
            );
            await openScreen(computer({ machine: "working", job: job() }));
            expect(game.screenTicketForBrick.mock.calls).toEqual([[BRICK, "watch"]]);
            game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: job({ id: "j2" }) }));
            await loadBrickComputer(BRICK);
            await settle();
            await loadBrickComputer(BRICK);
            late({ ticket: "for-j1" });
            await settle();
            expect(game.screenSocketUrl).not.toHaveBeenCalled();
            expect(game.screenTicketForBrick.mock.calls).toEqual([
                [BRICK, "watch"],
                [BRICK, "watch"],
            ]);
        });

        it("does not show a late fill acknowledgement on the retry (#2249)", async () => {
            await openScreen(waitingForYou(null, { ready: { what: "your name", where: "the form" } }));
            let late!: (answer: unknown) => void;
            game.brickComputerAction.mockReturnValueOnce(
                new Promise((resolve) => {
                    late = resolve;
                })
            );
            byId("brickScreenFill")?.click();
            await settle();
            expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
            game.getBrickComputer.mockResolvedValue(waitingForYou(null, { id: "j2" }));
            await loadBrickComputer(BRICK);
            await settle();
            late({ job: job({ control: "person" }) });
            await settle();
            expect(byId("brickScreenFilled")).toBeNull();
            expect(byId("brickScreenHandBack")).not.toBeNull();
        });

        it("says nothing when the check passed: the person is in control with the plain lines", async () => {
            await openScreen(waitingForYou(null));
            expect(byId("brickScreenBlock")).toBeNull();
            expect(text()).toContain("You're in control · Recipe Brick is waiting");
            expect(byId("brickScreenControlLine")?.textContent).toContain(
                "You're typing on Recipe Brick's computer. Recipe Brick can get to anything on it."
            );
            // and nothing in it says the computer is private or that Brick cannot see
            expect(text()).not.toMatch(/can't see|private|safe|secure|checked/i);
        });

        it("asks first when a program is still running: the person is still watching, with Restart first as the main button and no program named", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: true }));
            expect(byId("brickScreenBlock")?.textContent).toContain("Something is still running");
            expect(byId("brickScreenBlock")?.textContent).toContain(
                "A program Recipe Brick installed is still running on this computer. It could see what you type. A restart closes it."
            );
            expect(text()).toContain("Working · you're watching");
            expect(byId("brickScreenRestart")?.className).toContain("bs-go");
            expect(byId("brickScreenAnyway")?.className).toContain("bs-quiet");
            // all three choices are there on the first screen, "Not now" among them
            expect(byId("brickScreenNotNow")?.className).toContain("bs-quiet");
            expect(byId("brickScreenNotNow")?.textContent).toContain("Not now");
            // not the plain take over and hand back buttons: the choice is the block's
            expect(byId("brickScreenTakeOver")).toBeNull();
            expect(byId("brickScreenHandBack")).toBeNull();
            expect(byId("brickScreenFill")).toBeNull();
        });

        it("asks again with no Restart first when it was restarted for this ask: Take over anyway or Not now", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: false }));
            expect(byId("brickScreenBlock")?.textContent).toContain("It's still running");
            expect(byId("brickScreenBlock")?.textContent).toContain(
                "It started again after the restart, so it could still see what you type. Go on only if that's fine for this step."
            );
            expect(byId("brickScreenRestart")).toBeNull();
            expect(byId("brickScreenAnyway")).not.toBeNull();
            expect(byId("brickScreenNotNow")).not.toBeNull();
        });

        it("Not now goes back to watching, and the next tap of Take over asks again", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: false }));
            byId("brickScreenNotNow")?.click();
            await settle();
            expect(byId("brickScreenBlock")).toBeNull();
            expect(byId("brickScreenTakeOver")).not.toBeNull();
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            game.brickComputerAction.mockRejectedValue(refused("still_running"));
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "take-over");
            expect(byId("brickScreenBlock")).not.toBeNull();
            // asking is no failure
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("Not now on the first screen (Restart first is still offered) goes back to watching and changes nothing on the computer", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: true }));
            expect(byId("brickScreenRestart")).not.toBeNull();
            byId("brickScreenNotNow")?.click();
            await settle();
            expect(byId("brickScreenBlock")).toBeNull();
            expect(byId("brickScreenTakeOver")).not.toBeNull();
            expect(text()).toContain("Working · you're watching");
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            // the next tap of Take over asks again, with Restart first still offered
            game.brickComputerAction.mockRejectedValue(refused("still_running"));
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(byId("brickScreenBlock")).not.toBeNull();
            expect(byId("brickScreenRestart")).not.toBeNull();
            expect(byId("brickScreenNotNow")).not.toBeNull();
        });

        it("keyboard focus never starts on Take over anyway: the first choice in the order is Restart first (or Not now when no restart is offered), and nothing grabs focus", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: true }));
            const order = () =>
                [...target.querySelectorAll(".bs-actions button")].map((b) => b.getAttribute("data-testid"));
            expect(order()).toEqual(["brickScreenRestart", "brickScreenNotNow", "brickScreenAnyway"]);
            expect(target.querySelector("[autofocus]")).toBeNull();
            expect(document.activeElement?.getAttribute("data-testid")).not.toBe("brickScreenAnyway");
            piece?.$destroy();
            await openScreen(waitingForYou({ state: "blocked", restartOffered: false }));
            expect(order()).toEqual(["brickScreenNotNow", "brickScreenAnyway"]);
            expect(document.activeElement?.getAttribute("data-testid")).not.toBe("brickScreenAnyway");
        });

        it("Take over anyway sends the person's choice, and says a program is still running in control", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: true }));
            game.brickComputerAction.mockResolvedValue({ job: job({ control: "person" }) });
            game.getBrickComputer.mockResolvedValue(waitingForYou({ state: "running", restartOffered: true }));
            byId("brickScreenAnyway")?.click();
            await settle();
            expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "take-over-anyway");
            expect(byId("brickScreenBlock")).toBeNull();
            expect(text()).toContain("You're in control · a program is still running");
            expect(byId("brickScreenControlLine")?.textContent).toContain(
                "You're typing on Recipe Brick's computer. A program Recipe Brick installed is still running and could see what you type."
            );
        });

        it("Restart first sends the restart and shows the computer restarting, with Brick asking again", async () => {
            await openScreen(waitingForYou({ state: "blocked", restartOffered: true }));
            let answer: (value: unknown) => void = () => undefined;
            game.brickComputerAction.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            byId("brickScreenRestart")?.click();
            await settle();
            expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "restart");
            expect(text()).toContain("Restarting · Recipe Brick will ask you again");
            expect(byId("brickScreenRestarting")?.textContent).toContain(
                "Restarting Recipe Brick's computer. Everything on it closes, then Recipe Brick gets the page ready again and asks you."
            );
            expect(byId("brickScreenBlock")).toBeNull();
            expect(byId("brickScreenTakeOver")).toBeNull();
            // Brick has the computer again and asks once its page is ready
            game.getBrickComputer.mockResolvedValue(
                computer({ machine: "working", job: job({ status: "waiting", waitingFor: "signin" }) })
            );
            answer({ job: job() });
            await settle();
            expect(byId("brickScreenRestarting")).toBeNull();
            expect(byId("brickScreenTakeOver")).not.toBeNull();
        });

        it("shows the restart after a reload too: Orbit says it is restarting", async () => {
            await openScreen(waitingForYou({ state: "restarting", restartOffered: false }));
            expect(text()).toContain("Restarting · Recipe Brick will ask you again");
            expect(byId("brickScreenRestarting")).not.toBeNull();
        });

        it("the take over button says it is getting the computer ready while it goes", async () => {
            await openScreen(computer({ machine: "working", job: job({ status: "waiting", waitingFor: "signin" }) }));
            let answer: (value: unknown) => void = () => undefined;
            game.brickComputerAction.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(byId("brickScreenTakeOver")?.textContent).toContain("Getting it ready…");
            expect((byId("brickScreenTakeOver") as HTMLButtonElement).disabled).toBe(true);
            answer({ job: job({ control: "person" }) });
            await settle();
        });

        it("a computer that could not be made ready says so, and changes nothing on screen", async () => {
            await openScreen(computer({ machine: "working", job: job({ status: "waiting", waitingFor: "signin" }) }));
            game.brickComputerAction.mockRejectedValue(refused("not_secured"));
            byId("brickScreenTakeOver")?.click();
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't get the computer ready. Nothing was changed on it. Try again."
            );
            expect(byId("brickScreenBlock")).toBeNull();
        });

        it("the last step says Brick waits, never that it cannot see", async () => {
            await openScreen(waitingForYou(null, { waitingFor: "pay" }));
            expect(byId("brickScreenLast")?.textContent).toContain(
                "Pay and submit, then hand back. Recipe Brick waits until you do."
            );
        });

        it("the Computer page says what Brick can do on it, in both states, and names no one who may use it", async () => {
            await showGroup(computer({ on: false }));
            expect(byId("brickComputerTrust")?.textContent).toContain("Recipe Brick has full use of it");
            expect(byId("brickComputerTrust")?.textContent).toContain(
                "Recipe Brick can install and run anything on it and can get to everything there. A sign-in made on it can be used in any job Recipe Brick does."
            );
            piece?.$destroy();
            await showGroup(computer({ machine: "working", job: job() }));
            expect(byId("brickComputerTrust")).not.toBeNull();
            expect(byId("brickComputer")?.textContent).not.toMatch(/just you|only you/i);
        });

        it("the bar says the computer is restarting, under the job's name", async () => {
            game.getBrickComputer.mockResolvedValue(
                waitingForYou({ state: "restarting", restartOffered: false }, { title: "Visa form" })
            );
            await loadBrickComputer(BRICK);
            const bar = new BrickComputerBar({ target, props: { brick } });
            piece = bar;
            await settle();
            expect(text()).toContain("Visa form · restarting the computer");
        });
    });
});
