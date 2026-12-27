import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const game = vi.hoisted(() => ({
    askForMoreUsage: vi.fn<(category?: string) => Promise<unknown>>(),
    askBotMaker: vi.fn<(botId: string) => Promise<boolean>>(),
    getMyUsage: vi.fn<() => Promise<unknown>>(),
    getMyAiKeys: vi.fn<() => Promise<Array<{ id: string; name: string }> | null>>(),
    checkMyAiKey: vi.fn<(keyId: string) => Promise<boolean>>(),
    updateBot: vi.fn<(botId: string, data: unknown) => Promise<unknown>>(),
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

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { BotReplyLimit } from "../../../Bots/BotReplyLimit";
import BotReplyLimitCard from "../BotReplyLimitCard.svelte";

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

    it("takes up the task that stopped last after moving the Brick, and says when it couldn't", async () => {
        game.getBrickItems.mockResolvedValue({
            items: [
                { id: "older", heldSince: "2026-12-27T08:00:00.000Z" },
                { id: "newer", heldSince: "2026-12-27T09:00:00.000Z" },
                { id: "running", heldSince: null },
            ],
        });
        game.tapBrickItem.mockRejectedValueOnce(new Error("no_room"));
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "OpenAI" }]);
        await show(limit({ who: "maker" }));
        await press("botReplyLimitKey");
        await press("botReplyLimitOpenKeys");
        await comeBack();
        await press("botReplyLimitGoOn");
        expect(text()).toContain("Couldn't do that right now. Try again.");
        await press("botReplyLimitGoOn");
        expect(game.tapBrickItem).toHaveBeenLastCalledWith("b-1", "newer", "run", expect.any(String));
        expect(game.tapBrickItem).toHaveBeenCalledTimes(2);
        expect(byId("botReplyLimitGoOn")).toBeNull();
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
