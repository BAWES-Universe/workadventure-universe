import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

const open = vi.hoisted(() => ({ page: vi.fn(), mind: vi.fn() }));
const api = vi.hoisted(() => ({
    getMyUsage: vi.fn(),
    askForMoreUsage: vi.fn(),
    getBrickItems: vi.fn(),
    tapBrickItem: vi.fn(),
    slowHeldCheck: vi.fn(),
}));
vi.mock("../../../src/front/Chat/Bricks/Templates/OpenBrick", () => ({
    openBrickMind: open.mind,
    openBrickPage: open.page,
}));
vi.mock("../../../src/front/external-modules/bots/services/BotApiService", () => ({ botApiService: api }));
vi.mock("../../../src/i18n/i18n-svelte", () => {
    // Each words key says its own name and figures, so what the card asks for is what is read here
    const words = (path: string): unknown =>
        new Proxy((args?: object) => `${path}${args ? JSON.stringify(args) : ""} `, {
            get: (_, key) => words(String(key)),
        });
    return { default: readable(words("LL")), locale: readable("en-US") };
});

import { readBotHeld } from "../../../src/front/Chat/Bots/BotHeld";
import BotHeldCard from "../../../src/front/Chat/Components/Bots/BotHeldCard.svelte";

const SENDER = "@bot_b1:matrix.example";
const later = new Date(Date.now() + 3_600_000).toISOString();
const field = (over: Record<string, unknown> = {}) => ({
    v: 1,
    kind: "watch",
    resumesAt: later,
    words: "Check my inbox",
    reason: "share_full",
    used: 18,
    share: 18,
    held: 0,
    chatLeft: 26,
    ...over,
});
const content = (over: Record<string, unknown> = {}) => ({
    msgtype: "m.text",
    body: "A check has to wait.",
    "universe.held": field(over),
});

