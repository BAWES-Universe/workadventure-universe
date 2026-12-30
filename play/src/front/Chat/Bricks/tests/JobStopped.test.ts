import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What Stop stopped, named until dismissed (decision 49), and the status pill's Stop that asks once (decision 36). Orbit is a
 * stand-in whose answers each test controls.
 */
const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
}));
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: vi.fn() } }));

import { LL, setLocale } from "../../../../i18n/i18n-svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { brickComputerOf, loadBrickComputer } from "../Computer/BrickComputerStore";
import { endQuestion } from "../Computer/BrickComputer";
import BrickComputerBar from "../Computer/BrickComputerBar.svelte";
import ComputerGroup from "../Computer/ComputerGroup.svelte";
import ComputerEndAsk from "../Computer/ComputerEndAsk.svelte";
import ComputerJobsSheet from "../Computer/ComputerJobsSheet.svelte";
import { checkStopped, stopJobs } from "../Computer/EndComputerJobs";
import { screenShared } from "../Computer/JobOnScreen";
import { dismissStopped, forgetStoppedJobs, stoppedJobsStore, stoppedLine } from "../Computer/StoppedJobs";
import { STOPPED_BRICK_JOBS_KEY } from "../../../Connection/StoppedBrickJobsKey";

const BRICK = "7c1a0e9d-1111-4222-8333-123412341234";
const computer = (over: Record<string, unknown> = {}) => ({
    computer: {
        available: true,
        on: true,
        machine: "resting",
        job: null,
        queued: [],
        month: null,
        files: { bytes: 0, savedAt: null },
        ...over,
    },
});
const running = (id: string, title: string) => ({ id, title, status: "running", control: "brick" });
const inLine = (id: string, title: string) => ({ id, title, status: "queued", queuedFor: "turn", control: "brick" });
const one = computer({ machine: "working", job: running("j1", "Weekly report") });
const three = computer({
    machine: "working",
    job: running("j1", "Weekly report"),
    queued: [inLine("j2", "Price check"), inLine("j3", "Flight search")],
});

/** Orbit's answer about one job that has left the computer. */
const ending = (status: string, endedBy: string | null = null) => ({ job: { status, endedBy }, steps: [] });
const stoppedByMe = () => Promise.resolve(ending("stopped", "person"));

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

const line = (locale: "en-US" | "ar-SA" = "en-US") =>
    stoppedLine(get(LL), locale, get(stoppedJobsStore).get(BRICK), brickComputerOf(BRICK));

