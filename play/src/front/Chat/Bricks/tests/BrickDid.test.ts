import { get } from "svelte/store";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const orbit = vi.hoisted(() => ({
    getBrickDid: vi.fn<(brickId: string, before?: string) => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: orbit }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import {
    brickDidList,
    parseDidPage,
    runMoreTask,
    runOpens,
    runShortLine,
    runStatus,
    runTitle,
    sayRunFacts,
    sayRunWhen,
    type DidRun,
} from "../BrickDid";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const NOW = new Date(2026, 10, 16, 12, 0).getTime();
const plain = (value: string) => value.replace(new RegExp("[\\u202f\\u00a0]", "g"), " ");

const meta = (one: DidRun) => plain(`${runStatus(one, get(LL)).words} · ${sayRunFacts(one, NOW, get(LL), "en-US")}`);
const read = (over: Record<string, unknown> = {}) => parseDidPage({ runs: [run(over)] }).runs[0];

const run = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    runId: "r1",
    itemId: "i1",
    brickId: BRICK,
    words: "Morning briefing",
    kind: "schedule",
    dueAt: new Date(2026, 10, 16, 7, 30).toISOString(),
    finishedAt: new Date(2026, 10, 16, 7, 31).toISOString(),
    state: "done",
    outcome: "spoke",
    result: null,
    error: null,
    late: false,
    fresh: false,
    ...over,
});

