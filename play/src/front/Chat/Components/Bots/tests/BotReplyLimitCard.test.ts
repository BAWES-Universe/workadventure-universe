import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type { Writable } from "svelte/store";

const game = vi.hoisted(() => ({
    askForMoreUsage: vi.fn<(category?: string) => Promise<unknown>>(),
    askBotMaker: vi.fn<(botId: string) => Promise<boolean>>(),
    getMyUsage: vi.fn<() => Promise<unknown>>(),
    getMyAiKeys: vi.fn<() => Promise<Array<{ id: string; name: string }> | null>>(),
    checkMyAiKey: vi.fn<(keyId: string) => Promise<boolean>>(),
    updateBot: vi.fn<(botId: string, data: unknown) => Promise<unknown>>(),
    changeMyBrick: vi.fn<(botId: string, change: unknown) => Promise<unknown>>(),
    getBrickItems: vi.fn<(botId: string) => Promise<unknown>>(),
    tapBrickItem: vi.fn<(botId: string, itemId: string, action: string, key?: string) => Promise<unknown>>(),
    openOrbitPage: vi.fn<(path: string) => void>(),
    canOpenOrbit: vi.fn(() => true),
}));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../../external-modules/admin-api/index", () => ({
    openOrbitPage: game.openOrbitPage,
    canOpenOrbit: game.canOpenOrbit,
}));
vi.mock("../../../../Stores/ModalStore", async () => {
    const store = await import("svelte/store");
    return { modalVisibilityStore: store.writable(false) };
});
vi.mock("../../../Utils", () => ({ sendLogin: vi.fn() }));
vi.mock("../../../Bricks/Templates/OpenBrick", () => ({ openBrickPage: vi.fn() }));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotReplyLimit } from "../../../Bots/BotReplyLimit";
import BotReplyLimitCard from "../BotReplyLimitCard.svelte";
import { modalVisibilityStore as modal } from "../../../../Stores/ModalStore";

// The mock above is a plain store, set by hand as Orbit opening and closing would
const modalVisibilityStore = modal as unknown as Writable<boolean>;

let window_ = 0;
/** Each card is its own window, so what one test asked is not remembered by the next. */
const limit = (over: Partial<BotReplyLimit> = {}): BotReplyLimit => ({
    limit: "universe-ai",
    who: "member",
    resetsAt: new Date(Date.now() + 3_600_000 + ++window_ * 1000).toISOString(),
    botId: "b-1",
    botName: "Scout",
    ...over,
});

