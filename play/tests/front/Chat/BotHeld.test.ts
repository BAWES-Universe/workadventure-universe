import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

const open = vi.hoisted(() => ({ usage: vi.fn(), mind: vi.fn() }));
vi.mock("../../../src/front/Chat/Bricks/OpenUsage", () => ({ openUsagePage: open.usage }));
vi.mock("../../../src/front/Chat/Bricks/Templates/OpenBrick", () => ({ openBrickMind: open.mind }));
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

    it("says what waits, why and what chat still has, with the task only when asked", async () => {
        show();
        expect(target.textContent).toContain('cardTitle{"brick":"Email Brick"}');
        expect(target.textContent).toContain('cardWhyShare{"used":18,"share":18}');
        expect(byId("botHeldChat")?.textContent).toContain('cardChat{"count":26}');
        expect(target.textContent).toContain("cardNext");
        // The start of the task shows at once, held to two lines; "See the task" shows all of it
        expect(byId("botHeldTask")?.textContent).toBe("“Check my inbox”");
        expect(byId("botHeldTask")?.classList.contains("short")).toBe(true);
        byId("botHeldSee")?.click();
        await tick();
        expect(byId("botHeldTask")?.classList.contains("short")).toBe(false);
    });

    it("says it looks once a day until the month ends when Universe AI's monthly total is reached", () => {
        const until = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)).toISOString();
        const slow = {
            msgtype: "m.text",
            body: "x",
            "universe.slow": { v: 1, kind: "watch", until, words: "Check my inbox" },
        };
        const held = readBotHeld(SENDER, slow, "Email Brick");
        expect(held).toMatchObject({ slow: true, resumesAt: until, words: "Check my inbox" });
        expect(readBotHeld(SENDER, { ...slow, "universe.slow": { v: 2 } }, "B")).toBeUndefined();
        card = new BotHeldCard({ target, props: { held: held! } });
        expect(target.textContent).toContain('slowTitle{"brick":"Email Brick"}');
        expect(target.textContent).toContain("slowWhy");
        expect(byId("botHeldChat")?.textContent).toContain("slowChat");
        expect(target.textContent).toContain('slowNext{"date":"1 January"}');
        expect(byId("botHeldKey")).not.toBeNull();
        expect(byId("botHeldSee")?.textContent).toContain("seeTask");
        expect(target.textContent).toContain("cardOwnKey");
        expect(target.textContent).not.toContain("cardNext");
    });

    it("lists the tasks that began to wait together in one card", () => {
        show({ more: ["Watch the flight", 7] });
        expect(target.textContent).toContain('cardTitleMany{"brick":"Email Brick"}');
        expect([...target.querySelectorAll('[data-testid="botHeldTask"]')].map((one) => one.textContent)).toEqual([
            "“Check my inbox”",
            "“Watch the flight”",
        ]);
        expect(byId("botHeldSee")?.textContent).toContain("seeTasks");
    });

    it("says the runs a day are used up with their count", () => {
        show({ reason: "day_full", used: 24, share: 24 });
        expect(target.textContent).toContain('cardWhyDaily{"used":24,"max":24}');
    });

    it("opens the Brick's AI and the Usage page from its buttons", () => {
        show();
        byId("botHeldKey")?.click();
        expect(open.mind).toHaveBeenCalledWith("b1", "pick-model");
        byId("botHeldUsage")?.click();
        expect(open.usage).toHaveBeenCalled();
    });

    it("promises no chat when the replies are used up", () => {
        show({ reason: "window_full", chatLeft: 0 });
        expect(target.textContent).toContain("cardWhyUsed");
        expect(byId("botHeldChat")).toBeNull();
    });

    it("says only what was so once its time has passed, with no figures and no ways out", () => {
        show({ resumesAt: new Date(Date.now() - 1000).toISOString() });
        expect(target.textContent).toContain('waited{"brick":"Email Brick"}');
        expect(target.textContent).not.toContain("cardWhyShare");
        expect(byId("botHeldTask")).toBeNull();
        expect(byId("botHeldChat")).toBeNull();
        expect(byId("botHeldKey")).toBeNull();
        expect(byId("botHeldSee")).not.toBeNull();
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

    it("shows nothing of the task once the notice is deleted", () => {
        const held = readBotHeld(SENDER, content(), "Email Brick");
        if (!held) throw new Error("not read");
        card = new BotHeldCard({ target, props: { held, deleted: readable(true) } });
        expect(byId("botHeldDeleted")).not.toBeNull();
        expect(byId("botHeldSee")).toBeNull();
    });
});
