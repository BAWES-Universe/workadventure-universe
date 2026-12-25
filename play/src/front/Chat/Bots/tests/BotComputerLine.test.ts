import { describe, expect, it } from "vitest";
import { isRested, readBotComputerLine, restedJob } from "../BotComputerLine";

const notice = (field: unknown) => ({ msgtype: "m.notice", body: "Computer · Done", "universe.computer": field });

describe("a Brick's line about its computer", () => {
    it("is read from a bot's notice only, and only when it says something known about a job", () => {
        const sent = { jobId: "job-1", what: "done" };
        expect(readBotComputerLine("@bot_abc:universe", notice(sent))).toEqual(sent);
        expect(readBotComputerLine("@bot_abc:universe", notice({ jobId: "job-1", what: "ran", steps: 3 }))).toEqual({
            jobId: "job-1",
            what: "ran",
            steps: 3,
        });
        expect(readBotComputerLine("@sara:universe", notice(sent))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", { ...notice(sent), msgtype: "m.text" })).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice({ jobId: "job-1", what: "paid" }))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice({ what: "done" }))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice("done"))).toBeUndefined();
    });

    it("says the job's work is at rest until the person writes again, done or not", () => {
        const done = { computerLine: { jobId: "job-1", what: "done" as const, steps: 2 } };
        const ran = { computerLine: { jobId: "job-1", what: "ran" as const, steps: 2 } };
        const stopped = { computerLine: { jobId: "job-1", what: "stopped" as const } };
        expect(restedJob([{ isMyMessage: true }, done, {}])).toEqual({ jobId: "job-1", steps: 2 });
        expect(restedJob([ran])).toEqual({ jobId: "job-1", steps: 2 });
        expect(restedJob([done, { isMyMessage: true }])).toBeUndefined();
        expect(restedJob([done, stopped])).toBeUndefined();
        expect(restedJob([])).toBeUndefined();
    });

    it("brings the card back when the work goes on by itself", () => {
        const rested = { jobId: "job-1", steps: 2 };
        expect(isRested({ id: "job-1", stepDone: 2 }, rested)).toBe(true);
        expect(isRested({ id: "job-1", stepDone: 3 }, rested)).toBe(false);
        expect(isRested({ id: "job-2", stepDone: 0 }, rested)).toBe(false);
    });
});