describe("the card for a check that waits for usage", () => {
    let target: HTMLElement;
    let card: { $destroy(): void } | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        api.getMyUsage.mockResolvedValue({ chat: { asked: false } });
        api.askForMoreUsage.mockResolvedValue({ asked: true, askedAt: new Date().toISOString() });
        api.getBrickItems.mockResolvedValue({ items: [] });
        api.tapBrickItem.mockResolvedValue({});
        // Only the game's own Matrix server holds Bricks
        vi.stubGlobal("window", Object.assign(window, { env: { MATRIX_DOMAIN: "matrix.example" } }));
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
    });

    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    function show(over: Record<string, unknown> = {}) {
        const held = readBotHeld(SENDER, content(over), "Email Brick");
        if (!held) throw new Error("not read");
        card = new BotHeldCard({ target, props: { held } });
    }

    it("is read only from a Brick's own message with a field it knows", () => {
        expect(readBotHeld(SENDER, content(), "Email Brick")).toMatchObject({
            botId: "b1",
            kind: "watch",
            figures: { reason: "share_full", used: 18, chatLeft: 26 },
        });
        expect(readBotHeld("@sara:matrix.example", content(), "Sara")).toBeUndefined();
        expect(readBotHeld(SENDER, { ...content(), msgtype: "m.notice" }, "B")).toBeUndefined();
        expect(readBotHeld(SENDER, content({ v: 2 }), "B")).toBeUndefined();
        expect(readBotHeld(SENDER, content({ resumesAt: "soon" }), "B")).toBeUndefined();
        // A figure that is missing is never read as 0: the card says only that it waits
        expect(readBotHeld(SENDER, content({ share: undefined }), "B")?.figures).toBeUndefined();
    });

    it("names the task, says why it waits and when it goes on", () => {
        show({ status: "Found two of three hotels" });
        expect(byId("botHeldTask")?.textContent).toContain("Check my inbox");
        const said = target.textContent?.replace(/\s+/g, " ");
        expect(said).toContain("cardWaiting");
        expect(said).toContain("cardWhyShare");
        expect(said).toContain("Found two of three hotels. ");
        expect(said?.indexOf("Found two")).toBeLessThan(said?.indexOf("cardNext") ?? 0);
    });

    it("opens the task's Brick from its name", () => {
        show();
        byId("botHeldTask")?.click();
        expect(open.page).toHaveBeenCalledWith("b1", { backToChat: true });
    });

    it("asks for more AI replies once, and then says when you asked", async () => {
        show();
        await tick();
        byId("usedUpAsk")?.click();
        await vi.waitFor(() => expect(byId("usedUpAsk")?.textContent).toContain("askedToday"));
        expect(api.askForMoreUsage).toHaveBeenCalledWith("replies");
        expect(byId("usedUpAsk")?.hasAttribute("disabled")).toBe(true);
    });

    it("says an ask that is already open, and can try again after one that failed", async () => {
        api.getMyUsage.mockResolvedValue({ chat: { asked: true } });
        show();
        await vi.waitFor(() => expect(byId("usedUpAsk")?.hasAttribute("disabled")).toBe(true));
        card?.$destroy();
        target.textContent = "";
        api.getMyUsage.mockResolvedValue({ chat: { asked: false } });
        api.askForMoreUsage.mockRejectedValueOnce(new Error("down"));
        show();
        byId("usedUpAsk")?.click();
        await vi.waitFor(() => expect(target.textContent).toContain("askFailed"));
        expect(byId("usedUpAsk")?.hasAttribute("disabled")).toBe(false);
    });

    it("lets them ask again once the ask was answered and they are still out", async () => {
        show();
        byId("usedUpAsk")?.click();
        await vi.waitFor(() => expect(byId("usedUpAsk")?.textContent).toContain("askedToday"));
        // Still open: it stays as asked
        api.getMyUsage.mockResolvedValue({ chat: { asked: true } });
        const reads = api.getMyUsage.mock.calls.length;
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(api.getMyUsage.mock.calls.length).toBeGreaterThan(reads));
        expect((byId("usedUpAsk") as HTMLButtonElement).disabled).toBe(true);
        api.getMyUsage.mockResolvedValue({ chat: { asked: false, canAskForMore: true } });
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect((byId("usedUpAsk") as HTMLButtonElement).disabled).toBe(false));
        expect(byId("usedUpAsk")?.textContent).not.toContain("asked");
    });

    it("promises no time for a Brick on the person's own account", async () => {
        api.getMyUsage.mockResolvedValue({ goals: { ownKeyBricks: [{ id: "b1", name: "Email Brick" }] } });
        show();
        await vi.waitFor(() => expect(target.textContent).not.toContain("cardNext"));
        expect(target.textContent).toContain("cardWaiting");
    });

    it("offers your own AI account as the second way", () => {
        show();
        expect(byId("botHeldKey")?.textContent).toContain("ownAccount");
        byId("botHeldKey")?.click();
        expect(open.mind).toHaveBeenCalledWith("b1", "pick-model");
    });

    it("lists the tasks that began to wait together, with no one task's status", () => {
        show({ more: ["Watch the flight", 7] });
        expect(
            [...target.querySelectorAll('[data-testid="botHeldTask"]')].map((one) => one.textContent?.trim())
        ).toEqual(["Check my inbox", "Watch the flight"]);
    });

    it("shows a zero allocation without a reset time or an offer to request replies", () => {
        show({ noUsage: true, itemId: "w1" });
        expect(target.textContent).toContain("titleUniverseAiNoTime");
        expect(target.textContent).not.toContain("cardNext");
        expect(byId("botHeldKey")).not.toBeNull();
        expect(byId("usedUpAsk")).toBeNull();
        expect(byId("botHeldTask")?.textContent).toContain("Check my inbox");
    });

    it("offers only slower intervals on the same current check, on an explicit tap", async () => {
        const waitId = new Date().toISOString();
        const item = {
            id: "w1",
            heldSince: waitId,
            kind: "watch",
            state: "on",
            cadence: { type: "every", minutes: 480 },
        };
        api.getBrickItems.mockResolvedValue({ items: [item] });
        api.slowHeldCheck.mockResolvedValue(true);
        show({ waitId, itemId: "w1" });
        await vi.waitFor(() => expect(byId("botHeldLess")).not.toBeNull());
        byId("botHeldLess")?.click();
        await tick();
        expect(target.querySelectorAll('[data-testid="botHeldInterval"]')).toHaveLength(2);
        expect(api.slowHeldCheck).not.toHaveBeenCalled();
        byId("botHeldInterval")?.click();
        await vi.waitFor(() => expect(target.textContent).toContain("checkChanged"));
        expect(api.slowHeldCheck).toHaveBeenCalledWith("b1", "w1", waitId, 720);
        expect(api.tapBrickItem).not.toHaveBeenCalled();
        expect(api.askForMoreUsage).not.toHaveBeenCalled();
    });

    it("does not offer schedule changes for an earlier wait on the same item", async () => {
        api.getBrickItems.mockResolvedValue({
            items: [
                { id: "w1", heldSince: later, kind: "watch", state: "on", cadence: { type: "every", minutes: 60 } },
            ],
        });
        show({ itemId: "w1", waitId: "older" });
        await tick();
        expect(byId("botHeldLess")).toBeNull();
    });

    it("offers no ask when it is the runs a day that are used up", () => {
        show({ reason: "day_full", used: 24, share: 24 });
        expect(target.textContent).toContain("cardWhyDaily");
        expect(byId("usedUpAsk")).toBeNull();
        expect(byId("botHeldKey")).not.toBeNull();
    });

    it("says only what was so once its time has passed, with no ways out", () => {
        show({ resumesAt: new Date(Date.now() - 1000).toISOString() });
        expect(target.textContent).toContain('waited{"brick":"Email Brick"}');
        expect(target.textContent).not.toContain("cardWhyShare");
        expect(byId("usedUpAsk")).toBeNull();
        expect(byId("botHeldKey")).toBeNull();
        expect(byId("botHeldTask")).not.toBeNull();
    });

    it("turns over by itself when its time comes while the chat is open", async () => {
        vi.useFakeTimers();
        try {
            show({ resumesAt: new Date(Date.now() + 60_000).toISOString() });
            expect(byId("botHeldKey")).not.toBeNull();
            vi.advanceTimersByTime(61_000);
            await tick();
            expect(byId("botHeldKey")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    const waits = (...ids: string[]) => ({
        items: ids.map((id) => ({ id, goOn: { account: "OpenAI", key: "key-1" } })),
    });

    it("waits for their word on their own account, and offers it by name even after its time", async () => {
        api.getBrickItems.mockResolvedValue(waits("i1"));
        show({ itemId: "i1", status: "Found two hotels", resumesAt: new Date(Date.now() - 1000).toISOString() });
        await vi.waitFor(() => expect(byId("botHeldGoOn")).not.toBeNull());
        const said = target.textContent?.replace(/\s+/g, " ");
        expect(said).toContain("Found two hotels. ");
        expect(said).toContain('cardKeepsAccount{"account":"OpenAI"}');
        expect(byId("botHeldGoOn")?.textContent).toContain("useMyAccount");
        expect(said).not.toContain("waited");
        expect(byId("usedUpAsk")).toBeNull();
        byId("botHeldGoOn")?.click();
        byId("botHeldGoOn")?.click();
        await vi.waitFor(() => expect(byId("botHeldGoOn")?.textContent).toContain("runStarted"));
        expect(api.tapBrickItem).toHaveBeenCalledTimes(1);
        expect(api.tapBrickItem).toHaveBeenCalledWith("b1", "i1", "run", expect.any(String), "key-1");
    });

    it("says a task that runs once can finish there, and offers to resume that one", async () => {
        api.getBrickItems.mockResolvedValue({
            items: [{ id: "i1", goOn: { account: "OpenAI", key: "key-1", once: true } }],
        });
        show({ itemId: "i1" });
        await vi.waitFor(() => expect(byId("botHeldGoOn")).not.toBeNull());
        expect(target.textContent).toContain('cardFinishOnAccount{"account":"OpenAI"}');
        expect(byId("botHeldGoOn")?.textContent).toContain("resumeTask");
        expect(target.textContent).not.toContain("useMyAccount");
    });

    it("says on the same card that it still waits, with the next time", async () => {
        show({ again: true, itemId: "i1" });
        await tick();
        expect(target.textContent).toContain("cardStillWaiting");
        expect(target.textContent).not.toContain("cardNext");
    });

    it("gives each of two waiting tasks its own button, and only to one that waits for their word", async () => {
        api.getBrickItems.mockResolvedValue(waits("i2"));
        show({ itemId: "i1", more: ["Watch the flight"], moreIds: ["i2"] });
        await vi.waitFor(() => expect(byId("botHeldGoOn")).not.toBeNull());
        expect(target.querySelectorAll('[data-testid="botHeldGoOn"]')).toHaveLength(1);
        byId("botHeldGoOn")?.click();
        expect(api.tapBrickItem).toHaveBeenCalledWith("b1", "i2", "run", expect.any(String), "key-1");
    });

    it("names the account the Brick moved to when the tap came too late for the one shown", async () => {
        api.getBrickItems.mockResolvedValue(waits("i1"));
        show({ itemId: "i1" });
        await vi.waitFor(() => expect(byId("botHeldGoOn")).not.toBeNull());
        api.getBrickItems.mockResolvedValue({ items: [{ id: "i1", goOn: { account: "Claude", key: "key-2" } }] });
        api.tapBrickItem.mockRejectedValueOnce(Object.assign(new Error("moved"), { code: "account_changed" }));
        byId("botHeldGoOn")?.click();
        await vi.waitFor(() => expect(target.textContent).toContain('cardKeepsAccount{"account":"Claude"}'));
        expect(target.textContent).not.toContain("tapFailed");
        expect((byId("botHeldGoOn") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows nothing of the task once the notice is deleted", () => {
        const held = readBotHeld(SENDER, content(), "Email Brick");
        if (!held) throw new Error("not read");
        card = new BotHeldCard({ target, props: { held, deleted: readable(true) } });
        expect(byId("botHeldDeleted")).not.toBeNull();
        expect(byId("botHeldTask")).toBeNull();
    });
});