describe("what Stop stopped", () => {
    let target: HTMLElement;
    let piece: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
    });
    beforeEach(() => {
        setLocale("en-US");
        vi.clearAllMocks();
        game.getBrickComputerJobActivity.mockImplementation(stoppedByMe);
        screenShared.set(false);
        forgetStoppedJobs();
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        piece?.$destroy();
        piece = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    async function show(answer: unknown): Promise<void> {
        game.getBrickComputer.mockResolvedValue(answer);
        await loadBrickComputer(BRICK);
    }

    it("names one job, kept on the device until dismissed", async () => {
        await show(one);
        game.brickComputerAction.mockResolvedValue({ ...computer(), stopped: ["j1"], left: [] });
        expect(await stopJobs(BRICK, ["j1"])).toBe("stopped");
        expect(line()).toEqual({ kind: "stopped", line: "Stopped “Weekly report”. Its files are kept." });
        expect(localStorage.getItem(STOPPED_BRICK_JOBS_KEY)).toContain("Weekly report");
        dismissStopped(BRICK);
        expect(line()).toBeUndefined();
        expect(localStorage.getItem(STOPPED_BRICK_JOBS_KEY)).toBeNull();
    });

    it("names several jobs in one line, in Arabic too", async () => {
        await show(three);
        game.brickComputerAction.mockResolvedValue({ ...computer(), stopped: ["j1", "j2"], left: [] });
        await stopJobs(BRICK, ["j1", "j2"]);
        expect(line()?.line).toBe("Stopped “Weekly report” and “Price check”. Their files are kept.");
        setLocale("ar-SA");
        expect(line("ar-SA")?.line).toBe("تم إيقاف «Weekly report» و«Price check». الملفات محفوظة.");
    });

    it("does not call a job that had finished by itself stopped", async () => {
        await show(three);
        game.brickComputerAction.mockResolvedValue({ ...computer(), stopped: ["j2", "j3"], left: [] });
        await stopJobs(BRICK, ["j1", "j2", "j3"]);
        expect(line()?.line).toContain("Stopped “Price check” and “Flight search”.");
    });

    it("says what is still running when Stop only partly worked, then names what stopped", async () => {
        await show(three);
        game.brickComputerAction.mockRejectedValue(new Error("not ended"));
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: running("j3", "Flight search") }));
        expect(await stopJobs(BRICK, ["j1", "j2", "j3"])).toBe("going");
        expect(line()).toEqual({ kind: "partly", line: "Stopped 2 of 3. “Flight search” is still running." });
        piece = new BrickComputerBar({ target, props: { brick: { id: BRICK, name: "Brick" } } });
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain("Stopped 2 of 3.");
        expect(byId("brickComputerBarStop")).not.toBeNull();
        expect(byId("brickComputerBarStopped")).toBeNull();
        await show(computer());
        await settle();
        expect(byId("brickComputerBarStopped")?.textContent).toContain("Their files are kept.");
        byId("brickComputerBarStoppedDismiss")?.click();
        await settle();
        expect(byId("brickComputerBarStopped")).toBeNull();
    });

    it.each([
        ["finished by itself", () => Promise.resolve(ending("done"))],
        ["broke", () => Promise.resolve(ending("stopped", "error"))],
        ["Orbit does not say who ended", () => Promise.resolve(ending("stopped"))],
        ["cannot be asked about", () => Promise.reject(new Error("offline"))],
    ])("does not call a job that left the computer stopped when it %s", async (_, answer) => {
        await show(one);
        game.getBrickComputerJobActivity.mockImplementation(answer);
        // A Stop with no answer, and a read that no longer lists the job: after the refusal, and again on "Check again"
        game.brickComputerAction.mockRejectedValue(new Error("no answer"));
        game.getBrickComputer.mockResolvedValue(computer());
        expect(await stopJobs(BRICK, ["j1"])).toBe("stopped");
        expect(line()).toBeUndefined();
        expect(await checkStopped(BRICK, ["j1"])).toBe("stopped");
        expect(line()).toBeUndefined();
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledWith(BRICK, "j1");
    });

    it("keeps counting a job of that Stop that has since finished by itself", async () => {
        await show(three);
        game.brickComputerAction.mockRejectedValue(new Error("not ended"));
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: running("j2", "Price check"), queued: [inLine("j3", "Flight search")] })
        );
        await stopJobs(BRICK, ["j1", "j2", "j3"]);
        expect(line()?.line).toBe("Stopped 1 of 3. “Price check” and “Flight search” are still running.");
        await show(computer({ machine: "working", job: running("j3", "Flight search") }));
        expect(line()?.line).toBe("Stopped 1 of 3. “Flight search” is still running.");
    });

    it("counts only the latest Stop, and Stop again as part of it", async () => {
        await show(one);
        game.brickComputerAction.mockResolvedValue({ ...computer(), stopped: ["j1"], left: [] });
        await stopJobs(BRICK, ["j1"]);
        const more = computer({
            machine: "working",
            job: running("j2", "Price check"),
            queued: [inLine("j3", "Flight search"), inLine("j4", "Visa form")],
        });
        await show(more);
        game.brickComputerAction.mockRejectedValue(new Error("not ended"));
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: running("j3", "Flight search"), queued: [inLine("j4", "Visa form")] })
        );
        await stopJobs(BRICK, ["j2", "j3", "j4"]);
        expect(line()?.line).toBe("Stopped 1 of 3. “Flight search” and “Visa form” are still running.");
        // Stop again, for what is left: the same Stop
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: running("j4", "Visa form") }));
        await stopJobs(BRICK, ["j3", "j4"]);
        expect(line()?.line).toBe("Stopped 2 of 3. “Visa form” is still running.");
        await show(computer());
        expect(line()?.line).toContain("“Weekly report”, “Price check”, and “Flight search”");
    });

    it("names no job in the bar, the card or the stopped line while the screen is shared", async () => {
        await show(three);
        game.brickComputerAction.mockRejectedValue(new Error("not ended"));
        game.getBrickComputer.mockResolvedValue(
            computer({
                machine: "working",
                job: { ...running("j3", "Flight search"), stepLabel: "Searching flights", stepDone: 1, stepTotal: 4 },
            })
        );
        await stopJobs(BRICK, ["j1", "j2", "j3"]);
        screenShared.set(true);
        const brick = { id: BRICK, name: "Brick" };
        const bar = new BrickComputerBar({ target, props: { brick } });
        const card = new ComputerGroup({ target, props: { brick, open: true, onToggle: () => undefined } });
        piece = {
            $destroy: () => {
                bar.$destroy();
                card.$destroy();
            },
        };
        await settle();
        const named = /Flight search|Searching flights|Weekly report|Price check/;
        expect(target.textContent).toContain("Stopped 2 of 3. One job is still running.");
        expect(target.textContent).not.toMatch(named);
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: { ...running("j9", "Visa form"), stepDone: 1, stepTotal: 4 } })
        );
        await loadBrickComputer(BRICK);
        await settle();
        expect(byId("brickComputerBar")?.textContent).toContain("Working · step 1 of 4");
        expect(target.textContent).not.toContain("Visa form");
        await show(computer());
        await settle();
        expect(byId("brickComputerBarStopped")?.textContent).toContain("Stopped 2 jobs. Their files are kept.");
        expect(byId("brickComputerStopped")?.textContent).toContain("Stopped 2 jobs. Their files are kept.");
        expect(target.textContent).not.toMatch(named);
        screenShared.set(false);
        await settle();
        expect(byId("brickComputerStopped")?.textContent).toContain("Weekly report");
    });

    it("names no job in the card's list, the Stop all and Cancel questions or the jobs sheet while shared", async () => {
        const working = { ...running("j1", "Weekly report"), stepLabel: "Reading the weekly report" };
        await show(
            computer({
                machine: "working",
                job: working,
                queued: [
                    { ...inLine("j2", "Price check"), queuedFor: "paused", pausedBefore: true },
                    inLine("j3", "Flight search"),
                ],
            })
        );
        screenShared.set(true);
        const named = /Weekly report|weekly report|Price check|Flight search/;
        const brick = {
            id: BRICK,
            name: "Brick",
            description: "",
            characterTextureId: "brick-orange",
            enabled: true,
            isDefault: true,
            createdAt: "2026-11-11T10:00:00.000Z",
            hello: null,
        };
        const open = async (made: () => { $destroy: () => void }) => {
            piece?.$destroy();
            piece = made();
            await settle();
        };

        await open(() => new ComputerGroup({ target, props: { brick, open: true, onToggle: () => undefined } }));
        expect(target.querySelectorAll('[data-testid="computerJobOpen"]')).toHaveLength(2);
        expect(byId("computerJobRows")?.textContent).toContain("Your job");
        expect(target.textContent).not.toMatch(named);

        await open(() => new ComputerEndAsk({ target, props: { brick, what: { stop: true }, onDone: vi.fn() } }));
        expect(byId("computerEndAsk")?.textContent).toContain("Your job stops now.");
        expect(byId("computerEndAsk")?.textContent).toContain("Your job (paused) ends too.");
        expect(byId("computerEndAsk")?.textContent).toContain("Your job (waiting) ends too.");
        expect(target.textContent).not.toMatch(named);

        await open(() => new ComputerEndAsk({ target, props: { brick, what: { cancel: "j2" }, onDone: vi.fn() } }));
        expect(byId("computerEndAsk")?.textContent).toContain("Cancel “Your job”?");
        expect(target.textContent).not.toMatch(named);

        await open(() => new ComputerJobsSheet({ target, props: { brick, isOpen: true, close: () => undefined } }));
        expect(target.querySelectorAll('[data-testid="computerJobOpen"]')).toHaveLength(3);
        expect(target.textContent).not.toMatch(named);
        target.querySelector<HTMLElement>('[data-testid="computerJobOpen"]')?.click();
        await settle();
        expect(byId("computerJobActivity")?.textContent).toContain("Your job");
        expect(byId("computerJobActivity")?.textContent).not.toMatch(named);

        // Not shared any more: the titles are back
        screenShared.set(false);
        await settle();
        expect(byId("computerJobActivity")?.textContent).toContain("Weekly report");
    });

    it("records nothing when nothing stopped", async () => {
        await show(one);
        game.brickComputerAction.mockRejectedValue(new Error("no"));
        expect(await stopJobs(BRICK, ["j1"])).toBe("going");
        expect(line()).toBeUndefined();
    });

    it("asks once before the pill stops a single job, and names no job while the screen is shared", async () => {
        await show(one);
        expect(endQuestion(brickComputerOf(BRICK), { stop: true })).toBeNull();
        expect(endQuestion(brickComputerOf(BRICK), { stop: true, askOne: true })).toMatchObject({ kind: "stop" });
        const onDone = vi.fn();
        piece = new ComputerEndAsk({
            target,
            props: { brick: { id: BRICK, name: "Brick" }, what: { stop: true, askOne: true }, onDone },
        });
        await settle();
        expect(target.textContent).toContain("Stop “Weekly report”?");
        screenShared.set(true);
        await settle();
        expect(target.textContent).toContain("Stop this job?");
        expect(target.textContent).not.toContain("Weekly report");
        screenShared.set(false);
        expect(game.brickComputerAction).not.toHaveBeenCalled();
        game.brickComputerAction.mockResolvedValue({ ...computer(), stopped: ["j1"], left: [] });
        byId("computerEndAskEnd")?.click();
        await settle();
        expect(game.brickComputerAction).toHaveBeenCalledTimes(1);
        expect(onDone).toHaveBeenCalledWith(true);
    });
});
