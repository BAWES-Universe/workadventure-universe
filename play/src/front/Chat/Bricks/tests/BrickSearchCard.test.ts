import { tick } from "svelte";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const game = vi.hoisted(() => ({
    read: vi.fn<() => Promise<unknown>>(),
    send: vi.fn<(category: string) => Promise<unknown>>(),
    warn: vi.fn(),
    openApps: vi.fn(),
}));

vi.mock("svelte", () => vi.importActual("svelte/internal"));
vi.mock("../Apps/OpenApps", () => ({ openAppsPage: game.openApps }));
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

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { forgetMyUsage, loadMyUsage } from "../UsageStore";
import BrickSearchCard from "../BrickSearchCard.svelte";

const renewal = "2026-12-17T14:00:00.000Z";
const legacy = {
    chat: { left: 0.5, words: "half", fullAgainAt: renewal },
    computer: { left: 0.6, words: "plenty", startsAgainAt: renewal, canAskForMore: false },
};
const balance = { kind: "monthly", availableMicros: 0, totalMicros: 2400000, renewsAt: renewal };

describe("the choice after a search the credit did not cover", () => {
    let target: HTMLElement;
    let card: BrickSearchCard | undefined;
    const buttons = () => [...target.querySelectorAll("button")];
    async function show(data: unknown) {
        game.read.mockResolvedValue(data);
        card = new BrickSearchCard({ target });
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

    it("offers their own search account first and opens the Search Apps list, whatever Usage says", async () => {
        await show({ ...legacy, apps: { ...balance, canAskForMore: false } });
        expect(target.textContent).toContain("How do you want to carry on?");
        expect(buttons()[0].textContent).toBe("Use my own search account");
        expect(target.querySelector('[data-testid="brickSearchAsk"]')).toBeNull();
        buttons()[0].click();
        expect(game.openApps).toHaveBeenCalledWith({ group: "search" });
    });

    it("asks for more only while it can be asked, once, from their own tap, for Apps credit", async () => {
        await show({ ...legacy, apps: { ...balance, canAskForMore: true } });
        expect(buttons().map((button) => button.textContent)).toEqual(["Use my own search account", "Ask for more"]);
        game.send.mockResolvedValue({ status: "asked", created: true, askedAt: renewal });
        (target.querySelector('[data-testid="brickSearchAsk"]') as HTMLButtonElement).click();
        await tick();
        expect(game.send).toHaveBeenCalledOnce();
        expect(game.send).toHaveBeenCalledWith("apps");
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("never asks for computer time, and says it was asked once the ask is on record", async () => {
        await show({
            ...legacy,
            computer: { ...legacy.computer, canAskForMore: true, left: 0 },
            apps: { ...balance, canAskForMore: false, asked: true },
        });
        expect(target.querySelector('[data-testid="brickSearchAsk"]')).toBeNull();
        expect((target.querySelector('[data-testid="brickSearchAsked"]') as HTMLButtonElement).disabled).toBe(true);
        expect(game.send).not.toHaveBeenCalled();
    });

    it("is drawn in Arabic, right to left, with the same two choices", async () => {
        setLocale("ar-SA");
        await show({ ...legacy, apps: { ...balance, canAskForMore: true } });
        expect(target.querySelector("section")!.getAttribute("dir")).toBe("rtl");
        expect(buttons().map((button) => button.textContent)).toEqual(["استخدام حساب البحث الخاص بي", "طلب المزيد"]);
    });
});
