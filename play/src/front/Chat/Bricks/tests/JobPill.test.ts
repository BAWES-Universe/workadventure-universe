import { get } from "svelte/store";
import { beforeAll, describe, expect, it } from "vitest";
import { LL, setLocale } from "../../../../i18n/i18n-svelte";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { parseBrickComputer, type BrickComputerView } from "../Computer/BrickComputer";
import { endingOf, jobUnderName, pillFor, pillWords } from "../Computer/JobPill";

/** The status pill's rules (decision 36): only while a job runs, amber when it needs the person, "Done" or "Didn't work". */
const view = (over: Record<string, unknown> = {}): BrickComputerView => {
    const parsed = parseBrickComputer({ computer: { available: true, on: true, machine: "working", ...over } });
    if (!parsed) throw new Error("not a computer");
    return parsed;
};
const job = (over: Record<string, unknown> = {}) => ({
    id: "j1",
    title: "Visa form",
    status: "running",
    stepDone: 2,
    stepTotal: 4,
    stepLabel: "Filling page 2",
    control: "brick",
    ...over,
});
const working = view({ job: job() });
const waiting = view({ job: job({ status: "waiting", waitingFor: "submit" }) });
const queued = view({ machine: "resting", queued: [job({ status: "queued", queuedFor: "turn" })] });
const paused = view({ machine: "resting", queued: [job({ status: "queued", queuedFor: "paused" })] });

describe("which pill shows", () => {
    it("shows only while a job runs: nothing for a resting computer, a job in line or a paused one", () => {
        for (const quiet of [view({ machine: "resting" }), queued, paused]) {
            expect(pillFor(["a"], new Map([["a", quiet]]), undefined)).toBeUndefined();
        }
        expect(pillFor(["a"], new Map([["a", working]]), undefined)).toMatchObject({ kind: "working", brickId: "a" });
    });

    it("is only for the person's own Bricks", () => {
        expect(pillFor(["a"], new Map([["someone-elses", working]]), undefined)).toBeUndefined();
    });

    it("puts the Brick that needs its person first, then a job that ended, then one that works", () => {
        const views = new Map([
            ["a", working],
            ["b", waiting],
        ]);
        const ended = { brickId: "c", jobId: "j9", title: "Taxi", how: "done" as const };
        expect(pillFor(["a", "b", "c"], views, ended)).toMatchObject({ kind: "needs-you", brickId: "b" });
        expect(pillFor(["a", "c"], views, ended)).toMatchObject({ kind: "done", brickId: "c", title: "Taxi" });
        expect(pillFor(["a"], views, ended)).toMatchObject({ kind: "working", brickId: "a" });
    });

    it("says nothing about a Brick whose job is already on screen", () => {
        expect(pillFor(["a"], new Map([["a", working]]), undefined, new Set(["a"]))).toBeUndefined();
    });
});

describe("what it says", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    const words = (v: BrickComputerView, sharing: boolean) => {
        const pill = pillFor(["a"], new Map([["a", v]]), undefined);
        if (!pill) throw new Error("no pill");
        return pillWords(get(LL), pill, "Scout", v, sharing);
    };

    it("names the job and its step", () => {
        expect(words(working, false)).toEqual({ head: "Scout · Visa form", line: "Filling page 2 · step 2 of 4" });
        expect(words(waiting, false)).toEqual({ head: "Scout needs you", line: "Check Visa form before it goes" });
    });

    it("names nothing about the job while the screen is shared", () => {
        expect(words(working, true)).toEqual({ head: "Scout", line: "Working · step 2 of 4" });
        expect(words(waiting, true)).toEqual({ head: "Scout needs you", line: "Waiting for you" });
        expect(jobUnderName(get(LL), working, true)).toEqual({ words: "Working", needsYou: false });
    });

    it("ends with Done or Didn't work", () => {
        const end = (how: "done" | "failed") =>
            pillWords(get(LL), { kind: how, brickId: "a", job: null, title: "Visa form" }, "Scout", undefined, false);
        expect(end("done")).toEqual({ head: "Scout · Visa form", line: "Done" });
        expect(end("failed")).toEqual({ head: "Scout · Visa form", line: "Didn't work" });
    });

    it("says the job under the Brick's name", () => {
        expect(jobUnderName(get(LL), working, false)).toEqual({ words: "Working on Visa form", needsYou: false });
        expect(jobUnderName(get(LL), waiting, false)).toEqual({ words: "Needs you", needsYou: true });
        expect(jobUnderName(get(LL), queued, false)).toBeUndefined();
    });
});

describe("how a job ended", () => {
    const answer = (status: string, endedBy?: string | null) => ({ job: { id: "j1", status, endedBy } });

    it("is Done or Didn't work, and nothing when the person stopped it", () => {
        expect(endingOf(answer("done", null), false)).toBe("done");
        expect(endingOf(answer("failed", "error"), false)).toBe("failed");
        expect(endingOf(answer("stopped", "error"), false)).toBe("failed");
        expect(endingOf(answer("stopped", "unanswered"), true)).toBe("failed");
        for (const own of ["person", "off", "deleted"]) expect(endingOf(answer("stopped", own), false)).toBeUndefined();
        expect(endingOf(answer("running"), false)).toBeUndefined();
    });

    it("with an Orbit that does not say who stopped it, calls only what the computer reports a failure", () => {
        expect(endingOf(answer("stopped"), false)).toBeUndefined();
        expect(endingOf(answer("stopped"), true)).toBe("failed");
    });
});
