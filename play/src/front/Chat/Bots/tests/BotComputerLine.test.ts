import { describe, expect, it } from "vitest";
import { doneJobId, readBotComputerLine } from "../BotComputerLine";

const notice = (field: unknown) => ({ msgtype: "m.notice", body: "Computer · Done", "universe.computer": field });

describe("a Brick's line about its computer", () => {
    it("is read from a bot's notice only, and only when it says something known about a job", () => {
        const sent = { jobId: "job-1", what: "done" };
        expect(readBotComputerLine("@bot_abc:universe", notice(sent))).toEqual(sent);
        expect(readBotComputerLine("@sara:universe", notice(sent))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", { ...notice(sent), msgtype: "m.text" })).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice({ jobId: "job-1", what: "paid" }))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice({ what: "done" }))).toBeUndefined();
        expect(readBotComputerLine("@bot_abc:universe", notice("done"))).toBeUndefined();
    });

    it("says the job's work is over until the person writes again", () => {
        const done = { computerLine: { jobId: "job-1", what: "done" as const } };
        const stopped = { computerLine: { jobId: "job-1", what: "stopped" as const } };
        expect(doneJobId([{ isMyMessage: true }, done, {}])).toBe("job-1");
        expect(doneJobId([done, { isMyMessage: true }])).toBeUndefined();
        expect(doneJobId([done, stopped])).toBeUndefined();
        expect(doneJobId([])).toBeUndefined();
    });
});
