import { tick } from "svelte";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    read: vi.fn<() => Promise<unknown>>(),
    send: vi.fn<(category: string) => Promise<unknown>>(),
    warn: vi.fn(),
    open: vi.fn(),
}));

vi.mock("svelte", () => vi.importActual("svelte/internal"));
vi.mock("../OpenUsage", () => ({ openUsagePage: game.open }));
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: { getMyUsage: game.read, askForMoreUsage: game.send, onIdentityChange: () => {} },
}));
vi.mock("../../../Stores/MenuStore", async () => ({
    userIsConnected: (await import("svelte/store")).writable(true),
}));
vi.mock("../../../Stores/MobileLayoutStore", async () => ({
    mobileLayoutStore: (await import("svelte/store")).writable(true),
}));
vi.mock("../../../Stores/MapEditorStore", async () => ({
    mapEditorVisibilityStore: (await import("svelte/store")).writable(false),
}));
vi.mock("../BrickPicture.svelte", () => import("../../../external-modules/bots/components/testStub.svelte"));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { forgetMyUsage, loadMyUsage } from "../UsageStore";
import BrickUsageCard from "../BrickUsageCard.svelte";
import UsagePage from "../UsagePage.svelte";

const renewal = "2026-12-17T14:00:00.000Z";
const legacy = {
    chat: { left: 0.5, words: "half", fullAgainAt: renewal },
    computer: { left: 0.6, words: "plenty", startsAgainAt: renewal, canAskForMore: false },
};
const out = { ...legacy.computer, left: 0, words: "out", canAskForMore: true };
const balance = { kind: "monthly", availableMicros: 1200000, totalMicros: 2400000, renewsAt: renewal };
const live = {
    chat: { ...legacy.chat, replies: { available: 7, total: 14, running: true, inProgress: 2 } },
    computer: { ...legacy.computer, ...balance },
};

