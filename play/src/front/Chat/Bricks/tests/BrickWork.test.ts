import { describe, expect, it } from "vitest";
import {
    BRICK_WORK_KEY,
    brickWorkReason,
    brickWorkState,
    brickWorkTitle,
    isOpenBrickJob,
    parseBrickJob,
    parseOpenBrickJobs,
    readBrickWorkNote,
    type BrickWorkStatus,
} from "../BrickWork";

const bot = "@bot_0b7f5f0e-1111-2222-3333-444455556666:chat.test";
const note = (field: unknown, msgtype = "m.text") => ({ msgtype, body: "On it.", [BRICK_WORK_KEY]: field });
const job = {
    id: "4d3782ef-bb9a-4a99-89ba-c4efabca901a",
    fromId: "mock",
    toId: "build",
    toName: "Build Brick",
    ask: "Review the settings page.",
    status: "claimed",
    createdAt: "2026-12-22T10:00:00.000Z",
};

describe("the job a Brick's message names", () => {
    it("is read from a bot's message, start or end", () => {
        expect(readBrickWorkNote(bot, note({ v: 1, id: job.id, at: "start" }))).toEqual({ id: job.id, at: "start" });
        expect(readBrickWorkNote(bot, note({ v: 1, id: job.id, at: "end" }, "m.notice"))?.at).toBe("end");
    });

    it("is not read from a person's message, another kind of message or anything malformed", () => {
        expect(readBrickWorkNote("@sami:chat.test", note({ v: 1, id: job.id, at: "start" }))).toBeUndefined();
        expect(readBrickWorkNote(bot, note({ v: 1, id: job.id, at: "start" }, "m.image"))).toBeUndefined();
        for (const field of [
            undefined,
            "start",
            { v: 2, id: job.id, at: "start" },
            { v: 1, id: "", at: "start" },
            { v: 1, id: "../me", at: "start" },
            { v: 1, id: job.id },
            { v: 1, id: job.id, at: "middle" },
        ]) {
            expect(readBrickWorkNote(bot, note(field))).toBeUndefined();
        }
    });
});

describe("a job as Orbit describes it", () => {
    it("is read whole, with nothing made up for what is missing", () => {
        expect(parseBrickJob(job)).toEqual({
            ...job,
            reason: null,
            answer: null,
            appStep: undefined,
            replies: 0,
            ownKey: false,
            neverStarted: false,
            usedUp: undefined,
            endedAt: null,
        });
        expect(parseBrickJob({ ...job, effects: ["done"] })?.appStep).toBe("ran");
        expect(parseBrickJob({ ...job, effects: ["uncertain"] })?.appStep).toBe("maybe");
    });

    it("reads what the job used and what is used up, and drops what it can't read", () => {
        const usedUp = { limit: "tasks", resumesAt: "2026-12-22T19:00:00.000Z", canAsk: true, asked: false };
        expect(parseBrickJob({ ...job, replies: 5, ownKey: true, usedUp })).toMatchObject({
            replies: 5,
            ownKey: true,
            usedUp,
        });
        expect(parseBrickJob({ ...job, replies: -1, ownKey: "yes", usedUp: { limit: "other" } })).toMatchObject({
            replies: 0,
            ownKey: false,
            usedUp: undefined,
        });
        expect(parseBrickJob({ ...job, usedUp: { limit: "replies", resumesAt: "soon" } })?.usedUp).toEqual({
            limit: "replies",
            resumesAt: null,
            canAsk: false,
            asked: false,
        });
    });

    it("says a job did not start only when Orbit says no try was let in", () => {
        const ended = (more: Record<string, unknown>) => {
            const read = parseBrickJob({ ...job, status: "ended", reason: "usage", ...more });
            return read && brickWorkState(read);
        };
        expect(ended({ started: false, replies: 0 })).toBe("notStarted");
        // Earlier work that counted no reply: on their own key, or a try that failed
        expect(ended({ started: true, replies: 0 })).toBe("failed");
        // An Orbit that says nothing of it, with or without a count
        expect(ended({})).toBe("failed");
        expect(ended({ replies: 0 })).toBe("failed");
    });

    it("is refused when it is not one the game understands", () => {
        for (const value of [
            null,
            {},
            { ...job, status: "deleted" },
            { ...job, ask: "" },
            { ...job, toName: undefined },
            { ...job, id: "a/b" },
        ]) {
            expect(parseBrickJob(value)).toBeUndefined();
        }
    });

    it("lists only the open ones, and says when the answer is no list at all", () => {
        expect(parseOpenBrickJobs({ cards: [job, { ...job, status: "answered" }, {}] })).toHaveLength(1);
        expect(parseOpenBrickJobs({ cards: [] })).toEqual([]);
        expect(parseOpenBrickJobs({ error: "no" })).toBeUndefined();
        expect(parseOpenBrickJobs(null)).toBeUndefined();
    });

    it.each<[BrickWorkStatus, string | null, string, boolean]>([
        ["queued", null, "working", true],
        ["claimed", null, "working", true],
        ["waiting", null, "needsYou", true],
        ["answered", null, "done", false],
        ["stopped", "stopped", "stopped", false],
        ["ended", "no_answer", "noAnswer", false],
        ["ended", "dead_run", "noAnswer", false],
        ["ended", "provider_down", "failed", false],
        ["ended", "something_new", "failed", false],
    ])("says %s (%s) as %s", (status, reason, state, open) => {
        expect(brickWorkState({ status, reason })).toBe(state);
        expect(isOpenBrickJob({ status })).toBe(open);
    });

    it("has a reason only for a job that ended, and only one the game has words for", () => {
        expect(brickWorkReason({ status: "ended", reason: "usage" })).toBe("usage");
        expect(brickWorkReason({ status: "ended", reason: "something_new" })).toBeUndefined();
        expect(brickWorkReason({ status: "stopped", reason: "stopped" })).toBeUndefined();
    });

    it("titles a card with the first line of the ask, cut when long", () => {
        expect(brickWorkTitle("  Plan the menu\nwith prices")).toBe("Plan the menu");
        const long = brickWorkTitle("word ".repeat(60));
        expect(Array.from(long).length).toBeLessThanOrEqual(120);
        expect(long.endsWith("…")).toBe(true);
    });
});
