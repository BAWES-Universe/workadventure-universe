import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

// The page reads the game's settings as it loads
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

const mocks = vi.hoisted(() => ({
    api: {
        isInitialized: vi.fn(() => true),
        getBotUsage: vi.fn(),
        getBotAiOptions: vi.fn(),
        getMyAiKeys: vi.fn(() => Promise.resolve([])),
        getAvailableAIProviders: vi.fn(() => Promise.resolve([])),
        getBot: vi.fn(),
        getBotPermissions: vi.fn(() => Promise.resolve({ rules: [], everyone: { canChat: true } })),
        getBotTelemetry: vi.fn(() => Promise.resolve({ on: true, universeHides: false })),
        getBotMcpServers: vi.fn(() => Promise.resolve([])),
        // The Voice group is left out for someone Orbit doesn't let manage the bot's voice
        getBotVoice: vi.fn(() => Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 }))),
        updateBot: vi.fn((id: string, data: object) => Promise.resolve({ id, ...data })),
        // The memory groups clear what they hold when who is signed in changes
        onIdentityChange: vi.fn(),
    },
}));

vi.mock("../services/BotApiService", () => ({ botApiService: mocks.api }));
// The rest of the game stays out of it
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: new Proxy({}, { get: () => () => undefined }),
}));
// A Brick's page opens its chat from Goals and tasks; this page is no Brick's
vi.mock("../../../Chat/Bricks/BrickChat", () => ({ openBrickChat: () => Promise.resolve(undefined) }));
// A Brick's Apps row reads the person's apps, which asks whether they are signed in
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../admin-api/index", () => ({ canOpenOrbit: () => false, openOrbitPage: () => {} }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { BotData } from "../types";
import { readBotUsage } from "../usageModel";
import { botPreviewsStore } from "../stores/BotEditorStore";
import { brickAnswersChanged } from "../../../Chat/Bots/BotAnswers";
import BotDetailView from "./BotDetailView.svelte";

const bot: BotData = {
    id: "b1",
    name: "Tinyfish Researcher",
    characterTexture: "",
    behaviorType: "idle",
    behaviorConfig: { behaviorType: "idle", assignedSpace: { center: { x: 0, y: 0 }, radius: 0 } },
    aiProviderRef: "universe-ai",
    chatInstructions: "",
    enabled: true,
};

const usage = {
    range: "7d",
    timeZone: "UTC",
    days: ["2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27", "2026-10-28"],
    hasUsage: true,
    viewerIsMaker: true,
    totals: { replies: 2, people: 0, tokens: 46400 },
    channels: { dm: 0, nearby: 0, notSplit: 2 },
    perDay: [
        { day: "2026-10-22", dm: 0, nearby: 0, notSplit: 0 },
        { day: "2026-10-23", dm: 0, nearby: 0, notSplit: 0 },
        { day: "2026-10-24", dm: 0, nearby: 0, notSplit: 0 },
        { day: "2026-10-25", dm: 0, nearby: 0, notSplit: 0 },
        { day: "2026-10-26", dm: 0, nearby: 0, notSplit: 1 },
        { day: "2026-10-27", dm: 0, nearby: 0, notSplit: 1 },
        { day: "2026-10-28", dm: 0, nearby: 0, notSplit: 0 },
    ],
    people: [],
    guests: { count: 0, replies: 0, dm: 0, nearby: 0, notSplit: 0 },
    ranOn: [
        {
            kind: "universe-ai",
            name: null,
            replies: 2,
            tokens: 46400,
            costMicros: null,
            unpricedReplies: 2,
            firstAt: "2026-10-26T10:00:00Z",
            lastAt: "2026-10-27T10:00:00Z",
        },
    ],
    keyProblem: null,
    limits: {
        universeAi: { signedIn: 30, guest: 10, guestPool: 200, windowHours: 5 },
        botLimit: null,
        botLimitWindowHours: 24,
        ranOut: { universeAi: 0, botLimit: 0 },
        askedMaker: 0,
    },
};

async function settle(): Promise<void> {
    // The page's reads answer one after the other: a few rounds let all of them land
    await [1, 2, 3, 4, 5].reduce(
        (done) =>
            done
                .then(
                    () =>
                        new Promise<void>((resolve) => {
                            setTimeout(resolve, 5);
                        })
                )
                .then(() => tick()),
        Promise.resolve()
    );
}

/**
 * What Orbit says the bot can run on. It counts how often the page reads it: the page reads it once each time it is
 * handed on, so a page that hands it on without end (#1540) stops the test with an error instead of freezing it.
 */
let reads = 0;
function aiOptions() {
    return {
        current: "universe-ai",
        get universeAi() {
            if (++reads > 500) throw new Error("The bot page keeps handing the AI options around without end");
            return { available: true, limits: { reply: 32000, steps: 30 } };
        },
        maker: { id: "me", name: "Khalid" },
        viewerIsMaker: true,
        keys: [],
        currentKey: null,
        providers: null,
    };
}

