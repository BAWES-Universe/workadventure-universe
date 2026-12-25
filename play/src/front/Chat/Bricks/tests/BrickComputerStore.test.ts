import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickComputer: vi.fn<(brickId: string) => Promise<unknown>>(),
    brickComputerAction:
        vi.fn<
            (
                brickId: string,
                action: string,
                shown?: { what: string; where: string },
                commandId?: string,
                confirmedJobIds?: string[]
            ) => Promise<unknown>
        >(),
    dismissBrickComputerNotice: vi.fn<(brickId: string, jobId: string) => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));

import {
    brickComputerAction,
    brickComputerOf,
    brickComputers,
    brickTakeOver,
    dismissComputerNotice,
    followBrickComputer,
    loadBrickComputer,
} from "../Computer/BrickComputerStore";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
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
const runningJob = { id: "j1", title: "Book", status: "running", control: "brick" };

describe("the Bricks' computers store (#2000)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("has nothing for a Brick until it has read it, and reading wakes nothing", async () => {
        expect(brickComputerOf(BRICK)).toBeUndefined();
        game.getBrickComputer.mockResolvedValue(computer());
        const view = await loadBrickComputer(BRICK);
        expect(view?.machine).toBe("resting");
        expect(get(brickComputers).get(BRICK)?.on).toBe(true);
        expect(game.brickComputerAction).not.toHaveBeenCalled();
    });

    // GPT's seventh note, D2: Stop names the jobs the person saw; Orbit ends only those
    it("sends Stop with the jobs the person saw, and never a Stop that names none (the computer is read again instead)", async () => {
        game.brickComputerAction.mockResolvedValue(computer({ machine: "resting", job: null }));
        expect(await brickComputerAction(BRICK, "stop", undefined, ["j1", "j2"])).toBe(true);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "stop", undefined, expect.any(String), [
            "j1",
            "j2",
        ]);
        game.brickComputerAction.mockClear();
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await brickComputerAction(BRICK, "stop")).toBe(false);
        expect(await brickComputerAction(BRICK, "stop", undefined, [])).toBe(false);
        expect(game.brickComputerAction).not.toHaveBeenCalled();
        expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
        expect(brickComputerOf(BRICK)?.job?.id).toBe("j1");
        warn.mockRestore();
    });

    it("reads the computer again after a Stop that left jobs (they began after the tap), so they show as running", async () => {
        game.brickComputerAction.mockResolvedValue({
            ...computer({ machine: "resting", job: null }),
            stopped: 1,
            left: [{ id: "j2", title: "Hotel" }],
        });
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: { ...runningJob, id: "j2", title: "Hotel" } })
        );
        expect(await brickComputerAction(BRICK, "stop", undefined, ["j1"])).toBe(true);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        expect(brickComputerOf(BRICK)?.job?.id).toBe("j2");
        // Nothing left: the answer is the picture, no second read
        game.getBrickComputer.mockClear();
        game.brickComputerAction.mockResolvedValue({
            ...computer({ machine: "resting", job: null }),
            stopped: 1,
            left: [],
        });
        expect(await brickComputerAction(BRICK, "stop", undefined, ["j2"])).toBe(true);
        expect(game.getBrickComputer).not.toHaveBeenCalled();
    });

    it("keeps what it had when a read fails", async () => {
        game.getBrickComputer.mockResolvedValueOnce(computer({ machine: "working", job: runningJob }));
        await loadBrickComputer(BRICK);
        game.getBrickComputer.mockRejectedValueOnce(new Error("offline"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await loadBrickComputer(BRICK)).toBeUndefined();
        expect(brickComputerOf(BRICK)?.machine).toBe("working");
        warn.mockRestore();
    });

    it("takes the computer Orbit answers with, so the page and the bar agree", async () => {
        game.brickComputerAction.mockResolvedValue(computer({ on: false, machine: "none" }));
        expect(await brickComputerAction(BRICK, "turn-off")).toBe(true);
        expect(brickComputerOf(BRICK)?.on).toBe(false);
        expect(game.brickComputerAction).toHaveBeenCalledWith(BRICK, "turn-off");
    });

    it("reads the computer again after a job answer (take over, hand back)", async () => {
        game.brickComputerAction.mockResolvedValue({ job: { ...runningJob, control: "person" } });
        game.getBrickComputer.mockResolvedValue(
            computer({ machine: "working", job: { ...runningJob, control: "person" } })
        );
        expect(await brickComputerAction(BRICK, "take-over")).toBe(true);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        expect(brickComputerOf(BRICK)?.job?.control).toBe("person");
    });

    it("says no and reads the page again when Orbit refuses", async () => {
        game.brickComputerAction.mockRejectedValue(new Error("409"));
        game.getBrickComputer.mockResolvedValue(computer());
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await brickComputerAction(BRICK, "fill-details")).toBe(false);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    describe("the honest check before a take over", () => {
        const refused = (reason: string) => Object.assign(new Error("refused"), { status: 409, reason });
        const waitingForYou = { ...runningJob, status: "waiting", control: "person" };

        it("takes over, takes over anyway and restarts through the calls Orbit knows, and reads the computer again each time", async () => {
            game.brickComputerAction.mockResolvedValue({ job: waitingForYou });
            game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: waitingForYou }));
            expect(await brickTakeOver(BRICK, "take-over")).toBe("ok");
            expect(await brickTakeOver(BRICK, "take-over-anyway")).toBe("ok");
            expect(await brickTakeOver(BRICK, "restart")).toBe("ok");
            expect(game.brickComputerAction.mock.calls.map((call) => call[1])).toEqual([
                "take-over",
                "take-over-anyway",
                "restart",
            ]);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
        });

        it("a program still running is the check asking, not a failure: the page is read again and shows the question", async () => {
            game.brickComputerAction.mockRejectedValue(refused("still_running"));
            game.getBrickComputer.mockResolvedValue(
                computer({ machine: "working", job: waitingForYou, check: { state: "blocked", restartOffered: true } })
            );
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            expect(await brickTakeOver(BRICK, "take-over")).toBe("still-running");
            expect(brickComputerOf(BRICK)?.check).toEqual({ state: "blocked", restartOffered: true });
            warn.mockRestore();
        });

        it("a computer that could not be made ready is told apart from any other failure", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.getBrickComputer.mockResolvedValue(computer());
            game.brickComputerAction.mockRejectedValue(refused("not_secured"));
            expect(await brickTakeOver(BRICK, "take-over")).toBe("not-ready");
            game.brickComputerAction.mockRejectedValue(refused("not_offered"));
            expect(await brickTakeOver(BRICK, "restart")).toBe("failed");
            game.brickComputerAction.mockRejectedValue(new Error("Orbit did not answer in time"));
            expect(await brickTakeOver(BRICK, "take-over")).toBe("failed");
            game.brickComputerAction.mockResolvedValue({ nothing: "useful" });
            expect(await brickTakeOver(BRICK, "take-over")).toBe("failed");
            warn.mockRestore();
        });

        it("a computer with more than one job on it (Orbit's 409 shared) gets its own result, not the generic failure, and the page is read again", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.getBrickComputer.mockResolvedValue(computer());
            game.getBrickComputer.mockClear();
            game.brickComputerAction.mockRejectedValue(refused("shared"));
            expect(await brickTakeOver(BRICK, "take-over")).toBe("shared");
            expect(await brickTakeOver(BRICK, "take-over-anyway")).toBe("shared");
            expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
            // only a 409 says it: the same word with another status is still a failure
            game.brickComputerAction.mockRejectedValue(
                Object.assign(new Error("refused"), { status: 400, reason: "shared" })
            );
            expect(await brickTakeOver(BRICK, "take-over")).toBe("failed");
            warn.mockRestore();
        });
    });

    it("follows quickly while a job runs, slowly when idle, and stops when asked", async () => {
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
        const stop = followBrickComputer(BRICK);
        await vi.advanceTimersByTimeAsync(0);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
        game.getBrickComputer.mockResolvedValue(computer());
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(16000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
        stop();
        await vi.advanceTimersByTimeAsync(60000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
    });

    it("keeps following quickly when a read fails while a job runs, and slows down only once a read shows it idle", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
        const stop = followBrickComputer(BRICK);
        await vi.advanceTimersByTimeAsync(0);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        // A failed read says nothing about the computer: the next read is still four seconds away
        game.getBrickComputer.mockRejectedValue(new Error("offline"));
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
        // A read that goes through and shows nothing to do slows it down
        game.getBrickComputer.mockResolvedValue(computer());
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(16000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(5);
        stop();
        warn.mockRestore();
    });

    it("reads slowly while only the status pill follows, and quickly as soon as something shows it", async () => {
        game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
        const pill = followBrickComputer(BRICK, { background: true });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(19_999);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
        const bar = followBrickComputer(BRICK);
        await vi.advanceTimersByTimeAsync(0);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
        bar();
        // The read already set stays; the one after it is at the pill's pace again
        await vi.advanceTimersByTimeAsync(4000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(5);
        await vi.advanceTimersByTimeAsync(19_999);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(5);
        pill();
    });

    it("waits longer after each failed read while only the pill follows, up to 64 seconds", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.getBrickComputer.mockRejectedValue(new Error("offline"));
        const pill = followBrickComputer(BRICK, { background: true });
        await vi.advanceTimersByTimeAsync(0);
        for (const [wait, reads] of [
            [40_000, 2],
            [64_000, 3],
            [64_000, 4],
        ]) {
            // eslint-disable-next-line no-await-in-loop
            await vi.advanceTimersByTimeAsync(wait - 1);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(reads - 1);
            // eslint-disable-next-line no-await-in-loop
            await vi.advanceTimersByTimeAsync(1);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(reads);
        }
        // One that goes through brings the usual pace back
        game.getBrickComputer.mockResolvedValue(computer());
        await vi.advanceTimersByTimeAsync(64_000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(5);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(6);
        pill();
        warn.mockRestore();
    });

    describe("pieces that show the same Brick", () => {
        const OTHER = "9f8e7d6c-1111-4222-8333-000011112222";

        it("share one loop: one read a tick for any number of followers, and it stops when the last lets go", async () => {
            game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
            const bar = followBrickComputer(BRICK);
            await vi.advanceTimersByTimeAsync(0);
            const screen = followBrickComputer(BRICK);
            const card = followBrickComputer(BRICK);
            // Each one that joins reads once now, so it starts fresh
            await vi.advanceTimersByTimeAsync(0);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
            game.getBrickComputer.mockClear();
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(2);
            // One lets go: it still reads
            screen();
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(3);
            // Letting go twice is harmless: the others still hold it
            screen();
            bar();
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
            // The last one stops it
            card();
            await vi.advanceTimersByTimeAsync(60000);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(4);
        });

        it("keep two Bricks apart", async () => {
            game.getBrickComputer.mockResolvedValue(computer({ machine: "working", job: runningJob }));
            const a = followBrickComputer(BRICK);
            const b = followBrickComputer(OTHER);
            await vi.advanceTimersByTimeAsync(0);
            game.getBrickComputer.mockClear();
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer.mock.calls.map((call) => call[0]).sort()).toEqual([OTHER, BRICK].sort());
            a();
            game.getBrickComputer.mockClear();
            await vi.advanceTimersByTimeAsync(4000);
            expect(game.getBrickComputer.mock.calls.map((call) => call[0])).toEqual([OTHER]);
            b();
            game.getBrickComputer.mockClear();
            await vi.advanceTimersByTimeAsync(60000);
            expect(game.getBrickComputer).not.toHaveBeenCalled();
        });

        it("start again from scratch after everyone let go", async () => {
            game.getBrickComputer.mockResolvedValue(computer());
            followBrickComputer(BRICK)();
            await vi.advanceTimersByTimeAsync(0);
            game.getBrickComputer.mockClear();
            const again = followBrickComputer(BRICK);
            await vi.advanceTimersByTimeAsync(0);
            expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
            again();
        });
    });

    it("dismisses the notice of one named ending, and keeps what Orbit answers with", async () => {
        game.dismissBrickComputerNotice.mockResolvedValue(computer({ notice: null }));
        expect(await dismissComputerNotice(BRICK, "j9")).toBe(true);
        expect(game.dismissBrickComputerNotice).toHaveBeenCalledWith(BRICK, "j9");
        expect(brickComputerOf(BRICK)?.notice).toBeNull();
    });

    it("reads the computer again when a dismiss fails, and says it did not work", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.dismissBrickComputerNotice.mockRejectedValue(new Error("offline"));
        game.getBrickComputer.mockResolvedValue(computer({ notice: { jobId: "j9", how: "month" } }));
        expect(await dismissComputerNotice(BRICK, "j9")).toBe(false);
        expect(game.getBrickComputer).toHaveBeenCalledTimes(1);
        expect(brickComputerOf(BRICK)?.notice).toEqual({ jobId: "j9", how: "month" });
        game.dismissBrickComputerNotice.mockResolvedValue({ nothing: true });
        expect(await dismissComputerNotice(BRICK, "j9")).toBe(false);
        warn.mockRestore();
    });

    describe("answers that come back in a different order", () => {
        const OTHER = "1c8d2e3f-2222-4333-8444-055566667777";
        const later = <T>() => {
            let settle!: (value: T) => void;
            const promise = new Promise<T>((resolve) => {
                settle = resolve;
            });
            return { promise, settle };
        };

        it("does not let a read that left before Stop replace Stop's answer", async () => {
            const poll = later<unknown>();
            game.getBrickComputer.mockReturnValueOnce(poll.promise);
            const reading = loadBrickComputer(OTHER);
            game.brickComputerAction.mockResolvedValue(computer({ machine: "resting", job: null }));
            expect(await brickComputerAction(OTHER, "stop", undefined, ["j1"])).toBe(true);
            expect(brickComputerOf(OTHER)?.job).toBeNull();
            // The read, sent before the tap, now answers with the job still running
            poll.settle(computer({ machine: "working", job: runningJob }));
            await reading;
            expect(brickComputerOf(OTHER)?.job).toBeNull();
            expect(brickComputerOf(OTHER)?.machine).toBe("resting");
        });

        it("keeps the newer read when an older one answers last", async () => {
            const first = later<unknown>();
            const second = later<unknown>();
            game.getBrickComputer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
            const olderRead = loadBrickComputer(OTHER);
            const newerRead = loadBrickComputer(OTHER);
            second.settle(computer({ machine: "working", job: runningJob }));
            await newerRead;
            first.settle(computer({ machine: "resting", job: null }));
            await olderRead;
            expect(brickComputerOf(OTHER)?.machine).toBe("working");
        });

        it("shows a read that was sent after a tap even when the tap's answer comes last", async () => {
            const tap = later<unknown>();
            game.brickComputerAction.mockReturnValueOnce(tap.promise);
            const tapping = brickComputerAction(OTHER, "stop", undefined, ["j1"]);
            game.getBrickComputer.mockResolvedValueOnce(computer({ machine: "working", job: runningJob }));
            await loadBrickComputer(OTHER);
            expect(brickComputerOf(OTHER)?.machine).toBe("working");
            tap.settle(computer({ machine: "resting", job: null }));
            await tapping;
            // The read was sent after the tap, so it is the newer picture and stays
            expect(brickComputerOf(OTHER)?.machine).toBe("working");
        });

        it("still shows each answer when they come back in the order they were asked", async () => {
            game.getBrickComputer.mockResolvedValueOnce(computer({ machine: "working", job: runningJob }));
            await loadBrickComputer(OTHER);
            expect(brickComputerOf(OTHER)?.machine).toBe("working");
            game.brickComputerAction.mockResolvedValue(computer({ machine: "resting", job: null }));
            await brickComputerAction(OTHER, "stop", undefined, ["j1"]);
            expect(brickComputerOf(OTHER)?.machine).toBe("resting");
        });

        it("keeps each Brick's answers apart", async () => {
            const slow = later<unknown>();
            game.getBrickComputer.mockReturnValueOnce(slow.promise);
            const reading = loadBrickComputer(BRICK);
            game.getBrickComputer.mockResolvedValueOnce(computer({ machine: "working", job: runningJob }));
            await loadBrickComputer(OTHER);
            slow.settle(computer({ machine: "resting", job: null }));
            await reading;
            expect(brickComputerOf(BRICK)?.machine).toBe("resting");
            expect(brickComputerOf(OTHER)?.machine).toBe("working");
        });
    });
});
