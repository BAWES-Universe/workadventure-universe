import { afterEach, describe, expect, it, vi } from "vitest";
import {
    goalPauseChoices,
    goalPausePage,
    goalPauseRemaining,
    goalPauseTypedNote,
    ownGoalPause,
    readGoalPause,
} from "./GoalPause";

const bot = "@bot_inbox:chat.test";
const reset = "2026-12-20T03:00:00.000Z";
const event = (fields: Record<string, unknown> = {}) => ({
    msgtype: "m.text",
    body: "Paused",
    "universe.goal_pause": {
        v: 1,
        stage: "pause",
        canRaise: false,
        resumesAt: reset,
        intervals: [480, 720, 1440],
        ...fields,
    },
});

describe("A Brick's paused goal", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("needs the local bot, its exact DM partner and a loaded, matching own Brick", () => {
        vi.stubGlobal("window", { env: { MATRIX_DOMAIN: "chat.test" } });
        expect(readGoalPause("@person:chat.test", event())).toBeUndefined();
        expect(readGoalPause("@bot_inbox:elsewhere.test", event())).toBeUndefined();
        expect(readGoalPause(bot, { ...event(), msgtype: "m.notice" })).toBeUndefined();
        const pause = readGoalPause(bot, event({ botId: "other", sender: "other" }));
        expect(ownGoalPause(pause, bot)).toBeUndefined();
        expect(ownGoalPause(pause, bot, "other")).toBeUndefined();
        expect(ownGoalPause(pause, "@bot_other:chat.test", "inbox")).toBeUndefined();
        expect(ownGoalPause(pause, bot, "inbox")).toMatchObject({ sender: bot, botId: "inbox" });
    });

    it("leaves unknown and malformed cards as ordinary text", () => {
        for (const fields of [
            { v: 2 },
            { stage: "unknown" },
            { stage: "owner", canRaise: false },
            { canRaise: "yes" },
            { resumesAt: "never" },
            { intervals: [480, 480] },
            { intervals: [60] },
            { intervals: null },
        ])
            expect(readGoalPause(bot, event(fields))).toBeUndefined();
    });

    it("gives the same choices after a why reply and scopes raising the share to owners", () => {
        const pause = readGoalPause(bot, event())!;
        const choices = ["Use my own AI key", "Check less often", "Ask for more"];
        expect(goalPauseChoices(pause, false)).toEqual(choices);
        expect(goalPauseChoices({ ...pause, stage: "why" }, false)).toEqual(choices);
        expect(goalPauseChoices({ ...pause, canRaise: true }, false)[2]).toBe("Raise the goals share");
        expect(goalPauseChoices(pause, true)[2]).toBe("اطلب المزيد");
    });

    it("sends only offered frequency words and disables actions at reset", () => {
        const pause = readGoalPause(bot, event({ stage: "less", intervals: [720, 1440] }))!;
        expect(goalPauseChoices(pause, false)).toEqual(["Twice a day", "Once a day"]);
        expect(goalPauseChoices(pause, true)).toEqual(["مرّتين في اليوم", "مرّة في اليوم"]);
        expect(goalPauseRemaining(pause, Date.parse(reset) - 10)).toBe(10);
        expect(goalPauseRemaining(pause, Date.parse(reset))).toBe(0);
        expect(goalPauseRemaining(pause, Date.parse(reset) + 100)).toBe(0);
    });

    it("says only what typing does: the choice's own words, not any words", () => {
        expect(goalPauseTypedNote(false)).toBe("Tap one, or type its words.");
        expect(goalPauseTypedNote(true)).toBe("اضغط على أحدها، أو اكتب نصّه.");
        expect(goalPauseTypedNote(false)).not.toMatch(/your words/i);
    });

    it("uses local Orbit paths only on an explicit settings reply and makes receipts inert", () => {
        const pause = readGoalPause(bot, event({ url: "/admin/other" }))!;
        expect(goalPausePage(pause)).toBeUndefined();
        expect(goalPausePage({ ...pause, stage: "key" })).toBe("/admin/you/ai-keys");
        expect(goalPausePage({ ...pause, stage: "owner", canRaise: true })).toBe("/admin/ai-providers#limits");
        for (const stage of ["requested", "changed"] as const) {
            expect(goalPauseChoices({ ...pause, stage }, false)).toEqual([]);
            expect(goalPausePage({ ...pause, stage })).toBeUndefined();
        }
    });
});