function openPage(): { target: HTMLElement; view: BotDetailView } {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const view = new BotDetailView({ target, props: { bot, onSave: () => {}, onDelete: () => {} } });
    return { target, view };
}

describe("the bot page (#1540)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        reads = 0;
        mocks.api.getBotUsage.mockImplementation(() => Promise.resolve(readBotUsage(usage)));
        mocks.api.getBotAiOptions.mockImplementation(() => Promise.resolve(aiOptions()));
    });
    afterEach(() => {
        document.body.innerHTML = "";
    });

    it("opens with what the bot can run on loaded, and stays responsive", async () => {
        const { target, view } = openPage();
        await settle();
        expect(mocks.api.getBotAiOptions).toHaveBeenCalled();
        expect(reads).toBeGreaterThan(0);
        expect(reads).toBeLessThan(50);
        expect(target.querySelector("[data-testid='bot-page-group-mind']")).not.toBeNull();
        expect(target.querySelector("[data-testid='bot-page-group-tools']")).not.toBeNull();
        view.$destroy();
    });

    it("shows Usage closed, and opens it on a tap", async () => {
        const { target, view } = openPage();
        await settle();
        const head = target.querySelector<HTMLButtonElement>("[data-testid='bot-page-group-usage'] button");
        expect(head?.getAttribute("aria-expanded")).toBe("false");
        expect(target.querySelector("[data-testid='bot-usage-chart']")).toBeNull();
        head?.click();
        await tick();
        expect(head?.getAttribute("aria-expanded")).toBe("true");
        expect(target.querySelector("[data-testid='bot-usage-chart']")).not.toBeNull();
        // Closed again, so the next page opens with every group closed
        head?.click();
        await tick();
        view.$destroy();
    });
});

describe("renaming a bot while its name is being saved", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        reads = 0;
        mocks.api.getBotUsage.mockImplementation(() => Promise.resolve(readBotUsage(usage)));
        mocks.api.getBotAiOptions.mockImplementation(() => Promise.resolve(aiOptions()));
        mocks.api.updateBot.mockClear();
        botPreviewsStore.set(new Map([[bot.id, bot]]));
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.innerHTML = "";
    });

    function type(target: HTMLElement, name: string) {
        const input = target.querySelector<HTMLInputElement>("[data-testid='bot-name']");
        if (!input) throw new Error("no name box");
        input.value = name;
        input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    it("saves the name the page shows when a save ends, so B and back to A while B was on its way does not leave B in Orbit", async () => {
        const { target, view } = openPage();
        await settle();
        vi.useFakeTimers();

        let answerFirst: () => void = () => {};
        mocks.api.updateBot.mockImplementationOnce(
            (id: string, data: object) =>
                new Promise((resolve) => {
                    answerFirst = () => resolve({ id, ...data });
                })
        );
        type(target, "Tinyfish B");
        await vi.advanceTimersByTimeAsync(1000);
        expect(mocks.api.updateBot).toHaveBeenCalledTimes(1);
        expect(mocks.api.updateBot).toHaveBeenLastCalledWith("b1", { name: "Tinyfish B" });

        // Back to the name Orbit had, before the answer to B
        type(target, "Tinyfish Researcher");
        await vi.advanceTimersByTimeAsync(1000);
        answerFirst();
        await vi.advanceTimersByTimeAsync(1000);

        expect(mocks.api.updateBot).toHaveBeenCalledTimes(2);
        expect(mocks.api.updateBot).toHaveBeenLastCalledWith("b1", { name: "Tinyfish Researcher" });
        view.$destroy();
    });

    it("does not start a save from a page that was closed, when the save that was out ends after it", async () => {
        const { target, view } = openPage();
        await settle();
        vi.useFakeTimers();

        let answerFirst: () => void = () => {};
        mocks.api.updateBot.mockImplementationOnce(
            (id: string, data: object) =>
                new Promise((resolve) => {
                    answerFirst = () => resolve({ id, ...data });
                })
        );
        type(target, "Tinyfish B");
        await vi.advanceTimersByTimeAsync(1000);
        expect(mocks.api.updateBot).toHaveBeenCalledTimes(1);
        // Another name typed while B is on its way, and the page closed: closing saves it
        type(target, "Tinyfish C");
        view.$destroy();
        await vi.advanceTimersByTimeAsync(10);
        expect(mocks.api.updateBot).toHaveBeenCalledTimes(2);
        // B's answer comes after the page is gone: nothing more is saved from it (a page opened since may have saved its own)
        answerFirst();
        await vi.advanceTimersByTimeAsync(5000);
        expect(mocks.api.updateBot).toHaveBeenCalledTimes(2);
    });
});

