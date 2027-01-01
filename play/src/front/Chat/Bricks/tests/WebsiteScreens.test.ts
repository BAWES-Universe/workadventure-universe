import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebsiteView } from "../Website";

const game = vi.hoisted(() => ({
    getBrickWebsite: vi.fn<(brickId: string) => Promise<unknown>>(),
    saveBrickWebsite: vi.fn<(brickId: string, change: object) => Promise<unknown>>(),
    checkBrickWebsiteSite: vi.fn<(brickId: string, site: string) => Promise<unknown>>(),
    askBrickWebsiteReplies: vi.fn<(brickId: string, lang: string) => Promise<unknown>>(),
    getBrickWebsiteChats: vi.fn<(brickId: string, before?: string) => Promise<unknown>>(),
    getBrickWebsiteChat: vi.fn<(brickId: string, visitorId: string) => Promise<unknown>>(),
    carryOnBrickWebsiteChat: vi.fn<(brickId: string, visitorId: string) => Promise<unknown>>(),
    ensureBrickChat: vi.fn<(brickId: string) => Promise<boolean>>(),
    openBrickChat: vi.fn<(brickId: string) => Promise<void>>(),
    openOrbitPage: vi.fn<(path: string) => void>(),
    openUsagePage: vi.fn<() => void>(),
    identityListeners: new Set<() => void>(),
    onIdentityChange(listener: () => void): () => void {
        game.identityListeners.add(listener);
        return () => game.identityListeners.delete(listener);
    },
}));
// The tests run Svelte's server build, where onMount does nothing; the screens read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({ botApiService: game }));
vi.mock("../../../external-modules/admin-api/index", () => ({
    canOpenOrbit: () => true,
    openOrbitPage: game.openOrbitPage,
}));
vi.mock("../BrickChat", () => ({ ensureBrickChat: game.ensureBrickChat, openBrickChat: game.openBrickChat }));
vi.mock("../OpenUsage", () => ({ openUsagePage: game.openUsagePage }));
vi.mock("../../../Stores/ModalStore", async () => {
    const store = await import("svelte/store");
    return { modalVisibilityStore: store.writable(false) };
});
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});
vi.mock("../../../Stores/MapEditorStore", async () => {
    const store = await import("svelte/store");
    return { mapEditorVisibilityStore: store.writable(false) };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import BrickVisitorsPage from "../BrickVisitorsPage.svelte";
import BrickWebsitePage from "../BrickWebsitePage.svelte";
import BrickWebsiteRows from "../BrickWebsiteRows.svelte";
import { forgetBrickWebsites } from "../Website";

const view = (over: Partial<WebsiteView> = {}): WebsiteView => ({
    brick: { id: "b1", name: "Lumen" },
    saved: true,
    snippet: '<script async src="https://orbit.example/brick.js" data-brick="pub_1"></script>',
    sites: [{ site: "https://a.example", host: "a.example", check: null }],
    companyName: "",
    defaultCompanyName: "Sam",
    hello: "",
    questions: [],
    linkLabel: "",
    linkUrl: "",
    instructions: "",
    notes: [],
    pages: [],
    privacyUrl: "",
    filesOn: false,
    payer: null,
    keyId: null,
    keys: [],
    perVisitorReplies: 20,
    perVisitorSeconds: 240,
    totalReplies: null,
    totalHours: null,
    fileMbPerVisitor: null,
    fileMbTotal: null,
    keepMonths: 12,
    problem: "no-payer",
    allowance: { out: false, resetsAt: null, asked: false },
    chats: { total: 0, asking: 0 },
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

describe("the owner's website screens (item 73)", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        vi.clearAllMocks();
        forgetBrickWebsites();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.ensureBrickChat.mockResolvedValue(true);
        game.openBrickChat.mockResolvedValue(undefined);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
    });

    const byId = <T extends HTMLElement = HTMLElement>(id: string) => target.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const text = () => (target.textContent ?? "").replace(/\s+/g, " ");

    async function website(over: Partial<WebsiteView> = {}) {
        game.getBrickWebsite.mockResolvedValue(view(over));
        page = new BrickWebsitePage({ target, props: { botId: "b1", name: "Lumen", onBack: () => undefined } });
        await settle();
    }

    const total = { totalReplies: 100, totalHours: 24 };
    const typeIn = (id: string, value: string) => {
        const field = byId<HTMLInputElement>(id) as HTMLInputElement;
        field.value = value;
        field.dispatchEvent(new Event("input"));
    };

    const noVisitorLimit = { perVisitorReplies: null, perVisitorSeconds: null };

    it("starts a new website at 20 messages in 240 seconds without choosing a payer or a total", async () => {
        await website({ ...noVisitorLimit, saved: false, sites: [], snippet: null, problem: "no-sites" });
        expect(byId<HTMLInputElement>("websitePerVisitorReplies")?.value).toBe("20");
        expect(byId<HTMLInputElement>("websitePerVisitorSeconds")?.value).toBe("240");
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
        byId("websitePayUniverse")?.click();
        await settle();
        expect(byId<HTMLInputElement>("websiteTotalReplies")?.value).toBe("");
        expect(byId<HTMLInputElement>("websiteTotalHours")?.value).toBe("");
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        typeIn("websiteTotalReplies", "100");
        typeIn("websiteTotalHours", "24");
        const change = { payer: "universe-ai" as const, perVisitorReplies: 20, perVisitorSeconds: 240, ...total };
        game.saveBrickWebsite.mockResolvedValue(view(change));
        byId("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite.mock.calls).toEqual([["b1", change]]);
    });

    it.each([
        ["websitePerVisitorReplies", "7", { perVisitorReplies: 7, perVisitorSeconds: 240 }],
        ["websitePerVisitorSeconds", "60", { perVisitorReplies: 20, perVisitorSeconds: 60 }],
    ] as const)("lets the owner change %s alone without selecting who pays", async (field, value, pair) => {
        await website({ ...noVisitorLimit, saved: false, sites: [], snippet: null, problem: "no-sites" });
        game.saveBrickWebsite.mockResolvedValue(view(pair));
        typeIn(field, value);
        byId(field)?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite.mock.calls).toEqual([["b1", pair]]);
        expect(byId<HTMLInputElement>("websitePerVisitorReplies")?.value).toBe(String(pair.perVisitorReplies));
        expect(byId<HTMLInputElement>("websitePerVisitorSeconds")?.value).toBe(String(pair.perVisitorSeconds));
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
    });

    it.each(["universe-ai", "own-key"] as const)("holds %s until the owner types both limits", async (payer) => {
        const key = { id: "k1", name: "My key", model: null, down: false };
        await website({ ...noVisitorLimit, keys: [key] });
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websiteFiles")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePerVisitorReplies")?.value).toBe("");
        expect(byId<HTMLInputElement>("websitePerVisitorSeconds")?.value).toBe("");
        byId(payer === "own-key" ? "websitePayKey" : "websitePayUniverse")?.click();
        await settle();
        typeIn("websiteTotalReplies", "100");
        typeIn("websiteTotalHours", "24");
        byId("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        typeIn("websitePerVisitorReplies", "7");
        byId("websitePerVisitorReplies")?.dispatchEvent(new Event("change"));
        byId("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        typeIn("websitePerVisitorSeconds", "60");
        byId("websitePerVisitorSeconds")?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        const change = {
            payer,
            ...(payer === "own-key" ? { keyId: key.id } : {}),
            perVisitorReplies: 7,
            perVisitorSeconds: 60,
            ...total,
        };
        game.saveBrickWebsite.mockResolvedValue(view({ ...change, problem: null }));
        byId("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite.mock.calls).toEqual([["b1", change]]);
        expect(byId("websiteTotalReplies")).toBeNull();
    });

    it("waits for a missing visitor limit even with a total, and drops a cancelled payer", async () => {
        await website({ ...noVisitorLimit, ...total });
        byId("websitePayUniverse")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(byId<HTMLInputElement>("websiteTotalReplies")?.value).toBe("100");
        typeIn("websitePerVisitorReplies", "7");
        target.querySelector<HTMLButtonElement>(".bw-editor button[type=button]")?.click();
        await settle();
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePerVisitorReplies")?.value).toBe("");
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
    });

    it("can set the visitor pair before picking a payer, starting with the window", async () => {
        await website(noVisitorLimit);
        const pair = { perVisitorReplies: 7, perVisitorSeconds: 60 };
        game.saveBrickWebsite.mockResolvedValue(view(pair));
        typeIn("websitePerVisitorSeconds", "60");
        byId("websitePerVisitorSeconds")?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        typeIn("websitePerVisitorReplies", "7");
        byId("websitePerVisitorReplies")?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite.mock.calls).toEqual([["b1", pair]]);
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
    });

    it("asks for the total at the moment who pays is picked, with nothing filled in, and saves both together", async () => {
        const key = { id: "k1", name: "My key", model: "m1", down: false };
        await website({ keys: [key] });
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(byId<HTMLInputElement>("websiteTotalReplies")?.value).toBe("");
        expect(byId<HTMLInputElement>("websiteTotalHours")?.value).toBe("");
        expect(text()).toContain("Universe doesn't limit what your key costs you");
        expect(text()).not.toContain("Bounded by");
        byId<HTMLButtonElement>("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();

        game.saveBrickWebsite.mockResolvedValue(view({ keys: [key], payer: "own-key", keyId: "k1", ...total }));
        typeIn("websiteTotalReplies", "100");
        typeIn("websiteTotalHours", "24");
        byId<HTMLButtonElement>("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite).toHaveBeenCalledWith("b1", { payer: "own-key", keyId: "k1", ...total });
        expect(byId("websiteTotalReplies")).toBeNull();
    });

    it("asks how much space files may take before it turns them on", async () => {
        await website();
        byId<HTMLInputElement>("websiteFiles")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(byId<HTMLInputElement>("websiteFiles")?.checked).toBe(false);
        game.saveBrickWebsite.mockResolvedValue(view({ filesOn: true, fileMbPerVisitor: 50, fileMbTotal: 500 }));
        typeIn("websiteFileMbPerVisitor", "50");
        typeIn("websiteFileMbTotal", "500");
        byId<HTMLButtonElement>("websiteSave")?.click();
        await settle();
        expect(game.saveBrickWebsite).toHaveBeenCalledWith("b1", {
            filesOn: true,
            fileMbPerVisitor: 50,
            fileMbTotal: 500,
        });
        expect(byId("websiteEditFileSpace")?.textContent).toContain("50 MB per visitor");
    });

    it("leaves files off when they are switched off with the space still open", async () => {
        await website({ filesOn: true, fileMbPerVisitor: 50, fileMbTotal: 500 });
        byId("websiteEditFileSpace")?.click();
        await settle();
        expect(byId("websiteFileMbTotal")).not.toBeNull();
        game.saveBrickWebsite.mockResolvedValue(view({ filesOn: false, fileMbPerVisitor: 50, fileMbTotal: 500 }));
        byId<HTMLInputElement>("websiteFiles")?.click();
        await settle();
        expect(byId("websiteFileMbTotal")).toBeNull();
        expect(game.saveBrickWebsite.mock.calls.map((call) => call[1])).toEqual([{ filesOn: false }]);
    });

    it("picks nobody to pay until the owner does", async () => {
        await website(total);
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(false);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
        expect(text()).toContain("Visitors aren't answered until you choose");
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();

        game.saveBrickWebsite.mockResolvedValue(view({ payer: "universe-ai", problem: null }));
        byId<HTMLInputElement>("websitePayUniverse")?.click();
        await settle();
        expect(game.saveBrickWebsite).toHaveBeenCalledWith("b1", { payer: "universe-ai" });
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(true);
    });

    it("saves nothing for 'Your own key' with no key, and opens AI keys to connect one", async () => {
        await website();
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(text()).toContain("No key connected yet");
        byId("websiteConnectKey")?.click();
        expect(game.openOrbitPage).toHaveBeenCalledWith("/admin/you/ai-keys");
    });

    it("saves the one key when 'Your own key' is chosen, and waits for a pick among several", async () => {
        const key = { id: "k1", name: "My key", model: "m1", down: false };
        await website({ keys: [key], ...total });
        game.saveBrickWebsite.mockResolvedValue(view({ keys: [key], payer: "own-key", keyId: "k1", problem: null }));
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        expect(game.saveBrickWebsite).toHaveBeenCalledWith("b1", { payer: "own-key", keyId: "k1" });

        page?.$destroy();
        forgetBrickWebsites();
        game.saveBrickWebsite.mockClear();
        await website({ keys: [key, { ...key, id: "k2", name: "Other" }], ...total });
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(all("websiteKey")).toHaveLength(2);
    });

    it("shows who pays as Orbit has it when a change of payer is turned down", async () => {
        const key = { id: "k1", name: "My key", model: "m1", down: false };
        await website({ keys: [key], payer: "universe-ai", problem: null, ...total });
        game.saveBrickWebsite.mockRejectedValue(new Error("refused"));
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        expect(byId<HTMLInputElement>("websitePayUniverse")?.checked).toBe(true);
        expect(byId<HTMLInputElement>("websitePayKey")?.checked).toBe(false);
    });

    it("reads the keys again when Orbit closes, also after the window was left and come back to", async () => {
        const { modalVisibilityStore } = await import("../../../Stores/ModalStore");
        const orbit = modalVisibilityStore as unknown as { set: (open: boolean) => void };
        await website();
        byId<HTMLInputElement>("websitePayKey")?.click();
        await settle();
        byId("websiteConnectKey")?.click();
        orbit.set(true);
        window.dispatchEvent(new Event("focus"));
        await settle();
        expect(game.getBrickWebsite).toHaveBeenCalledTimes(1);
        orbit.set(false);
        await settle();
        expect(game.getBrickWebsite).toHaveBeenCalledTimes(2);
    });

    it("says the allowance is used up, asks for more once, and says it was asked", async () => {
        await website({ payer: "universe-ai", problem: null, allowance: { out: true, resetsAt: null, asked: false } });
        expect(byId("websiteOut")?.textContent).toContain("You've used your Universe AI replies for now");
        game.askBrickWebsiteReplies.mockResolvedValue({ asked: true });
        game.getBrickWebsite.mockResolvedValue(
            view({ payer: "universe-ai", problem: null, allowance: { out: true, resetsAt: null, asked: true } })
        );
        byId("websiteAskMore")?.click();
        await settle();
        expect(game.askBrickWebsiteReplies).toHaveBeenCalledWith("b1", "en");
        expect(byId("websiteOut")?.textContent).toContain("You asked for more");
        expect(byId("websiteAskMore")).toBeNull();
    });

    it("makes the chat a visitor's request is told in, once the Brick has a site", async () => {
        await website({ sites: [] });
        expect(game.ensureBrickChat).not.toHaveBeenCalled();
        page?.$destroy();
        forgetBrickWebsites();
        await website();
        expect(game.ensureBrickChat).toHaveBeenCalledWith("b1");
    });

    it("asks for that chat again after a change when it could not be made, and no more once it is there", async () => {
        game.ensureBrickChat.mockResolvedValueOnce(false);
        game.saveBrickWebsite.mockResolvedValue(view({ keepMonths: 3 }));
        await website();
        expect(game.ensureBrickChat).toHaveBeenCalledTimes(1);
        typeIn("websiteKeepMonths", "3");
        byId("websiteKeepMonths")?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.ensureBrickChat).toHaveBeenCalledTimes(2);
        game.saveBrickWebsite.mockResolvedValue(view({ keepMonths: 4 }));
        typeIn("websiteKeepMonths", "4");
        byId("websiteKeepMonths")?.dispatchEvent(new Event("change"));
        await settle();
        expect(game.ensureBrickChat).toHaveBeenCalledTimes(2);
    });

    it("keeps what was typed as the total when the save is turned down", async () => {
        await website(total);
        game.saveBrickWebsite.mockRejectedValue(new Error("down"));
        byId("websiteEditTotal")?.click();
        await settle();
        typeIn("websiteTotalReplies", "250");
        byId("websiteSave")?.click();
        await settle();
        expect(byId<HTMLInputElement>("websiteTotalReplies")?.value).toBe("250");
    });

    it("takes no other limit while one is being saved", async () => {
        await website();
        let saved: (answer: ReturnType<typeof view>) => void = () => undefined;
        game.saveBrickWebsite.mockReturnValue(
            new Promise((resolve) => {
                saved = resolve;
            })
        );
        const inputs = () =>
            ["websitePerVisitorReplies", "websitePerVisitorSeconds", "websiteKeepMonths"].map(
                (id) => (byId<HTMLInputElement>(id) as HTMLInputElement).readOnly
            );
        typeIn("websiteKeepMonths", "3");
        byId("websiteKeepMonths")?.dispatchEvent(new Event("change"));
        await settle();
        expect(inputs()).toEqual([true, true, true]);
        saved(view({ keepMonths: 3 }));
        await settle();
        expect(inputs()).toEqual([false, false, false]);
    });

    it("saves a changed limit and draws back a number that can't be taken", async () => {
        await website();
        game.saveBrickWebsite.mockResolvedValue(view({ keepMonths: 3 }));
        const months = () => byId<HTMLInputElement>("websiteKeepMonths") as HTMLInputElement;
        months().value = "0";
        months().dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite).not.toHaveBeenCalled();
        expect(months().value).toBe("12");
        months().value = "3";
        months().dispatchEvent(new Event("change"));
        await settle();
        expect(game.saveBrickWebsite).toHaveBeenCalledWith("b1", { keepMonths: 3 });
    });

    it("lists visitors' chats, opens one, and lets the Brick carry on", async () => {
        game.getBrickWebsite.mockResolvedValue(view());
        game.getBrickWebsiteChats.mockResolvedValue({
            chats: [
                {
                    id: "v1",
                    label: "Visitor 4F2A",
                    preview: "Which level?",
                    site: "a.example",
                    lastAt: new Date().toISOString(),
                    asking: true,
                    answered: true,
                },
                {
                    id: "v2",
                    label: "Visitor 9C01",
                    preview: "Are you open?",
                    site: "a.example",
                    lastAt: new Date().toISOString(),
                    asking: false,
                    answered: false,
                },
            ],
            next: null,
        });
        game.getBrickWebsiteChat.mockResolvedValue({
            id: "v1",
            label: "Visitor 4F2A",
            site: "a.example",
            email: "dana@mail.example",
            asking: true,
            sentAt: new Date().toISOString(),
            messages: [{ from: "visitor", text: "Which level?", files: ["report.pdf"], at: new Date().toISOString() }],
        });
        page = new BrickVisitorsPage({ target, props: { botId: "b1", name: "Lumen", onBack: () => undefined } });
        await settle();
        expect(byId("visitorRow")?.textContent).toContain("Asked for a person");
        // A question the Brick never answered is not said to be answered
        expect(all("visitorRow")[1].textContent).not.toContain("answered");
        byId("visitorRow")?.click();
        await settle();
        expect(byId("visitorEmail")?.textContent).toBe("dana@mail.example");
        expect(byId<HTMLAnchorElement>("visitorReply")?.getAttribute("href")).toBe("mailto:dana@mail.example");
        expect(byId("visitorMessage")?.textContent).toContain("report.pdf");
        byId("visitorOpenChat")?.click();
        expect(game.openBrickChat).toHaveBeenCalledWith("b1");

        game.carryOnBrickWebsiteChat.mockResolvedValue({ ok: true });
        byId("visitorCarryOn")?.click();
        await settle();
        expect(game.carryOnBrickWebsiteChat).toHaveBeenCalledWith("b1", "v1");
        expect(byId("visitorCarryOn")).toBeNull();
    });

    /** A save or a read that answers when the test says so. */
    const later = <T>() => {
        let answer: (value: T) => void = () => undefined;
        let fail: (error: Error) => void = () => undefined;
        const promise = new Promise<T>((resolve, reject) => {
            answer = resolve;
            fail = reject;
        });
        return { promise, answer, fail };
    };

    it("holds the notes and their buttons until the last save under way is answered", async () => {
        const first = later<WebsiteView>();
        const second = later<WebsiteView>();
        game.saveBrickWebsite.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        await website({ notes: ["Open at nine"] });
        byId("websiteEditMaterial")?.click();
        await settle();
        const note = () => byId<HTMLTextAreaElement>("websiteNote") as HTMLTextAreaElement;
        const add = () => byId<HTMLButtonElement>("websiteAddNote") as HTMLButtonElement;
        const remove = () => byId<HTMLButtonElement>("websiteRemoveNote") as HTMLButtonElement;
        expect([note().readOnly, add().disabled, remove().disabled]).toEqual([false, false, false]);
        byId("websiteSave")?.click();
        typeIn("websiteKeepMonths", "3");
        byId("websiteKeepMonths")?.dispatchEvent(new Event("change"));
        await settle();
        expect([note().readOnly, add().disabled, remove().disabled]).toEqual([true, true, true]);
        second.answer(view({ notes: ["Open at nine"], keepMonths: 3 }));
        await settle();
        // The notes are still on their way
        expect([note().readOnly, add().disabled, remove().disabled]).toEqual([true, true, true]);
        first.answer(view({ notes: ["Open at nine"], keepMonths: 3 }));
        await settle();
        expect(byId("websiteNote")).toBeNull();
    });

    it("holds the typed numbers while they are being saved", async () => {
        const saved = later<WebsiteView>();
        game.saveBrickWebsite.mockReturnValue(saved.promise);
        await website(total);
        byId("websiteEditTotal")?.click();
        await settle();
        typeIn("websiteTotalReplies", "250");
        byId("websiteSave")?.click();
        await settle();
        expect(byId<HTMLInputElement>("websiteTotalReplies")?.readOnly).toBe(true);
        expect(byId<HTMLInputElement>("websiteTotalHours")?.readOnly).toBe(true);
        saved.answer(view({ ...total, totalReplies: 250 }));
        await settle();
        expect(byId("websiteTotalReplies")).toBeNull();
    });

    const oneChat = {
        chats: [
            {
                id: "v1",
                label: "Visitor 4F2A",
                preview: "Which level?",
                site: "a.example",
                lastAt: new Date().toISOString(),
                asking: true,
                answered: true,
            },
        ],
        next: null,
    };
    const askingChat = {
        id: "v1",
        label: "Visitor 4F2A",
        site: "a.example",
        email: null,
        asking: true,
        sentAt: new Date().toISOString(),
        messages: [],
    };

    it("keeps the visitor identifier in the Arabic list and chat header", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            game.getBrickWebsiteChats.mockResolvedValue(oneChat);
            game.getBrickWebsiteChat.mockResolvedValue(askingChat);
            page = new BrickVisitorsPage({ target, props: { botId: "b1", name: "Brick", onBack: () => undefined } });
            await settle();
            expect(byId("visitorRow")?.textContent).toContain("زائر 4F2A");
            byId("visitorRow")?.click();
            await settle();
            expect(byId("brickVisitorChat")?.textContent).toContain("زائر 4F2A");
        } finally {
            setLocale("en-US");
        }
    });

    it("says when older chats could not be loaded, and adds them once on another try", async () => {
        game.getBrickWebsite.mockResolvedValue(view());
        game.getBrickWebsiteChats.mockResolvedValue({ ...oneChat, next: "after-v1" });
        page = new BrickVisitorsPage({ target, props: { botId: "b1", name: "Lumen", onBack: () => undefined } });
        await settle();
        const rows = () => target.querySelectorAll('[data-testid="visitorRow"]').length;

        game.getBrickWebsiteChats.mockRejectedValueOnce(new Error("offline"));
        byId("visitorsMore")?.click();
        await settle();
        expect(byId("visitorsMoreFailed")?.getAttribute("role")).toBe("alert");
        expect(byId("visitorsMore")?.textContent).toContain("Try again");
        expect(rows()).toBe(1);

        game.getBrickWebsiteChats.mockResolvedValue({
            chats: [...oneChat.chats, { ...oneChat.chats[0], id: "v2" }],
            next: null,
        });
        byId("visitorsMore")?.click();
        await settle();
        expect(game.getBrickWebsiteChats).toHaveBeenLastCalledWith("b1", "after-v1");
        expect(rows()).toBe(2);
        expect(byId("visitorsMoreFailed")).toBeNull();
        expect(byId("visitorsMore")).toBeNull();
    });

    it("drops the previous account's chats on an account change, also an answer still on its way", async () => {
        game.getBrickWebsite.mockResolvedValue(view());
        game.getBrickWebsiteChats.mockResolvedValue({ ...oneChat, next: "after-v1" });
        game.getBrickWebsiteChat.mockResolvedValue(askingChat);
        page = new BrickVisitorsPage({ target, props: { botId: "b1", name: "Lumen", onBack: () => undefined } });
        await settle();
        const older = later<unknown>();
        game.getBrickWebsiteChats.mockReturnValueOnce(older.promise);
        byId("visitorsMore")?.click();
        const read = later<typeof askingChat>();
        game.getBrickWebsiteChat.mockReturnValueOnce(read.promise);
        byId("visitorRow")?.click();
        await settle();

        game.getBrickWebsiteChats.mockResolvedValue({ chats: [], next: null });
        game.identityListeners.forEach((listener) => listener());
        read.answer(askingChat);
        older.answer(oneChat);
        await settle();
        expect(byId("brickVisitorChat")).toBeNull();
        expect(target.querySelectorAll('[data-testid="visitorRow"]')).toHaveLength(0);

        page.$destroy();
        page = undefined;
        expect(game.identityListeners.size).toBe(0);
    });

    it("reads a chat again when it was read while 'carry on' went through, and keeps a failure to its own look", async () => {
        game.getBrickWebsite.mockResolvedValue(view());
        game.getBrickWebsiteChats.mockResolvedValue(oneChat);
        game.getBrickWebsiteChat.mockResolvedValue(askingChat);
        page = new BrickVisitorsPage({ target, props: { botId: "b1", name: "Lumen", onBack: () => undefined } });
        await settle();
        const back = () => byId("brickVisitorChat")?.querySelector("button")?.click();
        byId("visitorRow")?.click();
        await settle();

        const carried = later<{ ok: boolean }>();
        game.carryOnBrickWebsiteChat.mockReturnValueOnce(carried.promise);
        byId("visitorCarryOn")?.click();
        back();
        await settle();
        const read = later<typeof askingChat>();
        game.getBrickWebsiteChat.mockReturnValueOnce(read.promise);
        game.getBrickWebsiteChat.mockResolvedValue({ ...askingChat, asking: false });
        game.getBrickWebsiteChat.mockClear();
        byId("visitorRow")?.click();
        carried.answer({ ok: true });
        await settle();
        read.answer(askingChat);
        await settle();
        expect(game.getBrickWebsiteChat).toHaveBeenCalledTimes(2);
        expect(byId("visitorCarryOn")).toBeNull();

        back();
        await settle();
        game.getBrickWebsiteChat.mockResolvedValue(askingChat);
        byId("visitorRow")?.click();
        await settle();
        const failing = later<{ ok: boolean }>();
        game.carryOnBrickWebsiteChat.mockReturnValueOnce(failing.promise);
        byId("visitorCarryOn")?.click();
        back();
        await settle();
        byId("visitorRow")?.click();
        await settle();
        failing.fail(new Error("down"));
        await settle();
        expect(byId("visitorChatProblem")).toBeNull();
    });

    it("puts both rows on the Brick page, and a Usage row only while the replies are used up", async () => {
        game.getBrickWebsite.mockResolvedValue(
            view({
                payer: "universe-ai",
                problem: null,
                allowance: { out: true, resetsAt: null, asked: false },
                chats: { total: 2, asking: 1 },
            })
        );
        const onOpenWebsite = vi.fn<() => void>();
        const onOpenChats = vi.fn<() => void>();
        page = new BrickWebsiteRows({
            target,
            props: { botId: "b1", name: "Lumen", enabled: true, onOpenWebsite, onOpenChats },
        });
        await settle();
        expect(text()).toContain("Can't answer visitors · allowance used up");
        expect(text()).toContain("1 asks for a person");
        expect(text()).toContain("Universe AI · used up");
        byId("bot-page-group-website")?.querySelector("button")?.click();
        byId("bot-page-group-visitors")?.querySelector("button")?.click();
        byId("bot-page-group-website-usage")?.querySelector("button")?.click();
        expect(onOpenWebsite).toHaveBeenCalled();
        expect(onOpenChats).toHaveBeenCalled();
        expect(game.openUsagePage).toHaveBeenCalled();
    });

    it("says the bubble is hidden as soon as the Brick is switched off on its page", async () => {
        game.getBrickWebsite.mockResolvedValue(view({ payer: "universe-ai", problem: null }));
        const nothing = () => undefined;
        page = new BrickWebsiteRows({
            target,
            props: { botId: "b1", name: "Lumen", enabled: false, onOpenWebsite: nothing, onOpenChats: nothing },
        });
        await settle();
        expect(text()).toContain("Hidden on your sites while Lumen is off");
    });

    // Orbit answers "off" first for a Brick that is off, whatever else its website still lacks
    it.each([
        ["who pays", {}, "Can't answer visitors · pick who pays"],
        ["the total", { payer: "universe-ai" as const }, "Can't answer visitors · set the total"],
        [
            "a key",
            { payer: "own-key" as const, keyId: "gone", totalReplies: 100, totalHours: 24 },
            "Can't answer visitors · no key",
        ],
        ["nothing", { payer: "universe-ai" as const, totalReplies: 100, totalHours: 24 }, "On 0 of 1 site"],
    ])("says what is missing (%s) once a Brick that was off is switched on", async (_what, over, said) => {
        game.getBrickWebsite.mockResolvedValue(view({ ...over, problem: "off" }));
        const nothing = () => undefined;
        page = new BrickWebsiteRows({
            target,
            props: { botId: "b1", name: "Lumen", enabled: true, onOpenWebsite: nothing, onOpenChats: nothing },
        });
        await settle();
        expect(text()).toContain(said);
    });
});