describe("the usage card in the owner's own chat", () => {
    let target: HTMLElement;
    let card: BrickUsageCard | undefined;
    const buttons = () => target.querySelectorAll("button");
    const text = () => target.textContent;
    async function show(data: unknown) {
        game.read.mockResolvedValue(data);
        card = new BrickUsageCard({ target });
        await loadMyUsage();
        await tick();
    }

    beforeAll(() => {
        loadLocale("en-US");
        loadLocale("ar-SA");
    });
    beforeEach(() => {
        setLocale("en-US");
        vi.clearAllMocks();
        forgetMyUsage();
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        card?.$destroy();
        card = undefined;
        target.remove();
        vi.restoreAllMocks();
    });

    it("reads when drawn and shares the exact bars, counts and dates with Usage", async () => {
        game.read.mockResolvedValue(live);
        card = new BrickUsageCard({ target });
        await tick();
        expect(game.read).toHaveBeenCalledOnce();
        await loadMyUsage();
        await tick();
        const page = document.createElement("div");
        const mounted = new UsagePage({ target: page, props: { onBack: () => {} } });
        try {
            await loadMyUsage();
            await tick();
            expect(text()).toContain("Your usage · Only you see this");
            expect(text()).toContain("A Brick on your own AI key doesn't use the Universe AI bar.");
            expect(text()).toContain("7 of 14 replies available");
            expect(text()).toContain("Resets at");
            expect(text()).toContain("About half left");
            expect(text()).toContain("Over half left this month");
            expect(text()).toContain("Renews");
            expect(text()).toContain("2 replies in progress");
            expect(text()).toContain("$1.20 of $2.40 available");
            const lines = [...target.querySelectorAll(".balance p")].map((node) => node.textContent);
            expect(lines).toHaveLength(4);
            for (const detail of lines) expect(page.textContent).toContain(detail);
            const widths = (el: HTMLElement, selector: string) =>
                [...el.querySelectorAll<HTMLElement>(selector)].map((node) => node.style.width);
            expect(widths(target, ".track span")).toEqual(["50%", "50%"]);
            expect(widths(target, ".track span")).toEqual(widths(page, ".meter span"));
        } finally {
            mounted.$destroy();
        }
    });

    it("shows the existing plain words for older answers and opens the real Usage page", async () => {
        await show(legacy);
        expect(text()).toContain("About half left");
        expect(text()).toContain("Full again at");
        expect(text()).toContain("Over half left this month");
        expect(text()).toContain("Starts again on");
        expect(buttons()).toHaveLength(1);
        expect(buttons()[0].textContent).toContain("Open Usage");
        buttons()[0].click();
        expect(game.open).toHaveBeenCalledOnce();
    });

    async function onUsagePage(check: (page: HTMLElement) => Promise<void>) {
        const page = document.createElement("div");
        const mounted = new UsagePage({ target: page, props: { onBack: () => {} } });
        try {
            await loadMyUsage();
            await tick();
            await check(page);
        } finally {
            mounted.$destroy();
        }
    }

    it("leaves a computer request on Usage and reflects it once the page sends it", async () => {
        await show({ ...legacy, computer: out });
        expect(buttons()).toHaveLength(1);
        buttons()[0].click();
        expect(game.open).toHaveBeenCalledOnce();
        expect(game.send).not.toHaveBeenCalled();
        game.send.mockResolvedValue({ asked: true });
        await onUsagePage(async (page) => {
            const ask = page.querySelector<HTMLButtonElement>('[data-testid="usageAskForMore"]')!;
            expect(ask.textContent).toContain("Ask for more");
            ask.click();
            ask.click();
            await tick();
            await tick();
            expect(game.send).toHaveBeenCalledTimes(1);
            expect(game.send).toHaveBeenCalledWith("computer");
            expect(buttons()).toHaveLength(1);
            expect(text()).toContain("You asked for more");
        });
    });

    it("shows a request from the Apps page without offering another way to send one", async () => {
        await show({ ...legacy, apps: { ...balance, availableMicros: 0, canAskForMore: true } });
        expect(buttons()).toHaveLength(1);
        expect(game.send).not.toHaveBeenCalled();
        game.send.mockResolvedValue({ asked: true });
        await onUsagePage(async (page) => {
            page.querySelector<HTMLButtonElement>('[data-testid="usageAskForMoreApps"]')!.click();
            await tick();
            await tick();
            expect(game.send).toHaveBeenCalledWith("apps");
            expect(text()).toContain("You asked for more");
            expect(buttons()).toHaveLength(1);
        });
    });

    it.each([{}, { asked: true }, { canAskForMore: false }, { unavailable: true }])(
        "keeps Open Usage the only action for balance state %j",
        async (state) => {
            const eligible = { ...balance, availableMicros: 0, canAskForMore: true };
            await show({ ...legacy, apps: { ...eligible, ...state }, computer: { ...out, ...state } });
            expect(buttons()).toHaveLength(1);
            expect(buttons()[0].textContent).toContain("Open Usage");
            expect(game.send).not.toHaveBeenCalled();
        }
    );

    it("claims nothing on failure and never logs the response or its figures", async () => {
        const log = vi.spyOn(console, "warn").mockImplementation(() => {});
        await show({ ...legacy, computer: out });
        game.send.mockRejectedValue(new Error("private text 777"));
        await onUsagePage(async (page) => {
            page.querySelector<HTMLButtonElement>('[data-testid="usageAskForMore"]')!.click();
            await tick();
            await tick();
            expect(text()).not.toContain("You asked for more");
            expect(game.warn).toHaveBeenCalledWith("Couldn't send that. Try again.");
        });
        game.read.mockRejectedValue(new Error("private text 777"));
        await loadMyUsage();
        await tick();
        expect(text()).toContain("Couldn't load your usage.");
        expect(buttons()).toHaveLength(1);
        expect(JSON.stringify(log.mock.calls)).not.toContain("777");
    });

    it("leaves an unreadable balance blank, with no invented bar or request", async () => {
        await show({ chat: { unavailable: true }, computer: { unavailable: true } });
        expect(text()).toContain("Usage temporarily unavailable");
        expect(target.querySelector(".track")).toBeNull();
        expect(text()).not.toContain("AI key");
        expect(buttons()).toHaveLength(1);
    });

    it("renders all new text, both balances and the link in Arabic", async () => {
        setLocale("ar-SA");
        await show({ ...live, computer: out });
        expect(target.querySelector("[dir=rtl]")).not.toBeNull();
        for (const words of ["استخدامك", "المتاح من الردود", "نفد رصيد هذا الشهر", "فتح الاستخدام"])
            expect(text()).toContain(words);
        expect(text()).not.toContain("طلب المزيد");
        expect(text()).not.toMatch(/available|replies|starts again|computer/i);
    });
});
