import type { writable } from "svelte/store";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Following the person's own Bricks wherever they are (decision 36): which computers are read, and how an end is noticed. */
const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    getBrickComputerJobActivity: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
}));
const stores = vi.hoisted(() => ({} as { connected: unknown; bricks: unknown; load: () => Promise<void> }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../Stores/MenuStore", async () => {
    const { writable: make } = await import("svelte/store");
    const userIsConnected = make(true);
    stores.connected = userIsConnected;
    return { userIsConnected };
});
vi.mock("../MyBricksStore", async () => {
    const { writable: make } = await import("svelte/store");
    const myBricksStore = make<{ id: string; name: string }[] | undefined>(undefined);
    stores.bricks = myBricksStore;
    return { myBricksStore, loadMyBricks: () => Promise.resolve() };
});

import { END_SHOWN_MS, holdEnding, jobEndedStore, watchMyBrickJobs } from "../Computer/JobWatch";

const computer = (on: boolean, job: unknown = null) => ({
    computer: { available: true, on, machine: job ? "working" : "resting", job, queued: [] },
});
const job = { id: "j1", title: "Visa form", status: "running", control: "brick" };
const bricks = (...ids: string[]) =>
    (stores.bricks as ReturnType<typeof writable>).set(ids.map((id) => ({ id, name: id })));

describe("watching your Bricks' jobs", () => {
    let stop: (() => void) | undefined;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
    });
    afterEach(() => {
        stop?.();
        stop = undefined;
        vi.useRealTimers();
    });

    it("reads a computer that is off once, and keeps reading one that is on", async () => {
        game.getBrickComputer.mockImplementation((id) => Promise.resolve(computer(id === "on-brick")));
        stop = watchMyBrickJobs();
        bricks("off-brick", "on-brick");
        await vi.advanceTimersByTimeAsync(60_000);
        const reads = (id: string) => game.getBrickComputer.mock.calls.filter(([brick]) => brick === id).length;
        expect(reads("off-brick")).toBe(1);
        expect(reads("on-brick")).toBeGreaterThan(2);
    });

    it("says Done for a moment when a job that ran is over", async () => {
        game.getBrickComputer.mockResolvedValue(computer(true, job));
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { status: "done", endedBy: null }, steps: [] });
        stop = watchMyBrickJobs();
        bricks("done-brick");
        await vi.advanceTimersByTimeAsync(100);
        game.getBrickComputer.mockResolvedValue(computer(true));
        await vi.advanceTimersByTimeAsync(20_000);
        expect(get(jobEndedStore)).toEqual({ brickId: "done-brick", jobId: "j1", title: "Visa form", how: "done" });
        await vi.advanceTimersByTimeAsync(END_SHOWN_MS);
        expect(get(jobEndedStore)).toBeUndefined();
    });

    it("says nothing about a job that is only paused", async () => {
        game.getBrickComputer.mockResolvedValue(computer(true, job));
        stop = watchMyBrickJobs();
        bricks("paused-brick");
        await vi.advanceTimersByTimeAsync(100);
        game.getBrickComputer.mockResolvedValue({
            computer: {
                available: true,
                on: true,
                machine: "resting",
                job: null,
                queued: [{ ...job, status: "queued", queuedFor: "paused" }],
            },
        });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(game.getBrickComputerJobActivity).not.toHaveBeenCalled();
    });

    it("shows two endings that come close together one after the other", async () => {
        game.getBrickComputer.mockResolvedValue(computer(true, job));
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { status: "done", endedBy: null }, steps: [] });
        stop = watchMyBrickJobs();
        bricks("first-brick", "second-brick");
        await vi.advanceTimersByTimeAsync(100);
        game.getBrickComputer.mockResolvedValue(computer(true));
        await vi.advanceTimersByTimeAsync(20_000 - 100);
        await vi.advanceTimersByTimeAsync(100);
        expect(get(jobEndedStore)?.brickId).toBe("first-brick");
        await vi.advanceTimersByTimeAsync(END_SHOWN_MS);
        expect(get(jobEndedStore)?.brickId).toBe("second-brick");
        await vi.advanceTimersByTimeAsync(END_SHOWN_MS);
        expect(get(jobEndedStore)).toBeUndefined();
    });

    it("stops an ending's time while it is held off the pill, with another waiting behind it", async () => {
        game.getBrickComputer.mockResolvedValue(computer(true, job));
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { status: "done", endedBy: null }, steps: [] });
        stop = watchMyBrickJobs();
        bricks("held-first", "held-second");
        await vi.advanceTimersByTimeAsync(100);
        holdEnding(true);
        game.getBrickComputer.mockResolvedValue(computer(true));
        await vi.advanceTimersByTimeAsync(10 * END_SHOWN_MS);
        expect(get(jobEndedStore)?.brickId).toBe("held-first");
        holdEnding(false);
        await vi.advanceTimersByTimeAsync(END_SHOWN_MS / 2);
        holdEnding(true);
        await vi.advanceTimersByTimeAsync(10 * END_SHOWN_MS);
        expect(get(jobEndedStore)?.brickId).toBe("held-first");
        holdEnding(false);
        await vi.advanceTimersByTimeAsync(END_SHOWN_MS / 2 - 1);
        expect(get(jobEndedStore)?.brickId).toBe("held-first");
        await vi.advanceTimersByTimeAsync(1);
        expect(get(jobEndedStore)?.brickId).toBe("held-second");
    });

    it("keeps asking about a job that left the list while still running beside another", async () => {
        const beside = { id: "j2", title: "Price check", status: "queued", queuedFor: "turn", control: "brick" };
        const listing = (queued: unknown[]) => ({
            computer: { available: true, on: true, machine: "working", job, queued },
        });
        game.getBrickComputer.mockResolvedValue(listing([beside]));
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { status: "running", endedBy: null }, steps: [] });
        stop = watchMyBrickJobs();
        bricks("side-brick");
        await vi.advanceTimersByTimeAsync(100);
        // It started beside the first: Orbit lists it nowhere while it runs
        game.getBrickComputer.mockResolvedValue(listing([]));
        await vi.advanceTimersByTimeAsync(20_000);
        expect(get(jobEndedStore)).toBeUndefined();
        game.getBrickComputerJobActivity.mockResolvedValue({ job: { status: "done", endedBy: null }, steps: [] });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(get(jobEndedStore)).toEqual({ brickId: "side-brick", jobId: "j2", title: "Price check", how: "done" });
        const asked = game.getBrickComputerJobActivity.mock.calls.length;
        await vi.advanceTimersByTimeAsync(40_000);
        expect(game.getBrickComputerJobActivity).toHaveBeenCalledTimes(asked);
    });
});