describe("the reply limit card (approved 27 Dec)", () => {
    let target: HTMLElement;
    let shown: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        target = document.createElement("div");
        document.body.appendChild(target);
        vi.clearAllMocks();
        game.canOpenOrbit.mockReturnValue(true);
        game.askForMoreUsage.mockResolvedValue({ asked: true, askedAt: new Date().toISOString() });
        game.askBotMaker.mockResolvedValue(true);
        game.getMyUsage.mockResolvedValue({ chat: { asked: false } });
        game.getMyAiKeys.mockResolvedValue([]);
        game.checkMyAiKey.mockResolvedValue(true);
        game.updateBot.mockResolvedValue({});
        // A bot in a room, unless a test says otherwise: Orbit's route for a Brick with no room does not know it
        game.changeMyBrick.mockRejectedValue(Object.assign(new Error("Brick not found"), { status: 404 }));
        game.getBrickItems.mockResolvedValue({ items: [] });
        game.tapBrickItem.mockResolvedValue({});
    });
    afterEach(() => {
        shown?.$destroy();
        shown = undefined;
        target.remove();
    });

    async function show(replyLimit: BotReplyLimit) {
        shown = new BotReplyLimitCard({ target, props: { replyLimit } });
        await tick();
    }
    const text = () => (target.textContent ?? "").replace(/\s+/g, " ").trim();
    const byId = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);
    const press = async (id: string) => {
        byId(id)?.click();
        await new Promise<void>((done) => {
            setTimeout(done);
        });
        await tick();
    };
    const comeBack = async () => {
        window.dispatchEvent(new Event("focus"));
        await new Promise<void>((done) => {
            setTimeout(done);
        });
        await tick();
    };

    it("puts asking for more first, and says when you asked", async () => {
        await show(limit());
        expect(text()).toContain("They're back at");
        expect(text()).toContain("Need more? Just ask.");
        const buttons = [...target.querySelectorAll("button")].map((button) => button.textContent?.trim());
        expect(buttons).toEqual(["Ask for more", "Ask Scout's maker"]);
        await press("usedUpAsk");
        expect(game.askForMoreUsage).toHaveBeenCalledWith("replies");
        expect(byId("usedUpAsk")?.textContent).toContain("Asked today at");
        expect(byId("usedUpAsk")?.disabled).toBe(true);
        expect(text()).not.toContain("Just ask.");
    });

    it("says it couldn't ask, and lets them try again", async () => {
        game.askForMoreUsage.mockRejectedValueOnce(new Error("no"));
        await show(limit());
        await press("usedUpAsk");
        expect(text()).toContain("Couldn't ask right now. Try again.");
        expect(byId("usedUpAsk")?.disabled).toBe(false);
    });

    it("still shows an open ask when the card is drawn again", async () => {
        game.getMyUsage.mockResolvedValue({ chat: { asked: true } });
        await show(limit());
        await comeBack();
        expect(byId("usedUpAsk")?.textContent?.trim()).toBe("Asked");
        expect(byId("usedUpAsk")?.disabled).toBe(true);
        expect(text()).not.toContain("Just ask.");
        expect(game.askForMoreUsage).not.toHaveBeenCalled();
    });

    it("lets them ask again once the ask was answered and they are still out", async () => {
        const one = limit();
        await show(one);
        await press("usedUpAsk");
        expect(byId("usedUpAsk")?.disabled).toBe(true);
        game.getMyUsage.mockResolvedValue({ chat: { canAskForMore: true, asked: false } });
        await comeBack();
        expect(byId("usedUpAsk")?.textContent?.trim()).toBe("Ask for more");
        expect(byId("usedUpAsk")?.disabled).toBe(false);
        // Drawn again in the same window, it is still not shown as asked
        shown?.$destroy();
        await show(one);
        expect(byId("usedUpAsk")?.disabled).toBe(false);
    });

    it("keeps saying asked when the replies are back, so nothing is asked that can't be", async () => {
        await show(limit());
        await press("usedUpAsk");
        game.getMyUsage.mockResolvedValue({ chat: {} });
        await comeBack();
        expect(byId("usedUpAsk")?.disabled).toBe(true);
    });

    it("names no time for someone with no replies at all", async () => {
        await show(limit({ noTime: true }));
        expect(text()).toContain("Need more? Just ask.");
        expect(text()).not.toContain("back at");
    });

    it("walks the maker through their own AI account, tests the key, and moves the Brick only on Go on", async () => {
        game.getMyAiKeys.mockResolvedValue([{ id: "key-old", name: "Old" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        expect(text()).toContain("Use your own AI account");
        expect(text()).toContain("A ChatGPT or Claude subscription is not a key.");
        await press("botReplyLimitOpenKeys");
        expect(game.openOrbitPage).toHaveBeenCalledWith("/admin/you/ai-keys");
        game.getMyAiKeys.mockResolvedValue([
            { id: "key-new", name: "OpenAI" },
            { id: "key-old", name: "Old" },
        ]);
        await comeBack();
        expect(game.checkMyAiKey).toHaveBeenCalledWith("key-new");
        expect(text()).toContain("Your key works");
        expect(text()).toContain("This uses your OpenAI account, and only for this Brick.");
        expect(game.updateBot).not.toHaveBeenCalled();
        await press("botReplyLimitGoOn");
        expect(game.updateBot).toHaveBeenCalledWith("b-1", { aiProviderRef: "key-new" });
        expect(byId("botReplyLimitGoOn")).toBeNull();
    });

    const waits = (id: string, words: string, over: Record<string, unknown> = {}) => ({
        id,
        kind: "goal",
        state: "on",
        words,
        heldSince: "2026-12-27T08:00:00.000Z",
        ...over,
    });
    /** To the card that says the key works, with these in the Brick's list. */
    const toKeyWorks = async (items: unknown[]) => {
        game.getBrickItems.mockResolvedValue({ items });
        game.changeMyBrick.mockResolvedValue({});
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
    };
    const labels = () => [...target.querySelectorAll("button")].map((button) => button.textContent?.trim());
    const rows = () => [...target.querySelectorAll<HTMLButtonElement>('[data-testid="botReplyLimitRowGoOn"]')];

    it("names the one task that waits, and runs it only on Go on, after moving the Brick", async () => {
        await toKeyWorks([
            waits("t-1", "Three hotels for the team trip"),
            waits("t-2", "Call Lina", { kind: "reminder" }),
            waits("t-3", "Not stopped", { heldSince: null }),
            waits("t-4", "Paused one", { state: "paused" }),
        ]);
        expect(text()).toContain("Go on with “Three hotels for the team trip”?");
        expect(labels()).toEqual(["Go on", "Just use it for chat", "Not now"]);
        expect(game.changeMyBrick).not.toHaveBeenCalled();
        expect(game.tapBrickItem).not.toHaveBeenCalled();
        await press("botReplyLimitGoOn");
        expect(game.changeMyBrick).toHaveBeenCalledWith("b-1", { aiProviderRef: "key-1" });
        expect(game.tapBrickItem).toHaveBeenCalledWith("b-1", "t-1", "run");
        expect(game.changeMyBrick.mock.invocationCallOrder[0]).toBeLessThan(
            game.tapBrickItem.mock.invocationCallOrder[0]
        );
        expect(labels()).toEqual([]);
        expect(text()).toContain("This uses your OpenAI account, and only for this Brick.");
    });

    it("leaves the work waiting on Just use it for chat", async () => {
        await toKeyWorks([waits("t-1", "Three hotels")]);
        await press("botReplyLimitJustChat");
        expect(game.changeMyBrick).toHaveBeenCalledOnce();
        expect(game.tapBrickItem).not.toHaveBeenCalled();
        expect(labels()).toEqual([]);
    });

    it("lets them pick when two or more wait, one at a time", async () => {
        await toKeyWorks([
            waits("t-2", "Weekly report", { kind: "schedule", heldSince: "2026-12-27T09:00:00.000Z" }),
            waits("t-1", "Three hotels", { statusLine: "Two found so far", lastRunAt: "2026-12-27T07:00:00.000Z" }),
        ]);
        expect(text()).toContain("Which should I go on with?");
        expect(text()).toContain("Two found so far");
        expect(text()).toContain("Not started");
        expect(labels()).toEqual([
            "Three hotels",
            "Go on",
            "Weekly report",
            "Go on",
            "Just use it for chat",
            "Not now",
        ]);
        rows()[1].click();
        await comeBack();
        expect(game.tapBrickItem).toHaveBeenCalledExactlyOnceWith("b-1", "t-2", "run");
        expect(rows().map((row) => row.disabled)).toEqual([false, true]);
        expect(labels()).not.toContain("Not now");
        rows()[0].click();
        await comeBack();
        expect(game.tapBrickItem).toHaveBeenLastCalledWith("b-1", "t-1", "run");
        expect(game.changeMyBrick).toHaveBeenCalledOnce();
    });

    it("does not run again what went on meanwhile", async () => {
        await toKeyWorks([waits("t-1", "Three hotels")]);
        game.getBrickItems.mockResolvedValue({ items: [waits("t-1", "Three hotels", { heldSince: null })] });
        await press("botReplyLimitGoOn");
        expect(game.tapBrickItem).not.toHaveBeenCalled();
        expect(labels()).toEqual([]);
    });

    it("says it couldn't when the task could not be told, and no longer offers Not now", async () => {
        game.tapBrickItem.mockRejectedValueOnce(new Error("no"));
        await toKeyWorks([waits("t-1", "Three hotels")]);
        await press("botReplyLimitGoOn");
        expect(text()).toContain("Couldn't do that right now. Try again.");
        expect(labels()).toEqual(["Go on", "Just use it for chat"]);
        await press("botReplyLimitGoOn");
        expect(game.changeMyBrick).toHaveBeenCalledOnce();
        expect(game.tapBrickItem).toHaveBeenCalledTimes(2);
        expect(labels()).toEqual([]);
    });

    it("saves a Brick with no room on its owner's route, without the bot server", async () => {
        game.changeMyBrick.mockResolvedValue({ brick: {} });
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        await press("botReplyLimitGoOn");
        expect(game.changeMyBrick).toHaveBeenCalledWith("b-1", { aiProviderRef: "key-1" });
        expect(game.updateBot).not.toHaveBeenCalled();
        expect(byId("botReplyLimitGoOn")).toBeNull();
    });

    it("says it couldn't, without another way round, when Orbit refuses the Brick's save", async () => {
        game.changeMyBrick.mockRejectedValue(Object.assign(new Error("no"), { status: 400 }));
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        await press("botReplyLimitGoOn");
        expect(game.updateBot).not.toHaveBeenCalled();
        expect(text()).toContain("Couldn't do that right now. Try again.");
    });

    it("tests the key when AI keys was closed before the old keys had been read", async () => {
        let answer: (keys: Array<{ id: string; name: string }>) => void = () => {};
        game.openOrbitPage.mockImplementationOnce(() => modalVisibilityStore.set(true));
        game.getMyAiKeys.mockImplementationOnce(
            () =>
                new Promise((done) => {
                    answer = done;
                })
        );
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        modalVisibilityStore.set(false);
        answer([]);
        await new Promise<void>((done) => {
            setTimeout(done);
        });
        await tick();
        expect(game.checkMyAiKey).toHaveBeenCalledWith("key-1");
        expect(text()).toContain("Your key works");
    });

    it("says it couldn't when moving the Brick fails, and lets them try again", async () => {
        game.updateBot.mockRejectedValueOnce(new Error("no"));
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        await press("botReplyLimitGoOn");
        expect(text()).toContain("Couldn't do that right now. Try again.");
        await press("botReplyLimitGoOn");
        expect(byId("botReplyLimitGoOn")).toBeNull();
    });

    it("tests only a new key while AI keys is still open, and the newest one once it is closed", async () => {
        game.openOrbitPage.mockImplementationOnce(() => modalVisibilityStore.set(true));
        game.getMyAiKeys.mockResolvedValue([{ id: "key-old", name: "Old" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        expect(game.checkMyAiKey).not.toHaveBeenCalled();
        modalVisibilityStore.set(false);
        await comeBack();
        expect(game.checkMyAiKey).toHaveBeenCalledWith("key-old");
    });

    it("waits for AI keys to close when the old keys could not be read, then takes the newest", async () => {
        game.openOrbitPage.mockImplementationOnce(() => modalVisibilityStore.set(true));
        game.getMyAiKeys.mockResolvedValueOnce(null);
        game.getMyAiKeys.mockResolvedValue([
            { id: "key-old", name: "Old" },
            { id: "key-new", name: "OpenAI" },
        ]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        expect(game.checkMyAiKey).not.toHaveBeenCalled();
        modalVisibilityStore.set(false);
        await comeBack();
        expect(game.checkMyAiKey.mock.calls[0]).toEqual(["key-new"]);
    });

    it("stays on the steps when the key does not answer, and changes nothing on Not now", async () => {
        game.checkMyAiKey.mockResolvedValueOnce(false);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        game.getMyAiKeys.mockResolvedValue([{ id: "key-new", name: "OpenAI" }]);
        await comeBack();
        expect(text()).toContain("Use your own AI account");
        await comeBack();
        expect(text()).toContain("Your key works");
        await press("botReplyLimitNotNow");
        expect(byId("usedUpAsk")).not.toBeNull();
        expect(game.updateBot).not.toHaveBeenCalled();
    });

    it("offers no own account where Orbit can't be opened", async () => {
        game.canOpenOrbit.mockReturnValue(false);
        await show(limit({ who: "maker" }));
        expect(byId("botReplyLimitKey")).toBeNull();
        expect(byId("usedUpAsk")).not.toBeNull();
    });
});
