import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stop inside the Watch dialog (game #2252). Tapping Stop used to leave an empty dialog with only Close, and the person could not tell whether the
 * computer had stopped. The dialog now says "Stopping…" while the request is out, closes by itself once the jobs are gone (however that is found
 * out), says what it knows when that cannot be confirmed and offers to check again, sends one Stop however often it is tapped, and gives the
 * keyboard back to the chat when it closes. Orbit is a stand-in whose answers each test controls.
 */
const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(brickId: string, action: string) => Promise<unknown>>(),
    screenTicketForBrick: vi.fn<(brickId: string, mode: string) => Promise<unknown>>(),
    screenSocketUrl: vi.fn<(ticket: string) => string | null>(),
    dismissBrickComputerNotice: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
const modals = vi.hoisted(() => new Set<{ $destroy: () => void }>());
/** How long a sheet stays on the page after it is closed, as it does while it fades out (0: gone at once). */
const leaving = vi.hoisted(() => ({ ms: 0 }));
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
                    const leave = () => {
                        made.$destroy();
                        host.remove();
                    };
                    if (leaving.ms > 0) setTimeout(leave, leaving.ms);
                    else leave();
                },
            },
        });
        modals.add(made);
    },
}));
const closeAllModals = () => {
    modals.forEach((modal) => modal.$destroy());
    modals.clear();
    document.querySelectorAll("[data-modal]").forEach((modal) => modal.remove());
};

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import arabic from "../../../../i18n/ar-SA/chat";
import BrickScreen from "../Computer/BrickScreen.svelte";
import BrickScreenHost from "../Computer/BrickScreenHost.svelte";
import { brickScreenStore, closeBrickScreen, openBrickScreen } from "../Computer/BrickScreenStore";
import { loadBrickComputer } from "../Computer/BrickComputerStore";
import { endAtOnce, stopJobs } from "../Computer/EndComputerJobs";
import { askToEnd } from "../Computer/OpenComputerJobs";
import ComputerJobsSheet from "../Computer/ComputerJobsSheet.svelte";
import ChatAroundBrickScreenHost from "./ChatAroundBrickScreenHost.fixture.svelte";

const BRICK = "5a1e0c9d-1111-4222-8333-123412341234";
const brick = { id: BRICK, name: "Taxi Brick" };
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
    title: "Airport taxi",
    status: "running",
    stepDone: 2,
    stepTotal: 5,
    stepLabel: "Opening the site",
    control: "brick",
    ...over,
});
const working = computer({ machine: "working", job: job() });
const two = computer({
    machine: "working",
    job: job(),
    queued: [{ id: "j2", title: "Hotel", status: "queued", queuedFor: "turn" }],
});
const resting = computer();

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

/** An Orbit answer the test holds back until it says so. */
function held() {
    let answer: (value: unknown) => void = () => undefined;
    let refuse: (reason: unknown) => void = () => undefined;
    const promise = new Promise((resolve, reject) => {
        answer = resolve;
        refuse = reject;
    });
    return { promise, answer, refuse };
}

