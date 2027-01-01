import { get } from "svelte/store";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const orbit = vi.hoisted(() => ({
    getBrickItems: vi.fn<(brickId: string) => Promise<unknown>>(),
    allowBrickComputer: vi.fn<(brickId: string, itemId: string, allowed: boolean) => Promise<unknown>>(),
}));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: orbit }));

import { i18nObject } from "../../../../i18n/i18n-util";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import LL, { setLocale } from "../../../../i18n/i18n-svelte";
import { readComputerTimeOut, COMPUTER_TIME_OUT_KEY } from "../Brick";
import { BRICK_COMPUTER_TIME_CARD, computerTimeCard, reminderDay, whenRenewed } from "../BrickHello";
import { parseDidPage, sayRun } from "../BrickDid";
import { brickGoalsList, parseGoalItems } from "../BrickGoals";

const BRICK_ID = "0b7c1d2e-1111-4222-8333-944455556666";
const BRICK = `@bot_${BRICK_ID}:chat.test`;
const NOW = new Date(2026, 10, 16, 12, 0).getTime();
const RENEWS = "2026-12-01T00:00:00.000Z";
const plain = (value: string) => value.replace(new RegExp("[\\u202f\\u00a0]", "g"), " ");

const offer = { title: "Hotel form", renewsAt: RENEWS, resumes: false };

describe("computer time used up, goals that may use the computer", () => {
    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("reads the used-up card from a Brick's own message only", () => {
        const content = { msgtype: "m.text", body: "x", [COMPUTER_TIME_OUT_KEY]: offer };
        expect(readComputerTimeOut(BRICK, content)).toEqual(offer);
        expect(readComputerTimeOut("@sara:chat.test", content)).toBeUndefined();
        expect(
            readComputerTimeOut(BRICK, { ...content, [COMPUTER_TIME_OUT_KEY]: { ...offer, renewsAt: "soon" } })
        ).toBeUndefined();
    });

    it("offers to ask for more or to wait, and says whether the job starts again by itself", () => {
        const card = computerTimeCard(offer, i18nObject("en-US"), "en-US");
        expect(card.id).toBe(BRICK_COMPUTER_TIME_CARD);
        expect(card.title).toBe("Computer time is used up");
        const lines = JSON.stringify(card);
        expect(lines).toContain("Ask for more");
        expect(lines).toContain("Wait until 1 Dec");
        expect(lines).toContain("It won't start by itself");
        const waiting = JSON.stringify(computerTimeCard({ ...offer, resumes: true }, i18nObject("en-US"), "en-US"));
        expect(waiting).toContain("It starts by itself");
        expect(JSON.stringify(computerTimeCard(offer, i18nObject("ar-SA"), "ar-SA"))).toContain("اطلب المزيد");
    });

    it("says the morning the reminder is set for, on the person's own clock", () => {
        // Midnight UTC on 1 December: still the morning of the 1st in Kuwait, already past 9:00 in Sydney
        expect(reminderDay("2026-12-01T00:00:00Z", "en-US", "Asia/Kuwait")).toBe("1 Dec");
        expect(reminderDay("2026-12-01T00:00:00Z", "en-US", "Australia/Sydney")).toBe("2 Dec");
        expect(reminderDay("2026-12-01T00:00:00Z", "en-US", "America/New_York")).toBe("1 Dec");
    });

    it("says a run waited while the person had control", () => {
        const run = parseDidPage({
            runs: [
                {
                    runId: "r1",
                    itemId: "i1",
                    brickId: BRICK_ID,
                    words: "Flight prices",
                    kind: "watch",
                    dueAt: new Date(2026, 10, 16, 9, 0).toISOString(),
                    finishedAt: new Date(2026, 10, 16, 9, 6).toISOString(),
                    state: "done",
                    outcome: "spoke",
                    waitedComputer: true,
                },
            ],
        }).runs[0];
        expect(plain(sayRun(run, NOW, get(LL), "en-US"))).toBe(
            "Due today, 9:00 AM · Waited while you had control · ran 9:06 AM · Told you"
        );
    });

    it("offers the computer toggle only where there is a computer and something to check, and keeps the yes", async () => {
        const row = (over: Record<string, unknown>) => ({
            id: "i1",
            brickId: BRICK_ID,
            kind: "watch",
            words: "Flight prices",
            state: "on",
            setBy: "you",
            group: "scheduled",
            cadence: { type: "none" },
            computerAvailable: true,
            computer: false,
            ...over,
        });
        const arabic = i18nObject("ar-SA").chat.brick.goals;
        expect(arabic.computerToggle()).toBe("يمكنه استخدام الحاسوب");
        expect(arabic.runStarted()).toBe("بدأ التنفيذ");
        expect(parseGoalItems({ items: [row({})] })[0].computer).toBe(false);
        expect(parseGoalItems({ items: [row({ computer: true })] })[0].computer).toBe(true);
        expect(parseGoalItems({ items: [row({ computerAvailable: false })] })[0].computer).toBeUndefined();
        expect(parseGoalItems({ items: [row({ kind: "reminder" })] })[0].computer).toBeUndefined();

        expect(parseGoalItems({ items: [row({ revision: 7 })] })[0].revision).toBe(7);

        orbit.getBrickItems.mockResolvedValue({ items: [row({ computer: true })] });
        orbit.allowBrickComputer.mockResolvedValue({});
        const list = brickGoalsList(BRICK_ID);
        await expect(list.allowComputer("i1", true, 7)).resolves.toBe(true);
        // The yes names what was shown
        expect(orbit.allowBrickComputer).toHaveBeenCalledWith(BRICK_ID, "i1", true, 7);
        expect(get(list.items)[0].computer).toBe(true);

        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        orbit.allowBrickComputer.mockRejectedValue(new Error("no"));
        await expect(list.allowComputer("i1", false)).resolves.toBe(false);
    });
});

describe("the card of used-up computer time", () => {
    it("is told the moment the time renews, also a month off", () => {
        vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00Z") });
        const passed = vi.fn();
        whenRenewed("2027-01-01T00:00:00Z", passed);
        vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000 - 1);
        expect(passed).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(passed).toHaveBeenCalledTimes(1);
        const stopped = vi.fn();
        whenRenewed("2027-02-01T00:00:00Z", stopped)();
        vi.advanceTimersByTime(40 * 24 * 60 * 60 * 1000);
        expect(stopped).not.toHaveBeenCalled();
        vi.useRealTimers();
    });
});