describe("how much a Brick says, read again while it changes", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    beforeEach(() => {
        reads = 0;
        mocks.api.getBotUsage.mockImplementation(() => Promise.resolve(readBotUsage(usage)));
        mocks.api.getBotAiOptions.mockImplementation(() => Promise.resolve(aiOptions()));
        mocks.api.getBot.mockReset();
        brickAnswersChanged.set(0);
    });
    afterEach(() => {
        document.body.innerHTML = "";
    });

    const saying = (answerLength: "match" | "short" | "full", id = bot.id): BotData => ({
        ...bot,
        id,
        behaviorConfig: { ...bot.behaviorConfig, answerLength },
    });

    /** Holds each read until the test answers it, in whatever order it likes. */
    function heldReads() {
        const answers: Array<(value: BotData) => void> = [];
        mocks.api.getBot.mockImplementation(
            () =>
                new Promise<BotData>((resolve) => {
                    answers.push(resolve);
                })
        );
        return answers;
    }

    async function openPersonality() {
        const target = document.createElement("div");
        document.body.appendChild(target);
        const save = vi.fn(() => Promise.resolve(true));
        const view = new BotDetailView({
            target,
            props: { bot: saying("match"), onSave: () => {}, onDelete: () => {}, brick: { save } as never },
        });
        await settle();
        const choice = (id: string) => target.querySelector<HTMLButtonElement>(`[data-testid='bot-answer-${id}']`);
        const chosen = () =>
            ["match", "short", "full"].find((id) => choice(id)?.getAttribute("aria-checked") === "true");
        const answers = heldReads();
        target.querySelector<HTMLButtonElement>("[data-testid='bot-page-group-say'] button")?.click();
        await settle();
        const close = async () => {
            // Closed again, so the next page opens with every group closed
            target.querySelector<HTMLButtonElement>("[data-testid='bot-page-group-say'] button")?.click();
            await tick();
            view.$destroy();
        };
        return { view, save, choice, chosen, answers, close };
    }

    it("takes a read nothing has overtaken", async () => {
        const page = await openPersonality();
        page.answers[0](saying("full"));
        await settle();
        expect(page.chosen()).toBe("full");
        expect(page.save).not.toHaveBeenCalled();
        await page.close();
    });

    it("keeps what the newer read said when an older one answers after it", async () => {
        const page = await openPersonality();
        // Changed in the chat while the first read is still out
        brickAnswersChanged.update((n) => n + 1);
        await settle();
        expect(page.answers).toHaveLength(2);
        page.answers[1](saying("full"));
        await settle();
        page.answers[0](saying("short"));
        await settle();
        expect(page.chosen()).toBe("full");
        expect(page.save).not.toHaveBeenCalled();
        await page.close();
    });

    it("waits with a read until the choices queued here are saved", async () => {
        const page = await openPersonality();
        page.answers[0](saying("match"));
        await settle();
        const saves: Array<(saved: boolean) => void> = [];
        page.save.mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    saves.push(resolve);
                })
        );
        page.choice("short")?.click();
        await settle();
        page.choice("full")?.click();
        await settle();
        brickAnswersChanged.update((n) => n + 1);
        await settle();
        expect(page.answers).toHaveLength(1);
        saves[0](true);
        await settle();
        expect(page.chosen()).toBe("full");
        saves[1](true);
        await settle();
        expect(page.answers).toHaveLength(2);
        page.answers[1](saying("full"));
        await settle();
        expect(page.chosen()).toBe("full");
        await page.close();
    });

    it("keeps a choice made and saved here when a read from before it answers", async () => {
        const page = await openPersonality();
        page.choice("short")?.click();
        await settle();
        expect(page.save).toHaveBeenCalledWith({ behaviorConfig: { answerLength: "short" } });
        page.answers[0](saying("full"));
        await settle();
        expect(page.chosen()).toBe("short");
        await page.close();
    });

    it("keeps a saved choice: nothing is read while it is being saved, and an older read answering late is left", async () => {
        const page = await openPersonality();
        let saved: (value: boolean) => void = () => {};
        page.save.mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    saved = resolve;
                })
        );
        page.choice("short")?.click();
        await settle();
        brickAnswersChanged.update((n) => n + 1);
        await settle();
        expect(page.answers).toHaveLength(1);
        saved(true);
        await settle();
        expect(page.answers).toHaveLength(2);
        page.answers[1](saying("short"));
        await settle();
        page.answers[0](saying("match"));
        await settle();
        expect(page.chosen()).toBe("short");
        await page.close();
    });

    it("leaves another Brick's page alone when a read for the one before answers", async () => {
        const page = await openPersonality();
        page.view.$set({ bot: saying("short", "b2") });
        await settle();
        page.view.$set({ bot: saying("match") });
        await settle();
        page.answers[0](saying("full"));
        await settle();
        expect(page.chosen()).toBe("match");
        await page.close();
    });
});