describe("Stop inside the Watch dialog (#2252)", () => {
    let target: HTMLElement;
    let piece: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        leaving.ms = 0;
        closeBrickScreen();
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        // Svelte times a transition with now() (performance.now(): milliseconds since the test worker started) and compares it with the stamp that
        // requestAnimationFrame hands over, which jsdom counts from when its window was made. So a 200 ms outro really takes 200 ms plus however long the
        // worker had lived before this file started: about half a second on a quiet machine, over a second (the wait of waitFor) on a busy CI runner. That
        // was the red run. Hand over the same clock now() reads, so an outro lasts what it says.
        const frame = window.requestAnimationFrame.bind(window);
        vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) =>
            frame(() => callback(performance.now()))
        );
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        target.remove();
        closeAllModals();
        closeBrickScreen();
        vi.restoreAllMocks();
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const inSheet = (id: string) => document.querySelector<HTMLElement>(`[data-modal] [data-testid="${id}"]`);
    const words = (element: HTMLElement | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const sheetOpen = () => document.querySelector("[data-modal]") !== null;
    const stopRequests = () =>
        (game.brickComputerAction.mock.calls as unknown[][]).filter((call) => call[1] === "stop");

    async function openScreen(read: unknown) {
        game.getBrickComputer.mockResolvedValue(read);
        await loadBrickComputer(BRICK);
        const onClose = vi.fn();
        piece = new BrickScreen({ target, props: { brick, onClose } });
        await settle();
        return onClose;
    }

    describe("one job", () => {
        it("closes at once when Orbit answers at once, with nothing extra to dismiss", async () => {
            const onClose = await openScreen(working);
            game.brickComputerAction.mockResolvedValue(resting);
            byId("brickScreenStop")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(1);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
        });

        it("says Stopping… while Orbit is slow, keeps the screen, and sends one Stop however often it is tapped", async () => {
            const onClose = await openScreen(working);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            byId("brickScreenStop")?.click();
            byId("brickScreenStop")?.click();
            await settle();
            expect(words(byId("brickScreenStop"))).toBe("Stopping…");
            expect((byId("brickScreenStop") as HTMLButtonElement).disabled).toBe(true);
            expect(stopRequests()).toHaveLength(1);
            expect(onClose).not.toHaveBeenCalled();
            slow.answer(resting);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(stopRequests()).toHaveLength(1);
        });

        it("never goes blank when the job ends under a slow Stop: the screen closes on the read that finds it gone, and the late answer closes nothing twice", async () => {
            const onClose = await openScreen(working);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            // The computer is read meanwhile (the page reads it every few seconds) and the job has ended: stopping is confirmed
            game.getBrickComputer.mockResolvedValue(resting);
            await loadBrickComputer(BRICK);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            slow.answer(resting);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(stopRequests()).toHaveLength(1);
        });

        it("ignores a check that was started for an earlier Stop once a newer Stop has begun (CodeRabbit)", async () => {
            const onClose = await openScreen(working);
            // The first Stop fails and the computer cannot be read: the screen says it could not confirm
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            byId("brickScreenStop")?.click();
            await settle();
            expect(byId("brickScreenStopTrouble")).not.toBeNull();
            // Check again is on its way (its read is held) when the page reads two jobs and the person stops again
            const check = held();
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockReturnValueOnce(check.promise);
            byId("brickScreenStopCheck")?.click();
            await settle();
            game.getBrickComputer.mockResolvedValue(two);
            await loadBrickComputer(BRICK);
            await settle();
            byId("brickScreenStop")?.click();
            await settle();
            expect(words(inSheet("computerEndAsk"))).toContain("Stop all 2 jobs?");
            // The old check now answers: the first job is gone, the second still runs. It must not close the screen for the newer Stop
            check.answer(computer({ machine: "working", job: job({ id: "j2", title: "Hotel" }) }));
            await settle();
            expect(onClose).not.toHaveBeenCalled();
        });

        it("closes on a read where the named job is gone while another job runs now, and sends no Stop for the other (GPT code read)", async () => {
            const onClose = await openScreen(working);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            game.getBrickComputer.mockResolvedValue(
                computer({ machine: "working", job: job({ id: "j9", title: "Flights" }) })
            );
            await loadBrickComputer(BRICK);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(stopRequests()).toHaveLength(1);
            expect(stopRequests()[0]?.[4]).toEqual(["j1"]);
            // A request left out would be joined by the next test's Stop of the same job
            slow.answer(resting);
            await settle();
        });

        it("keeps the screen and says what it knows when Orbit refuses and the job still runs, and a new Stop is a new request", async () => {
            const onClose = await openScreen(working);
            game.brickComputerAction.mockRejectedValue(new Error("nope"));
            byId("brickScreenStop")?.click();
            await settle();
            expect(onClose).not.toHaveBeenCalled();
            const trouble = words(byId("brickScreenStopTrouble"));
            expect(trouble).toContain("It's still running");
            expect(trouble).toContain("The stop didn't go through.");
            expect(words(byId("brickScreenStopCheck"))).toBe("Check again");
            expect(words(byId("brickScreenStop"))).toBe("Stop again");
            expect((byId("brickScreenStop") as HTMLButtonElement).disabled).toBe(false);
            game.brickComputerAction.mockResolvedValue(resting);
            byId("brickScreenStop")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(2);
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it("closes when a failed answer is followed by a read that shows the job gone: it did stop", async () => {
            const onClose = await openScreen(working);
            game.brickComputerAction.mockRejectedValue(new Error("the answer was lost"));
            game.getBrickComputer.mockResolvedValue(resting);
            byId("brickScreenStop")?.click();
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(byId("brickScreenStopTrouble")).toBeNull();
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("tells the person as a notice when the screen was left before the Stop could not be confirmed (CodeRabbit)", async () => {
            await openScreen(working);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            piece?.$destroy();
            piece = undefined;
            slow.refuse(new Error("nope"));
            await settle();
            expect(game.warn).toHaveBeenCalledWith("It's still running");
        });

        it("says nothing when the Stop comes to nothing after Watch already confirmed and closed (CodeRabbit, release #2240)", async () => {
            const onClose = await openScreen(working);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            // A read finds the job gone while the Stop is pending: Watch confirmed it and closed, and the host takes it away
            game.getBrickComputer.mockResolvedValue(resting);
            await loadBrickComputer(BRICK);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            piece?.$destroy();
            piece = undefined;
            // The pending Stop then fails and the reads that follow fail too
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            slow.refuse(new Error("late"));
            await settle();
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("says it could not confirm when neither Orbit nor the read answers, and Check again finds the job gone", async () => {
            const onClose = await openScreen(working);
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            byId("brickScreenStop")?.click();
            await settle();
            expect(onClose).not.toHaveBeenCalled();
            expect(words(byId("brickScreenStopTrouble"))).toContain("Couldn't confirm it stopped");
            expect(words(byId("brickScreenStopTrouble"))).toContain("may still be working");
            // The line is back, and the computer has stopped
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockResolvedValue(resting);
            byId("brickScreenStopCheck")?.click();
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(stopRequests()).toHaveLength(1);
        });

        it("Check again that still finds the job says so and sends no Stop", async () => {
            await openScreen(working);
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            byId("brickScreenStop")?.click();
            await settle();
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockResolvedValue(working);
            byId("brickScreenStopCheck")?.click();
            await settle();
            expect(words(byId("brickScreenStopTrouble"))).toContain("It's still running");
            expect(stopRequests()).toHaveLength(1);
        });

        it("a Stop from the bar or the page that cannot be confirmed tells the person as a notice", async () => {
            const { askToEnd } = await import("../Computer/OpenComputerJobs");
            game.getBrickComputer.mockResolvedValue(working);
            await loadBrickComputer(BRICK);
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            const outcome = await askToEnd(brick, { stop: true });
            expect(outcome).toBe("not-ended");
            expect(game.warn).toHaveBeenCalledWith("It's still running");
        });
    });

    describe("what a Stop that was not accepted came to (CodeRabbit, release #2240)", () => {
        beforeEach(() => {
            game.getBrickComputer.mockReset();
        });
        const sooner = <T>(promise: Promise<T>) =>
            Promise.race([
                promise,
                new Promise<"waited">((resolve) => {
                    setTimeout(() => resolve("waited"), 150);
                }),
            ]);

        it("judges the read that followed a thrown Stop, and does not read the computer again", async () => {
            const second = held();
            game.brickComputerAction.mockRejectedValue(new Error("the answer was lost"));
            game.getBrickComputer.mockResolvedValueOnce(working).mockReturnValue(second.promise);
            const result = stopJobs(BRICK, ["j1"]);
            expect(await sooner(result)).toBe("going");
            expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
            second.answer(working);
            await result;
        });

        it("says stopped from that first read when the job is gone", async () => {
            const second = held();
            game.brickComputerAction.mockRejectedValue(new Error("the answer was lost"));
            game.getBrickComputer.mockResolvedValueOnce(resting).mockReturnValue(second.promise);
            const result = stopJobs(BRICK, ["j1"]);
            expect(await sooner(result)).toBe("stopped");
            second.answer(resting);
            await result;
        });

        it("reads once more only when the first read failed, and says unknown when none succeeded", async () => {
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(resting);
            expect(await stopJobs(BRICK, ["j1"])).toBe("stopped");
            expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            expect(await stopJobs(BRICK, ["j1"])).toBe("unknown");
        });

        it("reads once when Orbit refused with an answer that holds no computer, because no read followed it", async () => {
            game.brickComputerAction.mockResolvedValue({ nonsense: true });
            game.getBrickComputer.mockResolvedValue(working);
            expect(await stopJobs(BRICK, ["j1"])).toBe("going");
            expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        });
    });

    describe("a Stop with nothing on screen to stop (CodeRabbit, release #2240)", () => {
        it("sends nothing and is not reported as ended or as failed", async () => {
            game.getBrickComputer.mockResolvedValue(resting);
            await loadBrickComputer(BRICK);
            const onEnded = vi.fn();
            const onNotEnded = vi.fn();
            const outcome = await askToEnd(brick, { stop: true }, onEnded, onNotEnded);
            expect(outcome).toBe("not-ended");
            expect(onEnded).not.toHaveBeenCalled();
            expect(onNotEnded).not.toHaveBeenCalled();
            expect(stopRequests()).toHaveLength(0);
            expect(game.warn).not.toHaveBeenCalled();
            expect(await endAtOnce(brick, { stop: true })).toBe(false);
        });
    });

    it("a Stop for other jobs is its own request and never inherits the answer of one already out (opus read M2)", async () => {
        game.getBrickComputer.mockResolvedValue(two);
        await loadBrickComputer(BRICK);
        const first = held();
        game.brickComputerAction.mockReturnValueOnce(first.promise);
        const one = stopJobs(BRICK, ["j1"]);
        // The same jobs again join it; a new job set (the hotel began since) does not
        void stopJobs(BRICK, ["j1"]);
        game.brickComputerAction.mockResolvedValueOnce(resting);
        const both = stopJobs(BRICK, ["j2", "j1"]);
        await settle();
        expect(stopRequests()).toHaveLength(2);
        expect(stopRequests()[1]?.[4]).toEqual(["j2", "j1"]);
        first.answer(resting);
        expect(await one).toBe("stopped");
        expect(await both).toBe("stopped");
    });

    describe("several jobs (the question sheet over the dialog)", () => {
        async function openAsked() {
            const onClose = await openScreen(two);
            byId("brickScreenStop")?.click();
            await settle();
            expect(words(inSheet("computerEndAsk"))).toContain("Stop all 2 jobs?");
            return onClose;
        }

        it("closes the sheet and the dialog together when Orbit answers at once, leaving nothing behind", async () => {
            const onClose = await openAsked();
            game.brickComputerAction.mockResolvedValue(resting);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(1);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
        });

        it("says Stopping… in the sheet while Orbit is slow, instead of going blank, and sends one Stop on a double tap", async () => {
            const onClose = await openAsked();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(words(inSheet("computerEndAskWorking"))).toBe("Stopping…");
            expect(words(inSheet("computerEndAsk"))).toContain("Taxi Brick's computer is stopping.");
            expect(stopRequests()).toHaveLength(1);
            expect(onClose).not.toHaveBeenCalled();
            slow.answer(resting);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
        });

        it("keeps saying Stopping… when the page reads the jobs as gone before the answer, then closes: completion racing Stop", async () => {
            const onClose = await openAsked();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            game.getBrickComputer.mockResolvedValue(resting);
            await loadBrickComputer(BRICK);
            await settle();
            // The jobs are gone, which is the confirmation: the sheet and the dialog close without waiting for Orbit's answer
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
            slow.answer(resting);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("keeps a message and Check again in the sheet when the Stop fails, and Stop again sends a new request", async () => {
            const onClose = await openAsked();
            game.brickComputerAction.mockRejectedValue(new Error("nope"));
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(words(inSheet("computerEndAskTrouble"))).toBe("It's still running");
            expect(words(inSheet("computerEndAsk"))).toContain("Check again, or stop it again.");
            expect(onClose).not.toHaveBeenCalled();
            expect(sheetOpen()).toBe(true);
            game.brickComputerAction.mockResolvedValue(resting);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(2);
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
        });

        it("Check again in the sheet closes everything when the computer has stopped", async () => {
            const onClose = await openAsked();
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(words(inSheet("computerEndAskTrouble"))).toBe("Couldn't confirm it stopped");
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockResolvedValue(resting);
            inSheet("computerEndAskCheck")?.click();
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
            expect(stopRequests()).toHaveLength(1);
        });

        it("puts the keyboard on Check again when the Stop could not be confirmed (CodeRabbit)", async () => {
            await openAsked();
            game.brickComputerAction.mockRejectedValue(new Error("nope"));
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(document.activeElement).toBe(inSheet("computerEndAskCheck"));
        });

        it("closes on a read where none of the named jobs is left, even though new jobs ask their own question (GPT code read)", async () => {
            const onClose = await openAsked();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            // The two jobs the person named are gone; two new ones began meanwhile
            game.getBrickComputer.mockResolvedValue(
                computer({
                    machine: "working",
                    job: job({ id: "j3", title: "Flights" }),
                    queued: [{ id: "j4", title: "Car", status: "queued", queuedFor: "turn" }],
                })
            );
            await loadBrickComputer(BRICK);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(sheetOpen()).toBe(false);
            // Only the two named jobs were ever asked to stop
            expect(stopRequests()).toHaveLength(1);
            expect(stopRequests()[0]?.[4]).toEqual(["j1", "j2"]);
            slow.answer(resting);
            await settle();
            expect(stopRequests()).toHaveLength(1);
        });

        it("never closes as stopped while a named job still runs: one of two ends by itself and Orbit refuses the Stop (opus read M1)", async () => {
            const onClose = await openAsked();
            game.brickComputerAction.mockRejectedValue(new Error("nope"));
            // The first job ended by itself meanwhile: the fresh read shows only the hotel, which still runs
            game.getBrickComputer.mockResolvedValue(
                computer({ machine: "working", job: job({ id: "j2", title: "Hotel" }) })
            );
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(onClose).not.toHaveBeenCalled();
            expect(sheetOpen()).toBe(true);
            expect(words(inSheet("computerEndAskTrouble"))).toBe("It's still running");
            // Stop again names only the job that is still there
            game.brickComputerAction.mockResolvedValue(resting);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(2);
            expect(stopRequests()[1]?.[4]).toEqual(["j2"]);
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it("ignores a Check again made from a sheet that was dismissed once a newer Stop has begun (CodeRabbit)", async () => {
            const onClose = await openAsked();
            game.brickComputerAction.mockRejectedValue(new Error("offline"));
            game.getBrickComputer.mockRejectedValue(new Error("offline"));
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(words(inSheet("computerEndAskTrouble"))).toBe("Couldn't confirm it stopped");
            // Check again is on its way (its read is held) when the sheet is dismissed
            const check = held();
            game.getBrickComputer.mockReset();
            game.getBrickComputer.mockReturnValueOnce(check.promise);
            inSheet("computerEndAskCheck")?.click();
            await settle();
            inSheet("computerJobsSheetClose")?.click();
            await settle();
            expect(sheetOpen()).toBe(false);
            // The page reads one other job running, and the person stops that one: a new Stop, a new request
            const third = computer({ machine: "working", job: job({ id: "j3", title: "Taxi" }) });
            game.getBrickComputer.mockResolvedValue(third);
            await loadBrickComputer(BRICK);
            await settle();
            const slow = held();
            game.brickComputerAction.mockReset();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("brickScreenStop")?.click();
            await settle();
            expect(stopRequests()).toHaveLength(1);
            // The old check now answers: the first two jobs are gone. That is not the answer to the newer Stop
            check.answer(third);
            await settle();
            expect(onClose).not.toHaveBeenCalled();
            expect(words(byId("brickScreenStop"))).toBe("Stopping…");
            slow.answer(resting);
            await settle();
            expect(onClose).toHaveBeenCalledTimes(1);
        });

        it("a late Stop answer closes nothing while another question covers the sheet, and closes the sheet when it is shown again (CodeRabbit, release #2240)", async () => {
            game.getBrickComputer.mockResolvedValue(two);
            await loadBrickComputer(BRICK);
            const close = vi.fn();
            const onEnded = vi.fn();
            const sheet = new ComputerJobsSheet({
                target,
                props: { isOpen: true, brick, start: { face: "ask", what: { stop: true } }, onEnded, close },
            });
            piece = sheet;
            await settle();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("computerEndAskEnd")?.click();
            await settle();
            // A question opens above it (the sheet is not the open one any more), and then the Stop is answered
            sheet.$set({ isOpen: false });
            await settle();
            slow.answer(resting);
            await settle();
            expect(onEnded).toHaveBeenCalledTimes(1);
            expect(close).not.toHaveBeenCalled();
            sheet.$set({ isOpen: true });
            await settle();
            expect(close).toHaveBeenCalledTimes(1);
        });

        it("closes a covered sheet once when it is shown again after its question ended and was drawn again (CodeRabbit on #2267)", async () => {
            game.getBrickComputer.mockResolvedValue(two);
            await loadBrickComputer(BRICK);
            const close = vi.fn();
            const sheet = new ComputerJobsSheet({
                target,
                props: { isOpen: true, brick, start: { face: "ask", what: { stop: true } }, close },
            });
            piece = sheet;
            await settle();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            byId("computerEndAskEnd")?.click();
            await settle();
            // Another modal covers it for longer than its outro, so the question under it is destroyed
            sheet.$set({ isOpen: false });
            await vi.waitFor(() => expect(document.querySelector('[data-testid="computerJobsSheet"]')).toBeNull());
            // The Stop is answered meanwhile: the sheet waits to be the open one
            slow.answer(resting);
            await settle();
            expect(close).not.toHaveBeenCalled();
            sheet.$set({ isOpen: true });
            await settle();
            expect(close).toHaveBeenCalledTimes(1);
        });

        it("keeps the keyboard inside the sheet while it says Stopping… (the tapped button is gone) (opus read Low)", async () => {
            await openAsked();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(document.activeElement).toBe(inSheet("computerEndAskWorking"));
            slow.answer(resting);
            await settle();
        });

        it("tells the person as a notice when the sheet was closed and the Stop then could not be confirmed", async () => {
            await openAsked();
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.click();
            await settle();
            inSheet("computerJobsSheetClose")?.click();
            await settle();
            expect(sheetOpen()).toBe(false);
            slow.refuse(new Error("nope"));
            await settle();
            expect(game.warn).toHaveBeenCalledWith("It's still running");
        });
    });

    describe("Watch on a phone fills the window, with Expand and Restore (#2172)", () => {
        it("has Arabic words for Expand and Restore", () => {
            const ar = (arabic as unknown as { brick: { computer: Record<string, string> } }).brick.computer;
            for (const key of ["screenExpand", "screenRestore"])
                expect([key, /[\u0600-\u06FF]/.test(ar[key] ?? "")]).toEqual([key, true]);
        });

        let chat: HTMLElement;
        const width = (px: number) => {
            Object.defineProperty(document.documentElement, "clientWidth", { value: px, configurable: true });
            window.dispatchEvent(new Event("resize"));
        };
        const frame = () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, 40);
            });
        const host = () => document.querySelector<HTMLElement>('[data-testid="brickScreenHost"]');
        const toggle = () => document.querySelector<HTMLElement>('[data-testid="brickScreenExpand"]');
        const chatBox = (w: number) =>
            vi.spyOn(chat, "getBoundingClientRect").mockReturnValue({
                width: w,
                left: 0,
                right: w,
                top: 0,
                bottom: 600,
                height: 600,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            } as DOMRect);
        async function openAt(px: number, chatWidth: number) {
            game.getBrickComputer.mockResolvedValue(working);
            await loadBrickComputer(BRICK);
            chatBox(chatWidth);
            width(px);
            piece = new BrickScreenHost({ target });
            await settle();
            openBrickScreen(brick);
            await frame();
            await settle();
        }
        beforeEach(() => {
            chat = document.createElement("section");
            chat.id = "chat";
            document.body.appendChild(chat);
            chat.appendChild(target);
        });
        afterEach(() => {
            chat.remove();
            Reflect.deleteProperty(document.documentElement, "clientWidth");
        });

        it("opens at the page's top level, covering the whole window, however narrow the chat panel is", async () => {
            // 390 wide phone, chat panel two thirds of it (the picture on #2172)
            await openAt(390, 260);
            expect(host()?.parentElement).toBe(document.body);
            expect(host()?.classList.contains("full")).toBe(true);
            expect(host()?.classList.contains("over")).toBe(false);
            expect(words(toggle())).toBe("");
            expect(toggle()?.getAttribute("aria-label")).toBe("Restore");
        });

        it("Restore draws the same Watch inside the chat panel again, Expand fills the window again, and the keyboard stays on the button", async () => {
            await openAt(390, 260);
            const before = host();
            toggle()?.focus();
            toggle()?.click();
            await settle();
            expect(host()).toBe(before);
            expect(host()?.classList.contains("over")).toBe(true);
            expect(host()?.classList.contains("full")).toBe(false);
            expect(chat.contains(host())).toBe(true);
            expect(toggle()?.getAttribute("aria-label")).toBe("Expand");
            expect(document.activeElement).toBe(toggle());
            toggle()?.click();
            await settle();
            expect(host()).toBe(before);
            expect(host()?.classList.contains("full")).toBe(true);
            expect(host()?.parentElement).toBe(document.body);
            expect(toggle()?.getAttribute("aria-label")).toBe("Restore");
            expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(1);
        });

        it("a Watch opened after Restore fills the window again, and Restore sends no request to the computer", async () => {
            await openAt(390, 260);
            toggle()?.click();
            await settle();
            expect(game.brickComputerAction).not.toHaveBeenCalled();
            closeBrickScreen();
            await settle();
            openBrickScreen(brick);
            await settle();
            expect(host()?.classList.contains("full")).toBe(true);
        });

        it("a stop that is on its way is not lost by Restore", async () => {
            await openAt(390, 260);
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            document.querySelector<HTMLElement>('[data-testid="brickScreenStop"]')?.click();
            await settle();
            toggle()?.click();
            await settle();
            slow.answer(resting);
            await settle();
            expect(stopRequests()).toHaveLength(1);
            expect(get(brickScreenStore)).toBeUndefined();
        });

        it("has no Expand or Restore beside the chat on a wide window, nor over a chat that takes a wide window", async () => {
            await openAt(1400, 360);
            expect(host()?.classList.contains("beside")).toBe(true);
            expect(toggle()).toBeNull();
            closeBrickScreen();
            await settle();
            chatBox(1000);
            window.dispatchEvent(new Event("resize"));
            await frame();
            openBrickScreen(brick);
            await settle();
            expect(host()?.classList.contains("over")).toBe(true);
            expect(toggle()).toBeNull();
        });

        it("follows a turn of the phone: a wide window puts it beside the chat, and back full width", async () => {
            await openAt(390, 260);
            const before = host();
            width(1200);
            await frame();
            await settle();
            expect(host()?.classList.contains("beside")).toBe(true);
            expect(toggle()).toBeNull();
            width(390);
            await frame();
            await settle();
            expect(host()).toBe(before);
            expect(host()?.classList.contains("full")).toBe(true);
        });
    });

    describe("the keyboard goes back to the chat when the dialog closes", () => {
        let chat: HTMLElement;
        let opener: HTMLButtonElement;
        beforeEach(() => {
            chat = document.createElement("section");
            chat.id = "chat";
            opener = document.createElement("button");
            opener.textContent = "Watch";
            chat.appendChild(opener);
            document.body.appendChild(chat);
        });
        afterEach(() => {
            chat.remove();
        });

        it("to the button that opened it when that is still there", async () => {
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            expect(get(brickScreenStore)?.id).toBe(BRICK);
            closeBrickScreen();
            await settle();
            expect(document.activeElement).toBe(opener);
        });

        it("to the chat itself when that button is gone (the job ended, and so did Watch)", async () => {
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            opener.remove();
            closeBrickScreen();
            await settle();
            expect(document.activeElement).toBe(chat);
        });

        it("after a keyboard Stop all closes Watch and the question over it, even though the question still held the keyboard while it faded out (CodeRabbit, release #2240)", async () => {
            leaving.ms = 120;
            game.getBrickComputer.mockResolvedValue(two);
            await loadBrickComputer(BRICK);
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            const stop = document.querySelector<HTMLElement>('[data-testid="brickScreenStop"]');
            stop?.focus();
            stop?.click();
            await settle();
            expect(words(inSheet("computerEndAsk"))).toContain("Stop all 2 jobs?");
            const slow = held();
            game.brickComputerAction.mockReturnValue(slow.promise);
            inSheet("computerEndAskEnd")?.focus();
            inSheet("computerEndAskEnd")?.click();
            await settle();
            expect(document.activeElement).toBe(inSheet("computerEndAskWorking"));
            slow.answer(resting);
            await settle();
            // The sheet leaves after its outro and the keyboard is given back when it has: wait for that, not for a fixed time
            await vi.waitFor(() => {
                expect(get(brickScreenStore)).toBeUndefined();
                expect(sheetOpen()).toBe(false);
                expect(document.activeElement).toBe(opener);
            });
        });

        it("moves nothing when the host itself goes right after Watch closed (Opus read, I1)", async () => {
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            const inside = document.querySelector<HTMLElement>('[data-testid="brickScreenHost"] button');
            inside?.focus();
            closeBrickScreen();
            // The host has seen Watch close (the keyboard is to be given back on the next tick) when the chat closes around it
            await Promise.resolve();
            piece.$destroy();
            piece = undefined;
            await settle();
            expect(document.activeElement).not.toBe(opener);
            expect(document.activeElement).not.toBe(chat);
        });

        it("from a control inside Watch itself, not only when nothing held it", async () => {
            game.getBrickComputer.mockResolvedValue(working);
            await loadBrickComputer(BRICK);
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            const inside = document.querySelector<HTMLElement>('[data-testid="brickScreenHost"] button');
            expect(inside).not.toBeNull();
            inside?.focus();
            expect(document.activeElement).toBe(inside);
            closeBrickScreen();
            await settle();
            expect(document.querySelector('[data-testid="brickScreenHost"]')).toBeNull();
            expect(document.activeElement).toBe(opener);
        });

        describe("when the window is resized across the beside-the-chat width under a slow Stop", () => {
            const width = (px: number) => {
                Object.defineProperty(document.documentElement, "clientWidth", { value: px, configurable: true });
                window.dispatchEvent(new Event("resize"));
            };
            const frame = () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 40);
                });
            beforeEach(() => {
                vi.spyOn(chat, "getBoundingClientRect").mockReturnValue({
                    width: 360,
                    left: 0,
                    right: 360,
                    top: 0,
                    bottom: 600,
                    height: 600,
                    x: 0,
                    y: 0,
                    toJSON: () => ({}),
                } as DOMRect);
            });
            afterEach(() => {
                Reflect.deleteProperty(document.documentElement, "clientWidth");
            });

            async function startSlowStop() {
                game.getBrickComputer.mockResolvedValue(working);
                await loadBrickComputer(BRICK);
                width(600);
                piece = new BrickScreenHost({ target });
                await settle();
                opener.focus();
                openBrickScreen(brick);
                await settle();
                const slow = held();
                game.brickComputerAction.mockReturnValue(slow.promise);
                document.querySelector<HTMLElement>('[data-testid="brickScreenStop"]')?.click();
                await settle();
                return slow;
            }

            it("keeps the same Watch, so the answer still closes it, with one request and the keyboard back in the chat", async () => {
                const slow = await startSlowStop();
                const before = document.querySelector('[data-testid="brickScreenHost"]');
                expect(before?.classList.contains("full")).toBe(true);
                width(1400);
                await frame();
                await settle();
                const beside = document.querySelector('[data-testid="brickScreenHost"]');
                expect(beside?.classList.contains("beside")).toBe(true);
                expect(beside).toBe(before);
                expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(1);
                expect(words(beside?.querySelector('[data-testid="brickScreenStop"]') as HTMLElement)).toBe(
                    "Stopping…"
                );
                slow.answer(resting);
                await settle();
                expect(stopRequests()).toHaveLength(1);
                expect(get(brickScreenStore)).toBeUndefined();
                expect(document.querySelector('[data-testid="brickScreenHost"]')).toBeNull();
                expect(document.activeElement).toBe(opener);
            });

            it("closes on a read that finds the jobs gone after the layout changed back", async () => {
                const slow = await startSlowStop();
                width(1400);
                await frame();
                width(600);
                await frame();
                await settle();
                expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(1);
                game.getBrickComputer.mockResolvedValue(resting);
                await loadBrickComputer(BRICK);
                await settle();
                expect(get(brickScreenStore)).toBeUndefined();
                expect(stopRequests()).toHaveLength(1);
                slow.answer(resting);
                await settle();
            });

            it("leaves no window behind when the chat closes around Watch while it sits beside the chat", async () => {
                game.getBrickComputer.mockResolvedValue(working);
                await loadBrickComputer(BRICK);
                width(1400);
                const around = new ChatAroundBrickScreenHost({ target, props: { open: true } });
                piece = around;
                await settle();
                openBrickScreen(brick);
                await frame();
                await settle();
                expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(1);
                expect(document.querySelector('[data-testid="brickScreenHost"]')?.parentElement).toBe(document.body);
                around.$set({ open: false });
                await settle();
                expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(0);
                // Opening the chat again shows one window, not two
                around.$set({ open: true });
                await settle();
                await frame();
                await settle();
                expect(document.querySelectorAll('[data-testid="brickScreenHost"]')).toHaveLength(1);
            });

            it("keeps the keyboard on the control that had it when the window moves beside the chat", async () => {
                game.getBrickComputer.mockResolvedValue(working);
                await loadBrickComputer(BRICK);
                width(600);
                piece = new BrickScreenHost({ target });
                await settle();
                openBrickScreen(brick);
                await settle();
                const stop = document.querySelector<HTMLElement>('[data-testid="brickScreenStop"]');
                stop?.focus();
                expect(document.activeElement).toBe(stop);
                width(1400);
                await frame();
                await settle();
                expect(document.querySelector('[data-testid="brickScreenHost"]')?.classList.contains("beside")).toBe(
                    true
                );
                expect(document.activeElement).toBe(stop);
            });

            it("still ignores the old result when the person closed Watch and opened it again", async () => {
                const slow = await startSlowStop();
                closeBrickScreen();
                await settle();
                openBrickScreen(brick);
                await settle();
                slow.answer(resting);
                await settle();
                expect(get(brickScreenStore)?.id).toBe(BRICK);
                expect(document.querySelector('[data-testid="brickScreenHost"]')).not.toBeNull();
            });
        });

        it("takes nothing from a person who has already put the keyboard somewhere else", async () => {
            piece = new BrickScreenHost({ target });
            await settle();
            opener.focus();
            openBrickScreen(brick);
            await settle();
            const elsewhere = document.createElement("input");
            document.body.appendChild(elsewhere);
            elsewhere.focus();
            closeBrickScreen();
            await settle();
            expect(document.activeElement).toBe(elsewhere);
            elsewhere.remove();
        });
    });
});