describe("Everything Brick did (#2002)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    describe("reading a page", () => {
        it("says a run the person asked for, and reads one from an Orbit that does not say as one the clock set off", () => {
            const page = parseDidPage({ runs: [run({ manual: true }), run({ runId: "r2" })] });
            expect(page.runs.map((one) => one.manual)).toEqual([true, false]);
            expect(meta(page.runs[0])).toBe("Told you · Today, 7:31 AM · You asked for it");
            expect(meta(page.runs[1])).toBe("Told you · Today, 7:31 AM");
        });

        it("reads the runs and the cursor, and drops what it cannot read", () => {
            const page = parseDidPage({
                runs: [
                    run(),
                    run({ runId: "r2", state: "failed", error: "The site did not answer" }),
                    { nope: 1 },
                    run({ runId: "", state: "done" }),
                    run({ runId: "r3", state: "weird" }),
                ],
                next: "2026-11-15T07:31:00.000Z|r2",
            });
            expect(page.runs.map((one) => one.runId)).toEqual(["r1", "r2"]);
            expect(page.runs[1]).toMatchObject({ state: "failed", result: "The site did not answer" });
            expect(page.next).toBe("2026-11-15T07:31:00.000Z|r2");
            expect(parseDidPage(null)).toEqual({ runs: [], next: null });
            expect(parseDidPage({ runs: "x" })).toEqual({ runs: [], next: null });
        });

        it("dates a run that has not ended by when it was due", () => {
            const page = parseDidPage({ runs: [run({ finishedAt: null, state: "claimed", outcome: null })] });
            expect(page.runs[0].at).toBe(new Date(2026, 10, 16, 7, 30).getTime());
        });
    });

    describe("what a row says", () => {
        it("says how it ended, then when", () => {
            const say = (over: Record<string, unknown>) => meta(read(over));
            expect(say({ result: "Sent you the briefing" })).toBe("Told you · Today, 7:31 AM");
            expect(say({ kind: "reminder" })).toBe("Reminded you · Today, 7:31 AM");
            expect(say({ outcome: "quiet", result: "Long report" })).toBe("Nothing to report · Today, 7:31 AM");
            expect(say({ outcome: "waiting", result: "More details" })).toBe("Needs you · Today, 7:31 AM");
            expect(say({ outcome: null })).toBe("Nothing to report · Today, 7:31 AM");
            expect(say({ state: "failed", error: "The site did not answer" })).toBe("Didn't work · Today, 7:31 AM");
            expect(say({ state: "failed", told: true })).toBe("Didn't work · Today, 7:31 AM · I told you in chat");
            expect(say({ state: "claimed", finishedAt: null, outcome: null })).toBe("Running now · Today, 7:30 AM");
            expect(say({ state: "dropped", outcome: null })).toBe("Skipped · Today, 7:31 AM");
            expect(say({ late: true })).toBe("Told you · Today, 7:31 AM · Late (due 7:30 AM)");
        });

        it("names the day in the list, and the whole date on the report", () => {
            const when = (day: number, whole = false) =>
                plain(
                    sayRunWhen(
                        read({ finishedAt: new Date(2026, 10, day, 18, 30).toISOString() }),
                        NOW,
                        get(LL),
                        "en-US",
                        whole
                    )
                );
            expect(when(15)).toBe("Yesterday, 6:30 PM");
            expect(when(10)).toBe("Tue 10 Nov, 6:30 PM");
            expect(when(16, true)).toBe("Mon 16 Nov 2026, 6:30 PM");
        });

        it("is headed by the task's first line, or a chosen title, or its kind when there are no words", () => {
            expect(runTitle(read({ words: "\n  Check the sensors \nand tell me" }), get(LL))).toBe("Check the sensors");
            expect(runTitle(read({ title: "  Seedlings ", words: "Check" }), get(LL))).toBe("Seedlings");
            expect(runTitle(read({ words: "", kind: "watch" }), get(LL))).toBe("Watch");
        });

        it("shows the run's own few words, else the result as plain words, or why it did not work", () => {
            expect(runShortLine(read({ headline: "Humidity is up", result: "Long" }))).toBe("Humidity is up");
            expect(
                runShortLine(read({ result: "## What changed\n\n- **Bench 3** rose\n- [log](https://example.com/x)" }))
            ).toBe("What changed Bench 3 rose log");
            expect(runShortLine(read({ result: "Line one\nline two" }))).toBe("Line one line two");
            expect(runShortLine(read({ state: "failed", headline: "All good", error: "No answer" }))).toBe("No answer");
            expect(runShortLine(read({ outcome: "quiet" }))).toBeNull();
            expect(runShortLine(read({ state: "dropped", result: "Paused" }))).toBeNull();
        });

        it("opens only when there is more to see than the row", () => {
            const quiet = read({ outcome: "quiet" });
            expect(runOpens(quiet, get(LL))).toBe(false);
            expect(runMoreTask(quiet, get(LL))).toBeNull();
            expect(runOpens(read({ outcome: "quiet", words: "Check\nEvery bench" }), get(LL))).toBe(true);
            expect(runOpens(read({ result: "Report" }), get(LL))).toBe(true);
            expect(runOpens(read({ outcome: "quiet", eventId: "$e" }), get(LL))).toBe(true);
        });
    });

    describe("the list for one Brick", () => {
        it("reads the newest page, and says so when it cannot", async () => {
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run()], next: null });
            const list = brickDidList(BRICK);
            expect(get(list.state)).toBe("loading");
            await list.load();
            expect(orbit.getBrickDid).toHaveBeenCalledWith(BRICK);
            expect(get(list.state)).toBe("ready");
            expect(get(list.runs)).toHaveLength(1);
            expect(get(list.more)).toBe(false);

            const failing = brickDidList(BRICK);
            orbit.getBrickDid.mockRejectedValueOnce(new Error("offline"));
            await failing.load();
            expect(get(failing.state)).toBe("failed");
            expect(get(failing.runs)).toEqual([]);
        });

        it("adds the next page after the last one, without a run twice", async () => {
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1" })], next: "cursor-1" });
            const list = brickDidList(BRICK);
            await list.load();
            expect(get(list.more)).toBe(true);
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1" }), run({ runId: "r0" })], next: null });
            expect(await list.loadMore()).toBe(true);
            expect(orbit.getBrickDid).toHaveBeenLastCalledWith(BRICK, "cursor-1");
            expect(get(list.runs).map((one) => one.runId)).toEqual(["r1", "r0"]);
            expect(get(list.more)).toBe(false);
            // Nothing more to ask for: no read
            orbit.getBrickDid.mockClear();
            expect(await list.loadMore()).toBe(true);
            expect(orbit.getBrickDid).not.toHaveBeenCalled();
        });

        it("keeps what shows, and says so, when the next page cannot be read", async () => {
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run()], next: "cursor-1" });
            const list = brickDidList(BRICK);
            await list.load();
            orbit.getBrickDid.mockRejectedValueOnce(new Error("offline"));
            expect(await list.loadMore()).toBe(false);
            expect(get(list.runs)).toHaveLength(1);
            expect(get(list.more)).toBe(true);
            expect(get(list.loadingMore)).toBe(false);
        });

        it("keeps a list it shows while it is read again, and a late next page never covers the new first page", async () => {
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1" })], next: "cursor-1" });
            const list = brickDidList(BRICK);
            await list.load();
            let finishOld: (value: unknown) => void = () => undefined;
            orbit.getBrickDid.mockReturnValueOnce(
                new Promise((resolve) => {
                    finishOld = resolve;
                })
            );
            const old = list.loadMore();
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "n1" })], next: null });
            await list.load();
            expect(get(list.state)).toBe("ready");
            expect(get(list.runs).map((one) => one.runId)).toEqual(["n1"]);
            finishOld({ runs: [run({ runId: "old" })], next: null });
            await old;
            expect(get(list.runs).map((one) => one.runId)).toEqual(["n1"]);
        });

        it("keeps Show more off while an older page is still being read, even after the list is read again", async () => {
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "r1" })], next: "cursor-1" });
            const list = brickDidList(BRICK);
            await list.load();
            let finishOld: (value: unknown) => void = () => undefined;
            orbit.getBrickDid.mockReturnValueOnce(
                new Promise((resolve) => {
                    finishOld = resolve;
                })
            );
            const old = list.loadMore();
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "n1" })], next: "cursor-2" });
            await list.load();
            expect(get(list.loadingMore)).toBe(true);
            // Asking again while the older read is open makes no second read
            orbit.getBrickDid.mockClear();
            expect(await list.loadMore()).toBe(true);
            expect(orbit.getBrickDid).not.toHaveBeenCalled();
            finishOld({ runs: [run({ runId: "old" })], next: null });
            await old;
            expect(get(list.loadingMore)).toBe(false);
            // Then the next page comes from the refreshed list's own cursor
            orbit.getBrickDid.mockResolvedValueOnce({ runs: [run({ runId: "n0" })], next: null });
            expect(await list.loadMore()).toBe(true);
            expect(orbit.getBrickDid).toHaveBeenLastCalledWith(BRICK, "cursor-2");
            expect(get(list.runs).map((one) => one.runId)).toEqual(["n1", "n0"]);
        });
    });
});
