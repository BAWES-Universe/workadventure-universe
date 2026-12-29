import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    getBrickItems: vi.fn<(brickId: string) => Promise<unknown>>(),
    tapBrickItem: vi.fn<(brickId: string, itemId: string, action: string) => Promise<unknown>>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the card reads the goal on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        getBrickItems: game.getBrickItems,
        tapBrickItem: game.tapBrickItem,
        getAllBrickItems: vi.fn(() => Promise.resolve({ items: [] })),
        onIdentityChange: vi.fn(),
    },
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import { bodyAboveGoalCard, goalAskCardShownStore, readGoalAsk } from "../../../Bots/GoalAsk";
import GoalAskCard from "../GoalAskCard.svelte";

const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const SENDER = `@bot_${BOT}:matrix.test`;
const field = { v: 1, itemId: "g1", run: "run-1", ask: "unsure", words: "Visa in hand before 12 Dec" };
const goal = (over: Record<string, unknown> = {}) => ({
    id: "g1",
    brickId: BOT,
    kind: "goal",
    words: "Visa in hand before 12 Dec",
    cadence: { type: "none" },
    state: "on",
    asking: "unsure",
    askRun: "run-1",
    checks: [],
    ...over,
});

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await tick();
        // eslint-disable-next-line no-await-in-loop
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
        });
    }
    await tick();
}

describe("a goal's question as a card", () => {
    let target: HTMLElement;
    let card: { $destroy: () => void } | undefined;
    const onChange = vi.fn<(words: string) => void>();
    let keys = 0;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.getBrickItems.mockResolvedValue({ items: [goal()] });
        game.tapBrickItem.mockResolvedValue({});
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
    });

    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    async function show(over: Record<string, unknown> = {}) {
        const goalAsk = readGoalAsk(SENDER, { msgtype: "m.text", "universe.goal_ask": { ...field, ...over } });
        if (!goalAsk) throw new Error("the test's own question did not read");
        card = new GoalAskCard({ target, props: { goalAsk, name: "Brick", cardKey: `test:${++keys}`, onChange } });
        await settle();
    }
    async function pick(choice: string) {
        target.querySelector<HTMLButtonElement>(`[data-choice="${choice}"]`)?.click();
        await settle();
    }

    it("reads the question only from a bot's own message with a whole field", () => {
        expect(readGoalAsk(SENDER, { msgtype: "m.text", "universe.goal_ask": field })).toMatchObject({
            botId: BOT,
            itemId: "g1",
            ask: "unsure",
        });
        expect(readGoalAsk("@sara:matrix.test", { msgtype: "m.text", "universe.goal_ask": field })).toBeUndefined();
        expect(readGoalAsk(SENDER, { msgtype: "m.notice", "universe.goal_ask": field })).toBeUndefined();
        for (const bad of [{ v: 2 }, { itemId: "" }, { run: "" }, { ask: "other" }, { words: " " }]) {
            expect(
                readGoalAsk(SENDER, { msgtype: "m.text", "universe.goal_ask": { ...field, ...bad } })
            ).toBeUndefined();
        }
    });

    it("asks with the three answers, and Keep going answers it and says it will not ask again", async () => {
        await show();
        expect(text()).toContain("Brick needs your answer");
        expect(text()).toContain("Is your goal done?");
        expect(text()).toContain("Visa in hand before 12 Dec");
        expect(all("botAskChoice").map((one) => one.textContent?.replace(/\s+/g, " ").trim())).toEqual([
            "Close it I stop checking and move it to Done",
            "Keep going I keep checking, and won't ask this again",
            "Change it Tell me what to change, here in chat",
        ]);
        await pick("keep");
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "g1", "keep", undefined, "run-1");
        expect(text()).toContain("You picked Keep going");
        expect(text()).toContain("Got it. I'll keep checking, and I won't ask this again.");
        expect(all("botAskChoice")).toHaveLength(0);
    });

    it("closes the goal with Close it, and with Change it only begins the message", async () => {
        await show({ ask: "date_passed" });
        expect(text()).toContain("Your goal's date has passed");
        await pick("change");
        expect(onChange).toHaveBeenCalledWith("Change my goal “Visa in hand before 12 Dec”:");
        expect(game.tapBrickItem).not.toHaveBeenCalled();
        card?.$destroy();
        target.innerHTML = "";
        await show();
        await pick("close");
        expect(game.tapBrickItem).toHaveBeenCalledWith(BOT, "g1", "done", undefined, "run-1");
        expect(text()).toContain("You picked Close it");
    });

    it("shows nothing once Orbit no longer has the question open", async () => {
        const gone = [[goal({ asking: null })], [goal({ state: "done" })], [goal({ askRun: "run-2" })], []];
        for (const items of gone) {
            game.getBrickItems.mockResolvedValueOnce({ items });
            // eslint-disable-next-line no-await-in-loop
            await show();
            expect(all("goalAskCard")).toHaveLength(0);
            card?.$destroy();
        }
    });

    it("stays closed after X, and lets a failed tap be tried again", async () => {
        game.tapBrickItem.mockRejectedValueOnce(new Error("offline"));
        await show();
        await pick("keep");
        expect(all("botAskSendFailed")).toHaveLength(1);
        expect(text()).not.toContain("You picked");
        target.querySelector<HTMLButtonElement>('[data-testid="botAskClose"]')?.click();
        await settle();
        expect(all("goalAskCard")).toHaveLength(0);
    });

    it("goes once another tab answered it: looked at again on coming back, and after a refused answer", async () => {
        await show();
        game.getBrickItems.mockResolvedValue({ items: [goal({ asking: null, askRun: null })] });
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(all("goalAskCard")).toHaveLength(0);
        card?.$destroy();
        target.innerHTML = "";
        game.getBrickItems.mockResolvedValue({ items: [goal()] });
        await show();
        game.getBrickItems.mockResolvedValue({ items: [goal({ askRun: "run-2" })] });
        game.tapBrickItem.mockRejectedValueOnce(new Error("409"));
        await pick("close");
        expect(all("goalAskCard")).toHaveLength(0);
    });

    it("keeps how to answer in words on the message unless its card is under it", async () => {
        const line = "You can tell me: close it, keep going, or change it.";
        const note = readGoalAsk(SENDER, { msgtype: "m.text", "universe.goal_ask": { ...field, answers: line } });
        if (!note) throw new Error("the test's own question did not read");
        const body = `The parcel still says Pending.\n\n${line}`;
        expect(bodyAboveGoalCard(body, note)).toBe("The parcel still says Pending.");
        // A message that is not the newest has no card, so nothing marks one as shown and the line stays
        expect(get(goalAskCardShownStore)).toBeUndefined();
        await show();
        expect(get(goalAskCardShownStore)).toBe(`test:${keys}`);
        // Something else arrives: the card leaves with its message, and the line is back
        card?.$destroy();
        card = undefined;
        expect(get(goalAskCardShownStore)).toBeUndefined();
        // Answered elsewhere: no card, so the words say it
        game.getBrickItems.mockResolvedValueOnce({ items: [goal({ asking: null })] });
        await show();
        expect(get(goalAskCardShownStore)).toBeUndefined();
    });

    it("names the goal in the title when the Brick said what it is about, and after Keep going", async () => {
        await show({ topic: "visa" });
        expect(text()).toContain("Is your visa goal done?");
        expect(text()).not.toContain("Visa in hand before 12 Dec");
        await pick("keep");
        expect(all("goalAskKept")[0]?.textContent).toContain("until your visa goal is done");
    });
});
