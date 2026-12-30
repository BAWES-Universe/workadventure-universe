import { tick } from "svelte";
import { get, readable } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A Brick's page is the bot page, which reads the game's settings as it loads
vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

vi.hoisted(() => {
    // The page reads the uploader's address from the page's environment
    (globalThis as unknown as { window: { env: Record<string, string> } }).window.env = {
        UPLOADER_URL: "http://uploader.test",
        // A Brick's chat address is one on the game's own chat server
        MATRIX_DOMAIN: "chat.test",
    };
});
const game = vi.hoisted(() => ({
    ensureMyBrick: vi.fn<() => Promise<unknown>>(),
    listMyBricks: vi.fn<() => Promise<unknown>>(),
    setBrickEnabled: vi.fn<(brickId: string, enabled: boolean) => Promise<unknown>>(),
    openBrickChat: vi.fn<(brickId: string) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
    deleteMyBrick: vi.fn<(brickId: string) => Promise<unknown>>(),
    undoMyBrick: vi.fn<(brickId: string) => Promise<unknown>>(),
    tellBrickChanged: vi.fn<(brickId: string) => Promise<void>>(),
    getMyUsage: vi.fn<() => Promise<unknown>>(),
    getAllBrickItems: vi.fn<() => Promise<unknown>>(),
    getBrickItems: vi.fn<() => Promise<unknown>>(),
    tapBrickItem: vi.fn<(brickId: string, itemId: string, action: string) => Promise<unknown>>(),
    getMyApps: vi.fn<() => Promise<unknown>>(),
    getMyAppUniverses: vi.fn<() => Promise<unknown>>(),
    openModal: vi.fn<(component: unknown) => void>(),
    getBot: vi.fn<(brickId: string) => Promise<unknown>>(),
    changeMyBrick: vi.fn<(brickId: string, change: Record<string, unknown>) => Promise<unknown>>(),
    getRoomId: vi.fn<() => string | undefined>(),
    getBrickVisit: vi.fn<(brickId: string, roomUrl: string) => Promise<unknown>>(),
    startBrickVisit: vi.fn<(brickId: string, roomUrl: string) => Promise<unknown>>(),
    endBrickVisit: vi.fn<(brickId: string) => Promise<unknown>>(),
    syncVisitingBrick:
        vi.fn<(position?: { x: number; y: number }, options?: { ending?: boolean }) => Promise<boolean | undefined>>(),
    getBrickHome: vi.fn<(brickId: string) => Promise<unknown>>(),
    takeBrickOut: vi.fn<(brickId: string) => Promise<unknown>>(),
    notifyRoomEnter: vi.fn<(roomUrl: string) => Promise<void>>(),
    getBotAiOptions: vi.fn<(target: { botId?: string }) => Promise<unknown>>(),
    getAvailableAIProviders: vi.fn<(all?: boolean) => Promise<unknown[]>>(),
    getMyAiKeys: vi.fn<() => Promise<unknown>>(),
    getBotVoice: vi.fn<(brickId: string) => Promise<unknown>>(),
    getMyVoiceKeys: vi.fn<() => Promise<unknown>>(),
    getBotPermissions: vi.fn<(brickId: string) => Promise<unknown>>(),
}));
const looks = vi.hoisted(() => {
    // A tiny store, made before the modules load: the WOKAs the game offers a bot
    let value: unknown = null;
    const subscribers = new Set<(value: unknown) => void>();
    return {
        catalog: {
            subscribe(run: (value: unknown) => void) {
                subscribers.add(run);
                run(value);
                return () => subscribers.delete(run);
            },
            set(next: unknown) {
                value = next;
                subscribers.forEach((run) => run(value));
            },
        },
        ensure: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    };
});
// The tests run Svelte's server build, where onMount does nothing; the page reads the Bricks on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        ensureMyBrick: game.ensureMyBrick,
        // Nothing is being worked on: "Needs you" and "Working now" have their own tests (BrickWorkScreens.test.ts)
        getMyBrickWork: () => Promise.resolve({ cards: [] }),
        listMyBricks: game.listMyBricks,
        setBrickEnabled: game.setBrickEnabled,
        deleteMyBrick: game.deleteMyBrick,
        undoMyBrick: game.undoMyBrick,
        tellBrickChanged: game.tellBrickChanged,
        getBot: game.getBot,
        changeMyBrick: game.changeMyBrick,
        getRoomId: game.getRoomId,
        getBrickVisit: game.getBrickVisit,
        startBrickVisit: game.startBrickVisit,
        endBrickVisit: game.endBrickVisit,
        syncVisitingBrick: game.syncVisitingBrick,
        getBrickHome: game.getBrickHome,
        takeBrickOut: game.takeBrickOut,
        notifyRoomEnter: game.notifyRoomEnter,
        getBotAiOptions: game.getBotAiOptions,
        getAvailableAIProviders: game.getAvailableAIProviders,
        getMyAiKeys: game.getMyAiKeys,
        getBotVoice: game.getBotVoice,
        getMyVoiceKeys: game.getMyVoiceKeys,
        getBotPermissions: game.getBotPermissions,
        isInitialized: () => true,
        getBrickItems: game.getBrickItems,
        getAllBrickItems: game.getAllBrickItems,
        onIdentityChange: () => () => undefined,
        tapBrickItem: game.tapBrickItem,
        getMyMemory: () => Promise.resolve({ items: [] }),
        getBrickFiles: () => Promise.resolve({}),
        getMyUsage: game.getMyUsage,
        getMyApps: game.getMyApps,
        getMyAppUniverses: game.getMyAppUniverses,
        // The page reads a Brick's computer once its page is open: nothing to show here
        getBrickComputer: () => Promise.resolve(undefined),
    },
}));
vi.mock("../../../Phaser/Game/GameManager", () => ({ gameManager: {} }));
vi.mock("../../../external-modules/admin-api/index", () => ({ canOpenOrbit: () => false, openOrbitPage: () => {} }));
// The companions the room offers: none are drawn here
vi.mock("../../../external-modules/bots/stores/BotCompanionCatalogStore", async () => {
    const store = await import("svelte/store");
    return {
        botCompanionCatalogStore: store.readable([
            { name: "Pets", textures: [{ id: "dog-2", name: "Dog", url: "resources/dog.png" }] },
        ]),
        ensureBotCompanionCatalog: () => Promise.resolve(),
        findCompanion: (
            catalog: { textures: { id: string; name: string }[] }[] | null,
            id: string | null | undefined
        ) => catalog?.flatMap((collection) => collection.textures).find((texture) => texture.id === id),
    };
});
vi.mock("../../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "http://pusher.test/" }));
// A Brick's page has Memory and Files groups (#2003); their own tests are in MemoryAndFiles.test.ts
vi.mock("../../../Artifacts/openYourArtifacts", () => ({ openYourArtifacts: vi.fn() }));
vi.mock("../../../external-modules/bots/stores/BotWokaCatalogStore", () => ({
    botWokaCatalogStore: looks.catalog,
    ensureBotWokaCatalog: looks.ensure,
}));
vi.mock("../../Stores/StoredWokaStore", async () => {
    const store = await import("svelte/store");
    return {
        storedWokaStore: (textures: { url: string }[]) =>
            store.readable<string | undefined>(`drawn:${textures[0].url}`),
    };
});
vi.mock("svelte-modals", () => ({ openModal: game.openModal, closeModal: vi.fn() }));
// A WOKA is drawn on a canvas, which this test environment has none of
vi.mock(
    "../../../Components/Woka/WokaImage.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
// The dialog has its own tests; here only that New Brick opens it
vi.mock(
    "../NewBrickDialog.svelte",
    async () => await import("../../../external-modules/bots/components/testStub.svelte")
);
// The bot page's stores read more of it as they load: anything else answers nothing
vi.mock("../../../Connection/LocalUserStore", () => ({
    localUserStore: new Proxy(
        {},
        { get: (_store, key) => (key === "getChatId" ? () => "@omar:chat.test" : () => undefined) }
    ),
}));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    // A phone: where the editor's header would show its "hide the panel" chevron
    return { mobileLayoutStore: store.writable(true) };
});
vi.mock("../../../Stores/MapEditorStore", async () => {
    const store = await import("svelte/store");
    return { mapEditorVisibilityStore: store.writable(false) };
});
vi.mock("../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../Stores/ChatStore", async () => {
    const store = await import("svelte/store");
    return {
        bricksPageOpenStore: store.writable(true),
        // Opening Apps from a Brick's page shows the chat panel
        navChat: { switchToChat: () => {} },
        // Leaving a chat (a deleted Brick's) clears these
        selectedChatMessageToReply: store.writable(null),
        shouldRestoreChatStateStore: store.writable(false),
    };
});
// Opening Usage from a chat leaves the chat first, which this test has no chat for: only the request is real
vi.mock("../OpenUsage", async () => {
    const store = await import("svelte/store");
    const requested = store.writable<{ receiptId: string | undefined; request: number } | undefined>(undefined);
    let requests = 0;
    return {
        usagePageRequest: { subscribe: requested.subscribe },
        takeUsagePageRequest: () => requested.set(undefined),
        openUsagePage: (request: { receiptId: string | undefined }) =>
            requested.set({ ...request, request: ++requests }),
    };
});
// Opening Goals and tasks from a chat leaves the chat first, as Usage does: only the request is real here
vi.mock("../OpenGoals", async () => {
    const store = await import("svelte/store");
    const requested = store.writable(false);
    return {
        GOALS_LINK: "#goals",
        goalsPageRequest: { subscribe: requested.subscribe },
        takeGoalsPageRequest: () => requested.set(false),
        openGoalsPage: () => requested.set(true),
    };
});
// Opening a Brick's page from its chat leaves the chat first, which this test has no chat for: only the request is real
vi.mock("../Templates/OpenBrick", async () => {
    const store = await import("svelte/store");
    const requested = store.writable<string | undefined>(undefined);
    let fromChat = false;
    let chatKept = false;
    return {
        brickPageRequest: { subscribe: requested.subscribe },
        takeBrickPageRequest: () => {
            const backToChat = fromChat;
            const kept = chatKept;
            fromChat = false;
            chatKept = false;
            requested.set(undefined);
            return { backToChat, chatKept: kept };
        },
        openBrickPage: (id: string, options: { backToChat?: boolean; chatKept?: boolean } = {}) => {
            fromChat = options.backToChat === true;
            chatKept = options.chatKept === true;
            requested.set(id);
        },
    };
});
vi.mock("../BrickChat", async () => {
    const store = await import("svelte/store");
    return { openBrickChat: game.openBrickChat, openingBrickChats: store.writable(new Set<string>()) };
});

import { readBotVoice } from "../../../external-modules/bots/voiceModel";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { bricksPageOpenStore } from "../../Stores/ChatStore";
import { selectedRoomStore } from "../../Stores/SelectRoomStore";
import type { ChatRoom } from "../../Connection/ChatConnection";
import { forgetMyBricks } from "../MyBricksStore";
import { forgetBrickHome, provideBrickLocator } from "../BrickHomeStore";
import { forgetBrickVisit, provideOwnPosition } from "../BrickVisitStore";
import { forgetMyUsage } from "../UsageStore";
import { openUsagePage } from "../OpenUsage";
import { openGoalsPage } from "../OpenGoals";
import { openAppsPage } from "../Apps/OpenApps";
import { forgetMyApps } from "../Apps/AppsStore";
import { openBrickPage } from "../Templates/OpenBrick";
import BricksPage from "../BricksPage.svelte";
import BrickVisitCard from "../BrickVisitCard.svelte";

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";
const MADE = "1c8d2e3f-2222-4333-8444-a55566667777";
const card = (over: Record<string, unknown> = {}) => ({
    id: BRICK,
    name: "Brick",
    description: "Your everyday helper",
    characterTextureId: "brick-orange",
    enabled: true,
    isDefault: true,
    createdAt: "2026-11-11T10:00:00.000Z",
    hello: null,
    ...over,
});
const made = (over: Record<string, unknown> = {}) =>
    card({ id: MADE, name: "Recipe Brick", description: "Keeps the family recipes", isDefault: false, ...over });

/** Lets the page's read of the Bricks, and Svelte's updates after it, run. */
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

describe("the Bricks page (#1995)", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        vi.clearAllMocks();
        forgetMyBricks();
        forgetBrickVisit();
        forgetBrickHome();
        provideBrickLocator(() => false);
        game.getBrickHome.mockResolvedValue({ home: null });
        game.notifyRoomEnter.mockResolvedValue(undefined);
        provideOwnPosition(() => ({ x: 320, y: 480 }));
        // A room, and a place that has not heard of visits yet: nothing about visiting is shown until Orbit says so
        game.getRoomId.mockReturnValue("/@/team/universe/room");
        game.getBrickVisit.mockResolvedValue({ state: "none", place: "Universe" });
        game.syncVisitingBrick.mockResolvedValue(true);
        forgetMyUsage();
        forgetMyApps();
        game.getMyApps.mockResolvedValue({ apps: [], bricks: [] });
        game.getAllBrickItems.mockResolvedValue({ items: [] });
        game.tapBrickItem.mockResolvedValue({});
        game.getBrickItems.mockResolvedValue({ items: [] });
        game.getMyAppUniverses.mockResolvedValue({ universes: [] });
        game.getMyUsage.mockResolvedValue({
            chat: { left: 1, words: "plenty", fullAgainAt: null },
            computer: null,
            storage: null,
            extra: null,
        });
        bricksPageOpenStore.set(true);
        game.ensureMyBrick.mockResolvedValue({ brick: card(), made: false, deleted: false });
        game.listMyBricks.mockResolvedValue({ bricks: [card(), made()] });
        game.openBrickChat.mockResolvedValue(undefined);
        // Orbit's read of a Brick for its page: the whole bot, with who made it
        game.getBot.mockImplementation((id: string) =>
            Promise.resolve({
                ...(id === MADE ? made() : card()),
                chatInstructions: id === MADE ? "Keeps Mum's recipes." : null,
                aiProviderRef: "universe-ai",
                roomId: null,
                updatedAt: "2026-11-11T12:00:00.000Z",
                createdBy: { id: "u-omar", name: "Omar", email: null },
                updatedBy: { id: "u-omar", name: "Omar", email: null },
            })
        );
        // What a Brick may run on: Universe AI, and one of its owner's own keys (lent to no universe)
        game.getBotAiOptions.mockResolvedValue({
            current: "universe-ai",
            currentModel: null,
            universeAi: { available: true, model: "u-1", supportsVision: false, limits: { reply: 1000, steps: 5 } },
            maker: { id: "u-omar", name: "Omar" },
            viewerIsMaker: true,
            keys: [
                {
                    id: "key-1",
                    name: "My Claude",
                    kind: null,
                    kindLabel: "Claude",
                    logo: null,
                    plainIcon: "chip",
                    group: "hosted",
                    universeName: "",
                    status: "working",
                    ifDown: "universe-ai",
                    model: "m-1",
                    output: null,
                    supportsVision: false,
                    visionModels: [],
                    models: [{ id: "m-1" }],
                    modelsProblem: null,
                    limited: false,
                    limits: { reply: 1000, steps: 5 },
                },
            ],
            currentKey: null,
            vision: { saved: null, savedKey: null },
            providers: null,
        });
        game.getAvailableAIProviders.mockResolvedValue([]);
        game.getMyAiKeys.mockResolvedValue([{ id: "key-1", name: "My Claude" }]);
        // Its Voice: off, on Universe AI, with no key of the owner's yet
        game.getBotVoice.mockResolvedValue(
            readBotVoice({
                enabled: false,
                universeAllows: true,
                paidBy: "universe-ai",
                parts: { recognition: "universe-ai", speech: "universe-ai" },
                revision: null,
                draft: { profile: {}, updatedAt: null },
                revisions: [],
                lentKeys: [],
                universeAi: {
                    recognition: {
                        providerId: "uai-listen",
                        adapter: "soniox",
                        name: "Soniox",
                        model: "m",
                        models: [{ id: "m", label: "M" }],
                    },
                    speech: {
                        providerId: "uai-speak",
                        adapter: "elevenlabs",
                        name: "ElevenLabs",
                        model: "v",
                        models: [{ id: "v", label: "V" }],
                        defaultVoice: { voiceId: "v-river", voiceName: "River" },
                    },
                },
                voiceLimits: {
                    revision: 1,
                    limits: { turnSeconds: 30, replyCharacters: 600, replySeconds: 60, listenMinutesPerDay: 60 },
                    window: {
                        hours: 5,
                        signedIn: { replies: 30, voiceReplies: 25 },
                        guest: { replies: 10, voiceReplies: 3 },
                    },
                },
            })
        );
        game.getMyVoiceKeys.mockResolvedValue([]);
        target = document.createElement("div");
        document.body.appendChild(target);
    });
    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
    });

    async function open() {
        page = new BricksPage({ target });
        await settle();
    }
    const text = () => target.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const rows = () => [...target.querySelectorAll<HTMLElement>('[data-testid="bricksRow"]')];
    const switches = () => [...target.querySelectorAll<HTMLInputElement>('[data-testid="bricksRowSwitch"]')];
    const sections = () =>
        [...target.querySelectorAll<HTMLElement>(".bk-sec")].map((section) =>
            section.textContent?.replace(/\s+/g, " ").trim()
        );

    it("lists the person's own Bricks, the one everyone gets first, each with its line and its switch", async () => {
        await open();
        expect(target.querySelector(".em-title")?.textContent).toBe("Bricks");
        expect(sections()).toEqual(["Active · 2"]);
        expect(rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
            "Brick Your everyday helper",
            "Recipe Brick Keeps the family recipes",
        ]);
        expect(switches().map((one) => one.checked)).toEqual([true, true]);
        expect(switches()[1].getAttribute("aria-label")).toBe("Turn Recipe Brick on or off");
        expect(rows()[0].querySelector("img")?.getAttribute("src")).toBe("/static/images/bricks/brick-orange.png");
    });

    it("reads the Bricks again each time it opens, and says so while the first read is on its way", async () => {
        let answer: (value: unknown) => void = () => undefined;
        game.ensureMyBrick.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        page = new BricksPage({ target });
        await tick();
        expect(byId("bricksLoading")?.textContent).toBe("Loading your Bricks…");
        expect(rows()).toHaveLength(0);
        answer({ brick: card(), made: true, deleted: false });
        await settle();
        expect(byId("bricksLoading")).toBeNull();
        expect(rows()).toHaveLength(2);
        expect(game.ensureMyBrick).toHaveBeenCalledTimes(1);

        // Opened again with what was read before still in the store (nothing reset): the list is shown at once, and the new
        // list takes its place when it comes
        page?.$destroy();
        page = undefined;
        let again: (value: unknown) => void = () => undefined;
        game.listMyBricks.mockReturnValue(
            new Promise((resolve) => {
                again = resolve;
            })
        );
        page = new BricksPage({ target });
        await tick();
        expect(rows()).toHaveLength(2);
        expect(byId("bricksLoading")).toBeNull();
        again({ bricks: [card(), made(), { ...made(), id: "third", name: "Third" }] });
        await settle();
        expect(rows()).toHaveLength(3);
        expect(game.listMyBricks).toHaveBeenCalledTimes(2);
    });

    it("has the back arrow to Chats and nothing to tuck the page away with, on a phone too", async () => {
        await open();
        expect(target.querySelector('[data-testid="edit-panel-hide"]')).toBeNull();
        const back = target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]');
        expect(back?.getAttribute("aria-label")).toBe("Back to Chats");
        back?.click();
        expect(get(bricksPageOpenStore)).toBe(false);
    });

    it("opens a Brick's own page on a tap on its row, and with Enter, as a bot's row opens its page", async () => {
        await open();
        expect(rows()[1].getAttribute("aria-label")).toBe("Open Recipe Brick's page");
        // Nothing else on a row: its picture, name, line and switch (mock s-7)
        expect(target.querySelector('[data-testid="bricksRowMore"]')).toBeNull();
        rows()[1].click();
        await settle();
        expect(byId("brickPage")).not.toBeNull();
        expect(game.getBot).toHaveBeenCalledWith(MADE);
        expect(game.openBrickChat).not.toHaveBeenCalled();
        target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
        await settle();
        rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await settle();
        expect(game.getBot).toHaveBeenLastCalledWith(BRICK);
        expect(byId("brickPage")).not.toBeNull();
    });

    it("turns a Brick off with its switch, without opening its page, and keeps the row where it is", async () => {
        game.setBrickEnabled.mockResolvedValue({ brick: made({ enabled: false }) });
        await open();
        switches()[1].click();
        await settle();
        expect(game.setBrickEnabled).toHaveBeenCalledWith(MADE, false);
        expect(byId("brickPage")).toBeNull();
        expect(switches().map((one) => one.checked)).toEqual([true, false]);
        // Still under Active until the page opens again: the row does not jump from under the finger
        expect(sections()).toEqual(["Active · 2"]);
        expect(rows()[1].classList.contains("off")).toBe(true);
        expect(game.warn).not.toHaveBeenCalled();
    });

    it("does not open the page when Space is pressed on the switch", async () => {
        await open();
        switches()[0].dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
        await settle();
        expect(byId("brickPage")).toBeNull();
    });

    it("puts the switch back and says so when the change could not be saved", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.setBrickEnabled.mockRejectedValue(new Error("API error: 500"));
        await open();
        switches()[0].click();
        await settle();
        expect(switches()[0].checked).toBe(true);
        expect(game.warn).toHaveBeenCalledWith("Couldn't change that. Try again.");
        warn.mockRestore();
    });

    it("lists a Brick that is off under Inactive when the page opens", async () => {
        game.listMyBricks.mockResolvedValue({ bricks: [card(), made({ enabled: false })] });
        await open();
        expect(sections()).toEqual(["Active · 1", "Inactive · 1"]);
        expect(switches().map((one) => one.checked)).toEqual([true, false]);
    });

    it("folds a section shut and open again", async () => {
        await open();
        const section = target.querySelector<HTMLElement>(".bk-sec");
        section?.click();
        await tick();
        expect(rows()).toHaveLength(0);
        expect(section?.getAttribute("aria-expanded")).toBe("false");
        section?.click();
        await tick();
        expect(rows()).toHaveLength(2);
    });

    it("says when the Bricks could not be loaded, and tries again on a tap", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        game.ensureMyBrick.mockRejectedValueOnce(new Error("offline"));
        game.listMyBricks.mockRejectedValueOnce(new Error("offline"));
        await open();
        expect(byId("bricksLoadFailed")?.textContent).toBe("Couldn't load your Bricks.");
        byId("bricksTryAgain")?.click();
        await settle();
        expect(byId("bricksLoadFailed")).toBeNull();
        expect(rows()).toHaveLength(2);
        warn.mockRestore();
    });

    it("shows the Bricks the list came with, and the failed line, when the Brick everyone gets could not be asked for", async () => {
        game.ensureMyBrick.mockRejectedValueOnce(new Error("offline"));
        await open();
        expect(rows()).toHaveLength(2);
        expect(byId("bricksNone")).toBeNull();
        expect(byId("bricksLoadFailed")?.textContent).toBe("Couldn't load your Bricks.");
        byId("bricksTryAgain")?.click();
        await settle();
        expect(byId("bricksLoadFailed")).toBeNull();
        expect(rows()).toHaveLength(2);
    });

    it("says the list failed, never that they have none, when only the Brick everyone gets could be read", async () => {
        game.listMyBricks.mockRejectedValueOnce(new Error("offline"));
        await open();
        expect(rows()).toHaveLength(1);
        expect(byId("bricksNone")).toBeNull();
        expect(byId("bricksLoadFailed")?.textContent).toBe("Couldn't load your Bricks.");
        byId("bricksTryAgain")?.click();
        await settle();
        expect(byId("bricksLoadFailed")).toBeNull();
        expect(rows()).toHaveLength(2);
    });

    it("says so to someone who has no Brick", async () => {
        game.ensureMyBrick.mockResolvedValue({ brick: null, made: false, deleted: true });
        game.listMyBricks.mockResolvedValue({ bricks: [] });
        await open();
        expect(text()).toContain("You have no Brick.");
        expect(rows()).toHaveLength(0);
    });

    describe("more Bricks, and deleting one with Undo (#1996)", () => {
        const STUDIO = "2d9e3f40-3333-4444-8555-b66677778888";
        const gone = (over: Record<string, unknown> = {}) =>
            card({
                id: STUDIO,
                name: "Studio Brick",
                description: null,
                characterTextureId: "brick-violet",
                isDefault: false,
                enabled: false,
                deletedAt: "2026-11-10T09:00:00.000Z",
                goneAt: new Date(2026, 10, 17, 12).toISOString(),
                ...over,
            });
        const click = async (id: string, index = 0) => {
            target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)[index].click();
            await settle();
        };

        beforeEach(() => {
            game.tellBrickChanged.mockResolvedValue(undefined);
        });

        it("has New Brick on top, which opens the dialog", async () => {
            await open();
            expect(byId("bricksNew")?.textContent?.trim()).toBe("New Brick");
            await click("bricksNew");
            expect(game.openModal).toHaveBeenCalledTimes(1);
        });

        it("keeps New Brick for someone whose every Brick is gone", async () => {
            game.ensureMyBrick.mockResolvedValue({ brick: null, made: false, deleted: true });
            game.listMyBricks.mockResolvedValue({ bricks: [] });
            await open();
            expect(byId("bricksNone")?.textContent).toBe("You have no Brick.");
            expect(byId("bricksNew")).not.toBeNull();
        });

        it("lists a deleted Brick under Deleted with the day it is gone for good, and Undo", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [gone()], undoDays: 7 });
            await open();
            expect(sections()).toEqual(["Active · 2", "Deleted · 1"]);
            const row = byId("bricksDeletedRow");
            expect(row?.textContent?.replace(/\s+/g, " ").trim()).toMatch(
                /^Studio Brick Gone for good on (17 Nov|Nov 17) Undo$/
            );
            expect(row?.querySelector("img")?.getAttribute("src")).toBe("/static/images/bricks/brick-violet.png");
            // Nothing to open and nothing to switch on a Brick that waits
            expect(row?.querySelector('[data-testid="bricksRowSwitch"]')).toBeNull();
            expect(rows()).toHaveLength(2);
        });

        it("brings the Brick back with Undo, into the list and out of Deleted", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card()], deleted: [gone()], undoDays: 7 });
            game.undoMyBrick.mockResolvedValue({ brick: card({ id: STUDIO, name: "Studio Brick", isDefault: false }) });
            await open();
            await click("bricksUndo");
            expect(game.undoMyBrick).toHaveBeenCalledWith(STUDIO);
            expect(byId("bricksDeletedRow")).toBeNull();
            expect(byId("bricksDeletedTitle")).toBeNull();
            expect(rows().some((row) => row.textContent?.includes("Studio Brick"))).toBe(true);
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("says so when Undo did not work, and keeps the Brick under Deleted", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card()], deleted: [gone()], undoDays: 7 });
            game.undoMyBrick.mockRejectedValue(new Error("404"));
            await open();
            await click("bricksUndo");
            expect(game.warn).toHaveBeenCalledWith("Couldn't bring the Brick back. Try again.");
            expect(byId("bricksDeletedRow")).not.toBeNull();
        });

        const openPage = async (index = 1) => {
            rows()[index].click();
            await settle();
        };

        it("opens a Brick's page as the bot page: its look, name, line and switch, then its parts, then who made it", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            await open();
            await openPage();
            expect(byId("bricksPage")).toBeNull();
            // "Bricks" on top, with the way back (mock d-2)
            expect(target.querySelector(".em-title")?.textContent).toBe("Bricks");
            expect(target.querySelector('[data-testid="edit-panel-back"]')?.getAttribute("aria-label")).toBe(
                "Back to Bricks"
            );
            expect(byId("brick-look")?.querySelector("img")?.getAttribute("src")).toBe(
                "/static/images/bricks/brick-orange.png"
            );
            expect(target.querySelector<HTMLInputElement>('[data-testid="bot-name"]')?.value).toBe("Recipe Brick");
            expect(target.querySelector<HTMLTextAreaElement>('[data-testid="bot-description"]')?.value).toBe(
                "Keeps the family recipes"
            );
            expect(target.querySelector<HTMLElement>('[data-testid="bot-switch"]')).not.toBeNull();
            // The parts a Brick has so far, in the mock's order (Vision right after Mind; Memory, Files and On its card after Behavior). The rest come with their own issues.
            const groups = [...target.querySelectorAll<HTMLElement>('[data-testid^="bot-page-group-"]')].map(
                (group) => group.dataset.testid
            );
            expect(groups).toEqual([
                "bot-page-group-mind",
                "bot-page-group-vision",
                "bot-page-group-say",
                "bot-page-group-voice",
                "bot-page-group-behavior",
                "bot-page-group-apps",
                "bot-page-group-goals",
                "bot-page-group-memory",
                "bot-page-group-files",
                "bot-page-group-card",
                "bot-page-group-access",
                "bot-page-group-companion",
                "bot-page-group-template",
                "bot-page-group-advanced",
            ]);
            // The rows say what the mock's say: Universe AI, none yet, stays put and waits, none yet
            expect(byId("bot-page-group-mind")?.textContent).toContain("Universe AI");
            expect(byId("bot-page-group-voice")?.textContent).toContain("Off · Give Recipe Brick a voice");
            expect(byId("bot-page-group-behavior")?.textContent).toContain("Stays put · waits for people");
            expect(byId("bot-page-group-access")?.textContent).toContain("Only you");
            expect(byId("bot-page-group-companion")?.textContent).toContain("None yet");
            expect(byId("bot-page-group-advanced")?.textContent).toContain("Brick chat telemetry off");
            expect(target.querySelector(".bp-meta")?.textContent).toMatch(/^Made by Omar · .+ · Changed .+$/);
            await click("edit-panel-back");
            expect(byId("bricksPage")).not.toBeNull();
        });

        it("keeps a Brick's chats out of telemetry: Advanced settings shows it off and locked, and reads nothing", async () => {
            await open();
            await openPage();
            byId("bot-page-group-advanced")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            const card = byId("bot-telemetry-card");
            expect(card?.textContent).toContain("A Brick's chats are yours");
            expect(card?.querySelector<HTMLButtonElement>('[data-testid="bot-telemetry-switch"]')?.disabled).toBe(true);
        });

        it("saves the switch on its page through the Brick's own route, and puts it back when Orbit refused", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.changeMyBrick.mockResolvedValueOnce({ brick: made({ enabled: false }) });
            await open();
            await openPage();
            const pageSwitch = () => target.querySelector<HTMLInputElement>('[data-testid="bot-switch"]');
            pageSwitch()?.click();
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { enabled: false });
            expect(game.tellBrickChanged).toHaveBeenCalledWith(MADE);
            expect(pageSwitch()?.checked).toBe(false);
            expect(byId("brick-save-error")).toBeNull();

            game.changeMyBrick.mockRejectedValueOnce(new Error("offline"));
            pageSwitch()?.click();
            await settle();
            expect(pageSwitch()?.checked).toBe(false);
            expect(byId("brick-save-error")?.textContent).toBe("Could not save this. Check again in a moment.");
            warn.mockRestore();
        });

        it("saves its name, line and Personality through the Brick's own route once typing stops, only what changed", async () => {
            // Orbit keeps every change: each answer is the Brick with all of them so far
            let kept: Record<string, unknown> = {};
            game.changeMyBrick.mockImplementation((_id, change) => {
                kept = { ...kept, ...change };
                return Promise.resolve({ brick: made(kept) });
            });
            await open();
            await openPage();
            const type = (selector: string, value: string) => {
                const field = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
                if (!field) throw new Error(`no ${selector}`);
                field.value = value;
                field.dispatchEvent(new Event("input", { bubbles: true }));
            };
            type('[data-testid="bot-name"]', "Mum's Recipes");
            type('[data-testid="bot-description"]', "Keeps the family recipes, and Mum's.");
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 1100);
            });
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, {
                description: "Keeps the family recipes, and Mum's.",
            });
            expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { name: "Mum's Recipes" });
            expect(game.changeMyBrick).toHaveBeenCalledTimes(2);
            // Back on the list, its row shows both: neither answer took back the other change
            await click("edit-panel-back");
            const row = target.querySelectorAll<HTMLElement>('[data-testid="bricksRow"]');
            const text = [...row].map((one) => one.textContent ?? "").join(" | ");
            expect(text).toContain("Mum's Recipes");
            expect(text).toContain("Keeps the family recipes, and Mum's.");
        });

        it("keeps saying a line was not saved while a later save of another field goes through", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
            await open();
            await openPage();
            const type = (selector: string, value: string) => {
                const field = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
                if (!field) throw new Error(`no ${selector}`);
                field.value = value;
                field.dispatchEvent(new Event("input", { bubbles: true }));
            };
            game.changeMyBrick.mockRejectedValueOnce(new Error("offline"));
            type('[data-testid="bot-description"]', "Keeps the family recipes, and Mum's.");
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 600);
            });
            await settle();
            expect(byId("brick-save-error")).not.toBeNull();

            game.changeMyBrick.mockImplementation((_id, change) => Promise.resolve({ brick: made(change) }));
            type('[data-testid="bot-name"]', "Mum's Recipes");
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 1100);
            });
            await settle();
            expect(game.changeMyBrick).toHaveBeenLastCalledWith(MADE, { name: "Mum's Recipes" });
            // The line is still not saved, and the page still says so
            expect(byId("brick-save-error")).not.toBeNull();

            // Once the line is saved, it stops saying so
            type('[data-testid="bot-description"]', "Keeps the family recipes, and Mum's!");
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 600);
            });
            await settle();
            expect(byId("brick-save-error")).toBeNull();
            warn.mockRestore();
            error.mockRestore();
        });

        it("sends a change made while a save is on its way after it, and keeps saying the failed line is unsaved", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
            await open();
            await openPage();
            const type = (selector: string, value: string) => {
                const field = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
                if (!field) throw new Error(`no ${selector}`);
                field.value = value;
                field.dispatchEvent(new Event("input", { bubbles: true }));
            };
            const wait = (ms: number) =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, ms);
                });
            // The line's save hangs until the test lets it fail
            let failLine: (error: Error) => void = () => undefined;
            game.changeMyBrick.mockImplementationOnce(
                () =>
                    new Promise((_resolve, reject) => {
                        failLine = reject;
                    })
            );
            type('[data-testid="bot-description"]', "Keeps the family recipes, and Mum's.");
            await wait(600);
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledTimes(1);

            // The name changes while the line is still on its way: its save waits for the line's
            game.changeMyBrick.mockImplementation((_id, change) => Promise.resolve({ brick: made(change) }));
            type('[data-testid="bot-name"]', "Mum's Recipes");
            await wait(1100);
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledTimes(1);

            failLine(new Error("offline"));
            await settle();
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledTimes(2);
            expect(game.changeMyBrick).toHaveBeenLastCalledWith(MADE, { name: "Mum's Recipes" });
            // The name was saved, the line was not: the page still says so
            expect(byId("brick-save-error")).not.toBeNull();

            // The line is sent again with the next edit, and once it is saved the page stops saying so
            type('[data-testid="bot-description"]', "Keeps the family recipes, and Mum's!");
            await wait(600);
            await settle();
            expect(game.changeMyBrick).toHaveBeenLastCalledWith(MADE, {
                description: "Keeps the family recipes, and Mum's!",
            });
            expect(byId("brick-save-error")).toBeNull();
            warn.mockRestore();
            error.mockRestore();
        });

        // The page keeps the group last opened open for the next Brick, so a group is only tapped when it is closed
        const openGroup = async (id: string) => {
            const group = byId(`bot-page-group-${id}`);
            if (group?.classList.contains("open")) return;
            group?.querySelector<HTMLElement>("button")?.click();
            await settle();
        };

        describe("its look: the circle on top opens the New Brick look picker, and a tap saves", () => {
            const pictureSrc = () => byId("brick-look")?.querySelector("img")?.getAttribute("src");

            it("saves the look on the tap that picks it, goes back to the page with it, and tells the bot server", async () => {
                game.changeMyBrick.mockImplementation((_id, change) => Promise.resolve({ brick: made(change) }));
                await open();
                await openPage();
                expect(pictureSrc()).toBe("/static/images/bricks/brick-orange.png");
                await click("brick-look");
                expect(byId("brickLookPicker")).not.toBeNull();
                expect(byId("bot-page")).toBeNull();
                // The Brick colours, the one it wears picked
                expect(target.querySelectorAll('[data-testid="brickLookTile"]')).toHaveLength(12);
                expect(target.querySelector('[data-testid="brickLookTile"][aria-pressed="true"]')).not.toBeNull();
                await click("brickLookTile", 1);
                expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { characterTextureId: "brick-red" });
                expect(game.tellBrickChanged).toHaveBeenCalledWith(MADE);
                expect(byId("brickLookPicker")).toBeNull();
                expect(pictureSrc()).toBe("/static/images/bricks/brick-red.png");
            });

            it("offers the WOKAs the game offers a bot on a second pill, and saves one the same way", async () => {
                looks.catalog.set({
                    woka: {
                        collections: [{ name: "Heroes", textures: [{ id: "woka-1", name: "Hero", url: "hero.png" }] }],
                    },
                });
                game.changeMyBrick.mockImplementation((_id, change) => Promise.resolve({ brick: made(change) }));
                await open();
                await openPage();
                await click("brick-look");
                await click("brickLookTabWokas");
                await click("brickLookWoka");
                expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { characterTextureId: "woka-1" });
                looks.catalog.set(null);
            });

            it("stays open with the look it had when Orbit refused, so the tap can be tried again, and saves nothing for the look it wears", async () => {
                const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
                game.changeMyBrick.mockRejectedValueOnce(new Error("offline"));
                await open();
                await openPage();
                await click("brick-look");
                expect(byId("brickLookError")).toBeNull();
                await click("brickLookTile", 1);
                expect(byId("brickLookPicker")).not.toBeNull();
                // It says so, instead of staying quiet
                expect(byId("brickLookError")?.textContent).toContain("Could not save this");
                // The one it wears: nothing to save, back to the page
                await click("brickLookTile", 0);
                expect(game.changeMyBrick).toHaveBeenCalledTimes(1);
                expect(byId("brickLookPicker")).toBeNull();
                expect(pictureSrc()).toBe("/static/images/bricks/brick-orange.png");
                warn.mockRestore();
            });

            it("goes back to the page without saving on Back", async () => {
                await open();
                await openPage();
                await click("brick-look");
                await click("brickLookBack");
                expect(byId("brickLookPicker")).toBeNull();
                expect(game.changeMyBrick).not.toHaveBeenCalled();
            });
        });

        describe("Mind, Behavior and Companion save on the Brick, through its own route", () => {
            beforeEach(() => {
                game.changeMyBrick.mockImplementation((_id, change) => Promise.resolve({ brick: made(change) }));
            });

            it("puts it on one of its owner's own keys, said as 'Your key. You pay.', never as lent to a universe", async () => {
                await open();
                await openPage();
                await openGroup("mind");
                expect(game.getBotAiOptions).toHaveBeenCalledWith({ botId: MADE });
                expect(byId("bot-runs-on")?.textContent).toContain("Your key. You pay.");
                expect(text()).not.toContain("lent");
                expect(text()).not.toContain("this universe");
                await click("bot-runs-on-mine");
                expect(game.changeMyBrick).toHaveBeenCalledWith(
                    MADE,
                    expect.objectContaining({ aiProviderRef: "key-1" })
                );
            });

            it("saves how it behaves, only the keys that changed, and offers no route to walk", async () => {
                await open();
                await openPage();
                await openGroup("behavior");
                expect(byId("bot-moves-route")).toBeNull();
                // A Brick stands on no map, so nothing tells it to drag the bot on the map.
                expect(byId("bot-page-group-behavior")?.textContent).not.toContain("on the map");
                expect(byId("bot-page-group-behavior")?.textContent).not.toContain("facing direction");
                expect(byId("bot-page-group-behavior")?.textContent).toContain("These settings apply when you bring");
                await click("bot-moves-wander");
                expect(byId("bot-page-group-behavior")?.textContent).not.toContain("circle");
                expect(game.changeMyBrick).toHaveBeenCalledTimes(1);
                const change = game.changeMyBrick.mock.calls[0][1] as {
                    behaviorType: string;
                    behaviorConfig: Record<string, unknown>;
                };
                expect(change.behaviorType).toBe("social");
                expect(change.behaviorConfig).toMatchObject({ moves: "wander", goesToPeople: false });
                expect(Object.keys(change.behaviorConfig).sort()).toEqual(
                    ["assignedSpace", "behaviorType", "goesToPeople", "moves"].sort()
                );
            });

            it("puts what it shows back to what was saved when Orbit refuses a change", async () => {
                const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
                game.changeMyBrick.mockRejectedValueOnce(new Error("offline"));
                await open();
                await openPage();
                await openGroup("behavior");
                await click("bot-moves-wander");
                expect(byId("brick-save-error")).not.toBeNull();
                expect(byId("bot-page-group-behavior")?.textContent).toContain("Stays put");
                warn.mockRestore();
            });

            it("picks its companion from the room's list and saves it; None takes it away", async () => {
                await open();
                await openPage();
                await openGroup("companion");
                expect(byId("bot-companion-picker")).not.toBeNull();
                await click("bot-companion-dog-2");
                await click("bot-companion-save");
                expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { companionTextureId: "dog-2" });
                expect(byId("bot-companion-picker")).toBeNull();
                expect(byId("bot-page-group-companion")?.textContent).toContain("Dog");
                await openGroup("companion");
                await click("bot-companion-none");
                await click("bot-companion-save");
                expect(game.changeMyBrick).toHaveBeenLastCalledWith(MADE, { companionTextureId: null });
                expect(byId("bot-page-group-companion")?.textContent).toContain("None yet");
            });
        });

        describe("Voice and Permissions (Slice 13)", () => {
            it("reads its voice from Orbit, runs on its owner's own keys, and never says a key is lent to a universe", async () => {
                await open();
                await openPage();
                expect(game.getBotVoice).toHaveBeenCalledWith(MADE);
                await openGroup("voice");
                expect(byId("bot-voice-switch")).not.toBeNull();
                expect(text()).not.toContain("lent");
                expect(text()).not.toContain("this universe");
            });

            it("says 'Only you' for Permissions, because it is on no map, and asks Orbit for no roles or rules", async () => {
                await open();
                await openPage();
                expect(game.getBotPermissions).not.toHaveBeenCalled();
                await openGroup("access");
                expect(byId("brick-access")?.textContent).toContain("Only you for now");
                expect(byId("brick-access")?.textContent).toContain("talks with you and nobody else");
                expect(byId("brick-access")?.textContent).toContain("the place’s rules decide who can talk with");
                // A visiting Brick has no rules of its own (Orbit #927): nothing promises a role editor here
                expect(byId("brick-access")?.textContent).not.toContain("roles");
                // No Private switch, no rows to add, no refused line: those are for people it can reach
                expect(byId("bot-visibility")).toBeNull();
                expect(byId("bot-access-add")).toBeNull();
                expect(byId("bot-access-reply")).toBeNull();
                expect(game.getBotPermissions).not.toHaveBeenCalled();
            });
        });

        it("says so when the Brick could not be read, and reads it again on a tap", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.getBot.mockRejectedValueOnce(new Error("offline"));
            await open();
            await openPage();
            expect(byId("brickPageFailed")?.textContent?.trim()).toBe("Couldn't load this Brick.");
            await click("brickPageTryAgain");
            expect(byId("brickPageFailed")).toBeNull();
            expect(target.querySelector<HTMLInputElement>('[data-testid="bot-name"]')?.value).toBe("Recipe Brick");
            warn.mockRestore();
        });

        it("can still delete a Brick that could not be read, from what its row knows", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.getBot.mockRejectedValueOnce(new Error("offline"));
            await open();
            await openPage();
            expect(byId("brickPageFailed")).not.toBeNull();
            await click("brickDelete");
            expect(byId("brickDeleteAsk")?.textContent).toContain("Recipe Brick");
            warn.mockRestore();
        });

        it("asks once before deleting: what goes, what stays, and until when Undo works", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            await open();
            await openPage();
            expect(byId("brickDeleteAsk")).toBeNull();
            await click("brickDelete");
            const ask = byId("brickDeleteAsk")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
            expect(ask).toContain("Delete Recipe Brick?");
            expect(ask).toContain(
                "Its chat, what it remembers, its goals and tasks and its computer's files go. Everything it made stays in Your artifacts."
            );
            // Nothing to download while it has no computer files
            expect(byId("brickDeleteFiles")).toBeNull();
            expect(byId("brickDeleteUndoLine")?.textContent?.trim()).toMatch(
                /^You can undo this until .+, on the Bricks page\.$/
            );
            expect(game.deleteMyBrick).not.toHaveBeenCalled();
            // Keep puts the question away and deletes nothing
            await click("brickDeleteKeep");
            expect(byId("brickDeleteAsk")).toBeNull();
            expect(game.deleteMyBrick).not.toHaveBeenCalled();
        });

        it("names no day when Orbit did not say how long a deleted Brick waits", async () => {
            await open();
            await openPage();
            await click("brickDelete");
            expect(byId("brickDeleteUndoLine")?.textContent?.trim()).toBe("You can undo this on the Bricks page.");
        });

        it("deletes on Delete Brick and goes back to the list, where the Brick waits under Deleted", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            game.deleteMyBrick.mockResolvedValue({
                brick: made({
                    enabled: false,
                    deletedAt: "2026-11-11T18:00:00.000Z",
                    goneAt: "2026-11-18T18:00:00.000Z",
                }),
            });
            await open();
            await openPage();
            await click("brickDelete");
            await click("brickDeleteConfirm");
            expect(game.deleteMyBrick).toHaveBeenCalledWith(MADE);
            expect(game.tellBrickChanged).toHaveBeenCalledWith(MADE);
            expect(byId("bricksPage")).not.toBeNull();
            expect(sections()).toEqual(["Active · 1", "Deleted · 1"]);
            expect(byId("bricksDeletedRow")?.textContent).toContain("Recipe Brick");
        });

        it("says so and stays on the page when the Brick could not be deleted", async () => {
            game.deleteMyBrick.mockRejectedValue(new Error("offline"));
            await open();
            await openPage();
            await click("brickDelete");
            await click("brickDeleteConfirm");
            expect(game.warn).toHaveBeenCalledWith("Couldn't delete the Brick. Try again.");
            expect(byId("brickPage")).not.toBeNull();
        });
    });

    describe("bringing a Brick along (#2005)", () => {
        const click = async (id: string) => {
            byId(id)?.click();
            await settle();
        };
        const openMade = async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            await open();
            rows()[1].click();
            await settle();
        };

        it("offers Bring along under the Brick's name, and says whose it stays and where it would walk", async () => {
            await openMade();
            expect(game.getBrickVisit).toHaveBeenCalledWith(MADE, "/@/team/universe/room");
            expect(byId("brickBringAlong")?.textContent?.trim()).toBe("Bring along");
            expect(text()).toContain(
                "Recipe Brick walks beside you at Universe. People here can talk to it too. What's between you two stays yours."
            );
            expect(byId("brickEndVisit")).toBeNull();
        });

        it("does not offer Bring along while the Brick's home is still unknown, only once it is known to have none", async () => {
            let answer: (value: unknown) => void = () => undefined;
            game.getBrickHome.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await openMade();
            // Orbit has said the Brick visits nowhere, and the home read is still out
            expect(byId("brickBringAlong")).toBeNull();
            answer({ home: null });
            await settle();
            expect(byId("brickBringAlong")).not.toBeNull();
        });

        it("does not offer Bring along when the home could not be read", async () => {
            game.getBrickHome.mockRejectedValue(new Error("offline"));
            await openMade();
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("says nothing about visiting when Orbit could not be asked, or the Brick is switched off", async () => {
            game.getBrickVisit.mockRejectedValue(new Error("offline"));
            await openMade();
            expect(byId("brickBringAlong")).toBeNull();
            expect(byId("brickEndVisit")).toBeNull();
            expect(byId("brickVisitBlocked")).toBeNull();
            page?.$destroy();
            target.replaceChildren();
            forgetBrickVisit();
            game.getBrickVisit.mockResolvedValue({ state: "none", place: "Universe" });
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made({ enabled: false })], deleted: [] });
            await open();
            rows()[1].click();
            await settle();
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("says so, in one line, when the place does not take visiting Bricks", async () => {
            game.getBrickVisit.mockResolvedValue({ state: "blocked", place: "Studio" });
            await openMade();
            expect(byId("brickBringAlong")).toBeNull();
            expect(byId("brickVisitBlocked")?.textContent?.trim()).toBe(
                "Studio doesn't take visiting Bricks. Recipe Brick still answers in your direct messages here."
            );
        });

        it("brings it along from where the person stands, and then offers End visit", async () => {
            game.startBrickVisit.mockResolvedValue({ state: "visiting", place: "Universe" });
            await openMade();
            await click("brickBringAlong");
            expect(game.startBrickVisit).toHaveBeenCalledWith(MADE, "/@/team/universe/room");
            expect(game.syncVisitingBrick).toHaveBeenCalledWith({ x: 320, y: 480 });
            expect(byId("brickBringAlong")).toBeNull();
            expect(byId("brickVisiting")?.textContent).toContain("Visiting Universe with you");
            expect(byId("brickEndVisit")?.textContent?.trim()).toBe("End visit");
            expect(text()).toContain("It walks with you from room to room, and goes when you leave or end the visit.");
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("says so when the Brick is not on the map yet, and keeps the visit (Sentry on #2023)", async () => {
            game.startBrickVisit.mockResolvedValue({ state: "visiting", place: "Universe" });
            game.syncVisitingBrick.mockResolvedValue(false);
            await openMade();
            byId("brickBringAlong")?.click();
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 1300);
            });
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Recipe Brick isn't on the map yet. It joins you when you walk into the next room."
            );
            expect(byId("brickEndVisit")).not.toBeNull();
        });

        it("ends the visit and goes back to offering Bring along", async () => {
            game.getBrickVisit.mockResolvedValueOnce({ state: "visiting", place: "Universe" });
            game.endBrickVisit.mockResolvedValue({ state: "none", place: null });
            await openMade();
            expect(byId("brickEndVisit")).not.toBeNull();
            game.getBrickVisit.mockResolvedValue({ state: "none", place: "Universe" });
            await click("brickEndVisit");
            expect(game.endBrickVisit).toHaveBeenCalledWith(MADE);
            expect(game.syncVisitingBrick).toHaveBeenCalledWith(undefined, { ending: true });
            expect(byId("brickEndVisit")).toBeNull();
            expect(byId("brickBringAlong")).not.toBeNull();
        });

        it("says so when it could not be brought along, or the visit could not be ended", async () => {
            game.startBrickVisit.mockRejectedValue(new Error("offline"));
            await openMade();
            await click("brickBringAlong");
            expect(game.warn).toHaveBeenCalledWith("Couldn't bring Recipe Brick along. Try again.");
            expect(game.syncVisitingBrick).not.toHaveBeenCalled();
            expect(byId("brickBringAlong")).not.toBeNull();

            page?.$destroy();
            target.replaceChildren();
            forgetBrickVisit();
            game.getBrickVisit.mockResolvedValue({ state: "visiting", place: "Universe" });
            game.endBrickVisit.mockRejectedValue(new Error("offline"));
            await openMade();
            await click("brickEndVisit");
            expect(game.warn).toHaveBeenCalledWith("Couldn't end the visit. Try again.");
        });

        it("shows the place's own answer when it stopped taking visits since the page was read", async () => {
            game.startBrickVisit.mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
            await openMade();
            game.getBrickVisit.mockResolvedValue({ state: "blocked", place: "Universe" });
            await click("brickBringAlong");
            expect(game.warn).toHaveBeenCalledWith("Couldn't bring Recipe Brick along. Try again.");
            expect(byId("brickVisitBlocked")?.textContent).toContain("Universe doesn't take visiting Bricks.");
        });
    });
    describe("a Brick's page opened from its chat", () => {
        it('says "Chat with {name}" at the top, and Back returns to that chat', async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            openBrickPage(MADE, { backToChat: true });
            await open();
            expect(byId("brickPage")).not.toBeNull();
            expect(target.querySelector(".em-title")?.textContent).toBe("Chat with Recipe Brick");
            expect(byId("edit-panel-back")?.getAttribute("aria-label")).toBe("Chat with Recipe Brick");

            byId("edit-panel-back")?.click();
            await settle();
            expect(get(bricksPageOpenStore)).toBe(false);
            expect(game.openBrickChat).toHaveBeenCalledWith(MADE);
        });

        it("only closes the page when the chat stayed open beside it (a wide panel): the chat is not opened again", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            // The mock of the request also knows whether the chat stayed open beside the page (the real one decides that itself)
            selectedRoomStore.set({ id: "!made" } as unknown as ChatRoom);
            (openBrickPage as (id: string, options: { backToChat?: boolean; chatKept?: boolean }) => void)(MADE, {
                backToChat: true,
                chatKept: true,
            });
            await open();
            expect(byId("brickPage")).not.toBeNull();

            byId("edit-panel-back")?.click();
            await settle();
            expect(get(bricksPageOpenStore)).toBe(false);
            expect(game.openBrickChat).not.toHaveBeenCalled();
        });

        it.each([
            ["closed", undefined],
            ["left for another chat", { id: "!other" } as unknown as ChatRoom],
        ])("opens the chat again when the one kept beside the page was %s meanwhile", async (_, now) => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            selectedRoomStore.set({ id: "!made" } as unknown as ChatRoom);
            (openBrickPage as (id: string, options: { backToChat?: boolean; chatKept?: boolean }) => void)(MADE, {
                backToChat: true,
                chatKept: true,
            });
            await open();
            selectedRoomStore.set(now);
            await settle();

            byId("edit-panel-back")?.click();
            await settle();
            expect(get(bricksPageOpenStore)).toBe(false);
            expect(game.openBrickChat).toHaveBeenCalledWith(MADE);
        });

        it.each([
            ["closes the Brick's own chat", `@bot_${MADE}:chat.test`, undefined],
            ["leaves another chat open", `@bot_${BRICK}:chat.test`, "!open"],
        ])("when the Brick is deleted from the page beside the chat, %s", async (_, partner, left) => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            game.deleteMyBrick.mockResolvedValue({
                brick: made({
                    enabled: false,
                    deletedAt: "2026-11-11T18:00:00.000Z",
                    goneAt: "2026-11-18T18:00:00.000Z",
                }),
            });
            selectedRoomStore.set({
                id: "!open",
                type: "direct",
                members: readable([{ id: "@omar:chat.test" }, { id: partner }]),
            } as unknown as ChatRoom);
            (openBrickPage as (id: string, options: { backToChat?: boolean; chatKept?: boolean }) => void)(MADE, {
                backToChat: true,
                chatKept: true,
            });
            await open();

            byId("brickDelete")?.click();
            await settle();
            byId("brickDeleteConfirm")?.click();
            await settle();
            expect(game.deleteMyBrick).toHaveBeenCalledWith(MADE);
            expect(byId("bricksPage")).not.toBeNull();
            expect(get(selectedRoomStore)?.id).toBe(left);
        });

        it("goes back to the Bricks list, as it always did, when it was opened from the list", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            await open();
            rows()[1].click();
            await settle();
            expect(target.querySelector(".em-title")?.textContent).toBe("Bricks");

            byId("edit-panel-back")?.click();
            await settle();
            expect(byId("bricksPage")).not.toBeNull();
            expect(game.openBrickChat).not.toHaveBeenCalled();
            expect(get(bricksPageOpenStore)).toBe(true);
        });
    });

    describe("the visit card on a Brick's profile in the chat", () => {
        let card2: { $destroy: () => void } | undefined;
        afterEach(() => card2?.$destroy());
        const mountCard = async (brick: { enabled: boolean }) => {
            card2 = new BrickVisitCard({
                target,
                props: { brick: { id: MADE, name: "Recipe Brick", ...brick }, framed: true, showOff: true },
            });
            await settle();
        };

        it("offers Bring along in a card of its own, with the same line as the Brick page", async () => {
            await mountCard({ enabled: true });
            expect(byId("brickBringAlong")?.textContent?.trim()).toBe("Bring along");
            expect(byId("brickBringAlong")?.classList.contains("go")).toBe(true);
            expect(target.querySelector(".bvc-block.framed")).not.toBeNull();
            expect(text()).toContain("Recipe Brick walks beside you at Universe.");
            expect(byId("brickOff")).toBeNull();
        });

        it("brings it along from there, and then offers End visit", async () => {
            game.startBrickVisit.mockResolvedValue({ state: "visiting", place: "Universe" });
            await mountCard({ enabled: true });
            byId("brickBringAlong")?.click();
            await settle();
            expect(game.startBrickVisit).toHaveBeenCalledWith(MADE, "/@/team/universe/room");
            expect(byId("brickVisiting")?.textContent).toContain("Visiting Universe with you");
            expect(byId("brickEndVisit")).not.toBeNull();
            expect(target.querySelector(".bvc-block.framed.violet")).not.toBeNull();
        });

        it("says a place that does not take visiting Bricks, in a card", async () => {
            game.getBrickVisit.mockResolvedValue({ state: "blocked", place: "Studio" });
            await mountCard({ enabled: true });
            expect(byId("brickVisitBlocked")?.textContent?.trim()).toBe(
                "Studio doesn't take visiting Bricks. Recipe Brick still answers in your direct messages here."
            );
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("says where a Brick lives, with Take it out, instead of Bring along", async () => {
            game.getBrickHome.mockResolvedValue({
                home: { roomUrl: "/@/team/universe/lobby", roomName: "Lobby", worldName: "Team", spot: { x: 1, y: 2 } },
            });
            await mountCard({ enabled: true });
            expect(byId("brickBringAlong")).toBeNull();
            expect(byId("brickHomeLine")?.textContent?.trim()).toContain("Lives in Lobby.");
            expect(byId("brickTakeOut")?.textContent?.trim()).toBe("Take it out of Lobby");
        });

        it("says a Brick is off, with Turn on, and offers no Bring along while it is", async () => {
            game.changeMyBrick.mockResolvedValue({});
            await mountCard({ enabled: false });
            expect(byId("brickOff")?.textContent).toContain("Recipe Brick is off");
            expect(byId("brickOff")?.textContent).toContain(
                "It doesn't answer or work on anything until you turn it on."
            );
            expect(byId("brickBringAlong")).toBeNull();

            byId("brickTurnOn")?.click();
            await settle();
            expect(game.changeMyBrick).toHaveBeenCalledWith(MADE, { enabled: true });
        });

        it("tells the person when it could not be turned on", async () => {
            game.changeMyBrick.mockRejectedValue(new Error("offline"));
            await mountCard({ enabled: false });
            byId("brickTurnOn")?.click();
            await settle();
            expect(game.warn).toHaveBeenCalledWith("Couldn't change that. Try again.");
        });

        it("does not say a Brick is off on its own page, which has its own switch", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made({ enabled: false })], deleted: [] });
            await open();
            rows()[1].click();
            await settle();
            expect(byId("brickOff")).toBeNull();
            expect(target.querySelector(".bvc-block.framed")).toBeNull();
        });
    });

    describe("a Brick that lives in a room (#2005)", () => {
        const HOME = {
            roomUrl: "/@/team/universe/room",
            roomName: "Reception",
            universeName: "Universe",
        };
        const click = async (id: string) => {
            byId(id)?.click();
            await settle();
        };
        const openMade = async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            await open();
            rows()[1].click();
            await settle();
        };

        it("says nothing about a home for a Brick that lives nowhere, and keeps Bring along", async () => {
            await openMade();
            expect(game.getBrickHome).toHaveBeenCalledWith(MADE);
            expect(byId("brickTakeOut")).toBeNull();
            expect(byId("brickShowOnMap")).toBeNull();
            expect(byId("brickHomeLine")).toBeNull();
            expect(byId("brickBringAlong")).not.toBeNull();
        });

        it("says nothing when Orbit could not tell where it lives", async () => {
            game.getBrickHome.mockRejectedValue(new Error("offline"));
            await openMade();
            expect(byId("brickTakeOut")).toBeNull();
            expect(byId("brickHomeLine")).toBeNull();
        });

        it("offers Show on map and Take it out of this room when it lives in the room the person is in", async () => {
            game.getBrickHome.mockResolvedValue({ home: HOME });
            await openMade();
            expect(byId("brickShowOnMap")?.textContent?.trim()).toBe("Show on map");
            expect(byId("brickTakeOut")?.textContent?.trim()).toBe("Take it out of this room");
            expect(byId("brickHomeLine")?.textContent?.trim()).toBe(
                "Lives in Reception. Anyone in the room can talk to it. Your own chat with it carries on as before."
            );
            // A Brick that lives here is not also brought along
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("offers only Take it out of {room} when it lives in another room", async () => {
            game.getBrickHome.mockResolvedValue({
                home: { ...HOME, roomUrl: "/@/team/universe/studio", roomName: "Studio" },
            });
            await openMade();
            expect(byId("brickShowOnMap")).toBeNull();
            expect(byId("brickTakeOut")?.textContent?.trim()).toBe("Take it out of Studio");
            // One place at a time: a Brick with a home anywhere is not brought along until it is taken out
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("says where it lives, and what to do first, when it was given a home since the page was read", async () => {
            game.startBrickVisit.mockRejectedValue(
                Object.assign(new Error("lives in a room"), { status: 409, reason: "lives_in", place: "Studio" })
            );
            await openMade();
            expect(byId("brickBringAlong")).not.toBeNull();
            game.getBrickHome.mockResolvedValue({
                home: { ...HOME, roomUrl: "/@/team/universe/studio", roomName: "Studio" },
            });
            await click("brickBringAlong");
            expect(game.warn).toHaveBeenCalledWith("It lives in Studio. Take it out first, or place it elsewhere.");
            expect(game.syncVisitingBrick).not.toHaveBeenCalled();
            expect(byId("brickTakeOut")?.textContent?.trim()).toBe("Take it out of Studio");
            expect(byId("brickBringAlong")).toBeNull();
        });

        it("shows no home on the page of another Brick whose home could not be read, never the last one's (Sentry on #2055)", async () => {
            game.getBrickHome.mockImplementation((id: string) =>
                id === MADE ? Promise.resolve({ home: HOME }) : Promise.reject(new Error("offline"))
            );
            await openMade();
            expect(byId("brickTakeOut")).not.toBeNull();
            byId("edit-panel-back")?.click();
            await settle();
            rows()[0].click();
            await settle();
            expect(game.getBrickHome).toHaveBeenCalledWith(BRICK);
            expect(byId("brickTakeOut")).toBeNull();
            expect(byId("brickHomeLine")).toBeNull();
        });

        it("points the camera at it on Show on map", async () => {
            const find = vi.fn<(brickId: string) => boolean>().mockReturnValue(true);
            provideBrickLocator(find);
            game.getBrickHome.mockResolvedValue({ home: HOME });
            await openMade();
            await click("brickShowOnMap");
            expect(find).toHaveBeenCalledWith(MADE);
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("takes it out, tells the bot server, and goes back to offering Bring along", async () => {
            game.getBrickHome.mockResolvedValue({ home: HOME });
            game.takeBrickOut.mockResolvedValue({ ok: true });
            await openMade();
            await click("brickTakeOut");
            expect(game.takeBrickOut).toHaveBeenCalledWith(MADE);
            expect(game.notifyRoomEnter).toHaveBeenCalledWith("/@/team/universe/room");
            expect(byId("brickTakeOut")).toBeNull();
            expect(byId("brickHomeLine")).toBeNull();
            expect(byId("brickBringAlong")).not.toBeNull();
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("says so, and keeps it where it is, when it could not be taken out", async () => {
            game.getBrickHome.mockResolvedValue({ home: HOME });
            game.takeBrickOut.mockRejectedValue(new Error("offline"));
            await openMade();
            await click("brickTakeOut");
            expect(game.warn).toHaveBeenCalledWith("Couldn't take Recipe Brick out. Try again.");
            expect(byId("brickTakeOut")).not.toBeNull();
            expect(game.notifyRoomEnter).not.toHaveBeenCalled();
        });
    });

    describe("the Usage row (#1999)", () => {
        it("sits under the list and says in a line where the Universe AI bar is", async () => {
            await open();
            const row = byId("bricksUsageRow");
            expect(row?.textContent?.replace(/\s+/g, " ").trim()).toBe("Usage Universe AI · plenty left");
        });

        it("says when it is low, and when it is full again", async () => {
            game.getMyUsage.mockResolvedValue({
                chat: { left: 0.1, words: "low", fullAgainAt: new Date(Date.now() + 3_600_000).toISOString() },
                computer: null,
                storage: null,
                extra: null,
            });
            await open();
            expect(byId("bricksUsageRow")?.textContent).toMatch(/Universe AI · almost used up · full again at /);
        });

        it("says the real count when Orbit sends one, never plenty", async () => {
            game.getMyUsage.mockResolvedValue({
                chat: {
                    left: 0.6,
                    words: "plenty",
                    fullAgainAt: null,
                    replies: { available: 18, total: 30, inProgress: 0, running: true },
                },
            });
            await open();
            const row = byId("bricksUsageRow")?.textContent?.replace(/\s+/g, " ").trim();
            expect(row).toBe("Usage Universe AI · 18 of 30 replies");
        });

        it("says none are available with when they come back, and says how many while none is running", async () => {
            game.getMyUsage.mockResolvedValue({
                chat: {
                    left: 0,
                    words: "out",
                    fullAgainAt: new Date(Date.now() + 3_600_000).toISOString(),
                    replies: { available: 0, total: 30, inProgress: 0, running: true },
                },
            });
            await open();
            expect(byId("bricksUsageRow")?.textContent).toMatch(/Universe AI · no replies available · resets at /);
            page?.$destroy();
            forgetMyUsage();
            game.getMyUsage.mockResolvedValue({
                chat: {
                    left: 1,
                    words: "plenty",
                    fullAgainAt: null,
                    replies: { available: 30, total: 30, inProgress: 0, running: false },
                },
            });
            await open();
            expect(byId("bricksUsageRow")?.textContent).toContain("Universe AI · 30 replies available");
        });

        it("opens the Usage page on a receipt when a link under a Brick's answer asks for it", async () => {
            game.getMyUsage.mockResolvedValue({
                chat: { left: 1, words: "plenty", fullAgainAt: null },
                activity: [
                    {
                        id: "act_1",
                        title: "Trip page",
                        at: new Date().toISOString(),
                        spentMicros: 60000,
                        category: "apps",
                        lines: [{ label: "Instant research", amountMicros: 60000 }],
                    },
                ],
            });
            await open();
            expect(byId("usagePage")).toBeNull();
            openUsagePage({ receiptId: "act_1" });
            await settle();
            expect(byId("usagePage")).not.toBeNull();
            expect(byId("usageReceipt")).not.toBeNull();
            expect(byId("bricksPage")).toBeNull();
        });

        it("opens the same receipt again when a link asks for it a second time while the page is open", async () => {
            game.getMyUsage.mockResolvedValue({
                chat: { left: 1, words: "plenty", fullAgainAt: null },
                activity: [
                    {
                        id: "act_1",
                        title: "Trip page",
                        at: new Date().toISOString(),
                        spentMicros: 60000,
                        category: "apps",
                        lines: [{ label: "Instant research", amountMicros: 60000 }],
                    },
                ],
            });
            await open();
            openUsagePage({ receiptId: "act_1" });
            await settle();
            expect(byId("usageReceipt")).not.toBeNull();
            byId("usageActivity")?.click();
            await settle();
            expect(byId("usageReceipt")).toBeNull();
            openUsagePage({ receiptId: "act_1" });
            await settle();
            expect(byId("usageReceipt")).not.toBeNull();
        });

        it("still works when the usage could not be read", async () => {
            game.getMyUsage.mockRejectedValue(new Error("down"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await open();
            warn.mockRestore();
            expect(byId("bricksUsageRow")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Usage Universe AI");
        });

        it("opens the Usage page, and Back returns to the Bricks", async () => {
            await open();
            byId("bricksUsageRow")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            expect(byId("usagePage")).not.toBeNull();
            expect(byId("bricksPage")).toBeNull();
            target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
            await settle();
            expect(byId("usagePage")).toBeNull();
            expect(rows()).toHaveLength(2);
        });
    });

    describe("the Apps row (#2001)", () => {
        const app = (name: string, id = name.toLowerCase()) => ({
            id,
            name,
            authType: "oauth",
            source: "catalog",
            connected: true,
            reconnectRequired: false,
            signInLostAt: null,
            connectedAt: "2026-11-10T09:00:00.000Z",
            lendable: false,
            kind: "mcp",
            keyLast4: null,
            keyMode: null,
            bricks: [],
        });

        it("sits above the Usage row and says what could be connected while nothing is", async () => {
            await open();
            expect(byId("bricksAppsRow")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
                "Apps Connect email, calendar, GitHub and more"
            );
        });

        it("names the connected apps, and counts the rest", async () => {
            game.getMyApps.mockResolvedValue({
                apps: [app("Gmail"), app("Google Calendar"), app("GitHub"), app("Notion"), app("Slack")],
                bricks: [],
            });
            await open();
            expect(byId("bricksAppsRow")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
                "Apps Gmail, Google Calendar, GitHub and 2 more"
            );
        });

        it("opens the Apps page, and Back returns to the Bricks", async () => {
            await open();
            byId("bricksAppsRow")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            expect(byId("appsPage")).not.toBeNull();
            expect(byId("bricksPage")).toBeNull();
            target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
            await settle();
            expect(byId("appsPage")).toBeNull();
            expect(rows()).toHaveLength(2);
        });
    });

    // Last in this file: opening a Brick from Goals and tasks leaves the next Brick page open on that group
    describe("the Goals and tasks row (#2002, mock t-7-all)", () => {
        const goal = (over: Record<string, unknown> = {}) => ({
            id: "g1",
            brickId: MADE,
            brickName: "Recipe Brick",
            kind: "goal",
            words: "Plan the weekend menu",
            cadence: { type: "none" },
            nextDueAt: null,
            steps: [],
            state: "on",
            setBy: "you",
            checks: [],
            ...over,
        });

        it("sits first under the list, before Apps and Usage, and says in a line what is going on", async () => {
            game.getAllBrickItems.mockResolvedValue({ items: [goal()] });
            await open();
            const under = [...target.querySelectorAll<HTMLElement>(".bk-use > div")].map((one) => one.dataset.testid);
            expect(under).toEqual(["bricksGoalsRow", "bricksAppsRow", "bricksUsageRow"]);
            expect(byId("bricksGoalsRow")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Goals and tasks 1 goal");
        });

        it("says it is optional when nothing is set, and still works when the list could not be read", async () => {
            await open();
            expect(byId("bricksGoalsRow")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
                "Goals and tasks Optional · nothing set yet"
            );
            page?.$destroy();
            game.getAllBrickItems.mockRejectedValue(new Error("down"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await open();
            warn.mockRestore();
            byId("bricksGoalsRow")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            expect(byId("goalsPageFailed")).not.toBeNull();
        });

        it("opens the page across all Bricks, and Back returns to the Bricks", async () => {
            game.getAllBrickItems.mockResolvedValue({ items: [goal()] });
            await open();
            byId("bricksGoalsRow")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            expect(byId("goalsPage")).not.toBeNull();
            expect(byId("bricksPage")).toBeNull();
            expect(byId("goalsPageRow")?.textContent).toContain("Recipe Brick · On track");
            target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
            await settle();
            expect(byId("goalsPage")).toBeNull();
            expect(rows()).toHaveLength(2);
        });

        it("reads the list again when a Brick's own page closes, since its goals could have changed there", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            game.getAllBrickItems.mockResolvedValue({ items: [goal()] });
            await open();
            expect(byId("bricksGoalsRow")?.textContent).toContain("1 goal");
            expect(game.getAllBrickItems).toHaveBeenCalledTimes(1);
            rows()[1].click();
            await settle();
            // Done on the Brick's page: nothing is in progress any more
            game.getAllBrickItems.mockResolvedValue({
                items: [goal({ state: "done", doneAt: "2026-11-16T05:00:00.000Z" })],
            });
            target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
            await settle();
            expect(game.getAllBrickItems).toHaveBeenCalledTimes(2);
            expect(byId("bricksGoalsRow")?.textContent).toContain("1 goal done");
        });

        it("opens when a Brick's words link to it", async () => {
            await open();
            openGoalsPage();
            await settle();
            expect(byId("goalsPage")).not.toBeNull();
        });

        it("opens a tapped one on its Brick's page, on Goals and tasks, and Back returns to the list it came from", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            game.getAllBrickItems.mockResolvedValue({ items: [goal()] });
            await open();
            byId("bricksGoalsRow")?.querySelector<HTMLElement>("button")?.click();
            await settle();
            byId("goalsPageRow")?.click();
            await settle();
            expect(byId("goalsPage")).toBeNull();
            expect(game.getBot).toHaveBeenLastCalledWith(MADE);
            expect(target.querySelector<HTMLInputElement>('[data-testid="bot-name"]')?.value).toBe("Recipe Brick");
            expect(byId("bot-page-group-goals")?.classList.contains("open")).toBe(true);
            target.querySelector<HTMLElement>('[data-testid="edit-panel-back"]')?.click();
            await settle();
            expect(byId("goalsPage")).not.toBeNull();
        });
    });

    describe("on a wide panel, beside the list", () => {
        const goal = {
            id: "g1",
            brickId: BRICK,
            brickName: "Brick",
            kind: "goal",
            words: "Visa in hand before 12 Dec",
            cadence: { type: "daily", time: "08:00", days: [0, 1, 2, 3, 4, 5, 6] },
            nextDueAt: "2099-11-15T13:00:00.000Z",
            steps: [
                { text: "Book the appointment", state: "done" },
                { text: "Send the papers", state: "doing" },
                { text: "Collect the passport", state: "todo" },
            ],
            state: "on",
            setBy: "you",
        };
        const byIds = (id: string) => [...target.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
        const words = (el: Element | null) =>
            (el?.textContent ?? "").replace(new RegExp("[\\u202f\\u00a0]", "g"), " ").replace(/\s+/g, " ").trim();
        const split = () => target.querySelector(".bks")?.classList.contains("split");

        async function openWide() {
            page = new BricksPage({ target, props: { beside: true } });
            await settle();
        }
        async function tap(el: HTMLElement | null | undefined) {
            if (!el) throw new Error("Nothing to tap");
            el.click();
            await settle();
        }
        const room = (id: string) => ({ id } as unknown as ChatRoom);

        beforeEach(() => selectedRoomStore.set(undefined));
        afterEach(() => selectedRoomStore.set(undefined));

        it("keeps the list, and says where a Brick's page will show until one is chosen", async () => {
            await openWide();
            expect(split()).toBe(true);
            expect(byId("bricksPage")).not.toBeNull();
            expect(words(byId("bricksChoose"))).toBe("Choose a Brick to see its page here");
            expect(byId("brickPage")).toBeNull();
        });

        it("says nothing and leaves the right side to a conversation that is open", async () => {
            selectedRoomStore.set(room("!open"));
            await openWide();
            expect(split()).toBe(false);
            expect(byId("bricksChoose")).toBeNull();
        });

        it("opens the chosen Brick beside the list, marks its row, and follows another tap", async () => {
            await openWide();
            await tap(byIds("bricksRow")[0]);
            expect(byId("bricksPage")).not.toBeNull();
            expect(byId("brickPage")).not.toBeNull();
            expect(byIds("bricksRow")[0].getAttribute("aria-current")).toBe("true");
            // Nothing to go back to: the list is right there
            expect(byId("brickPage")?.querySelector('[data-testid="edit-panel-back"]')).toBeNull();

            await tap(byIds("bricksRow")[1]);
            expect(target.querySelectorAll('[data-testid="brickPage"]')).toHaveLength(1);
            expect(byIds("bricksRow")[1].getAttribute("aria-current")).toBe("true");
            expect(byIds("bricksRow")[0].getAttribute("aria-current")).toBeNull();
            expect(game.getBot).toHaveBeenLastCalledWith(MADE);
        });

        it("makes way for a conversation that is opened, and not for the same one read again", async () => {
            selectedRoomStore.set(room("!open"));
            await openWide();
            await tap(byIds("bricksRow")[0]);
            expect(split()).toBe(true);

            // The chat server sent the same conversation again: nobody asked for it
            selectedRoomStore.set(room("!open"));
            await settle();
            expect(byId("brickPage")).not.toBeNull();

            selectedRoomStore.set(room("!other"));
            await settle();
            expect(byId("brickPage")).toBeNull();
            expect(byId("bricksPage")).not.toBeNull();
            expect(split()).toBe(false);
        });

        it("opens a page from its chat on the right like a chosen Brick, over that chat, and Back leaves the chat as it was", async () => {
            selectedRoomStore.set(room("!brick"));
            openBrickPage(BRICK, { backToChat: true, chatKept: true } as { backToChat: boolean });
            await openWide();
            // The list stays on the left and the Brick's settings take the right, where the chat is
            expect(byId("bricksPage")).not.toBeNull();
            expect(byId("brickPage")).not.toBeNull();
            expect(split()).toBe(true);
            expect(get(selectedRoomStore)?.id).toBe("!brick");

            byId("edit-panel-back")?.click();
            await settle();
            // The page is gone and the same chat is still the open one: nothing opens it again
            expect(get(bricksPageOpenStore)).toBe(false);
            expect(game.openBrickChat).not.toHaveBeenCalled();
            expect(get(selectedRoomStore)?.id).toBe("!brick");
        });

        it("opens the chosen goal beside Goals and tasks, with its steps, next check and buttons", async () => {
            game.getAllBrickItems.mockResolvedValue({ items: [goal] });
            await openWide();
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));
            expect(words(byId("bricksChoose"))).toBe("Choose a goal or task to see it here");

            await tap(byId("goalsPageRow"));
            expect(byId("goalsPage")).not.toBeNull();
            expect(byId("brickPage")).toBeNull();
            expect(words(byId("goalDetailWords"))).toBe("Visa in hand before 12 Dec");
            expect(byIds("goalDetailStep").map(words)).toEqual([
                "Book the appointment Done",
                "Send the papers In progress",
                "Collect the passport Next",
            ]);
            expect(words(byId("goalDetailNext"))).toContain("15 Nov");
            expect(byId("goalsPageRow")?.getAttribute("aria-current")).toBe("true");

            await tap(byId("goalDetailPause"));
            expect(game.tapBrickItem).toHaveBeenCalledWith(BRICK, "g1", "pause");

            // Its Brick's line opens the Brick's page in the same place
            await tap(byId("goalDetailBrick"));
            expect(byId("brickPage")).not.toBeNull();
            expect(byId("goalsPage")).not.toBeNull();
        });

        it("keeps what was tapped on one goal off the next one chosen, also when its answer comes late", async () => {
            const other = { ...goal, id: "g2", words: "Passport renewed" };
            game.getAllBrickItems.mockResolvedValue({ items: [goal, other] });
            let answer: (value: unknown) => void = () => undefined;
            game.tapBrickItem.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await openWide();
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));

            await tap(byIds("goalsPageRow")[0]);
            const runFirst = words(byId("goalDetailRun"));
            await tap(byId("goalDetailRun"));

            // Run now is still on its way: the other goal's buttons are its own
            await tap(byIds("goalsPageRow")[1]);
            expect(words(byId("goalDetailWords"))).toBe("Passport renewed");
            expect(byId("goalDetailRun")?.hasAttribute("disabled")).toBe(false);

            // Back on the first: its Run now is still on its way, so it is not offered again
            await tap(byIds("goalsPageRow")[0]);
            expect(byId("goalDetailRun")?.hasAttribute("disabled")).toBe(true);
            await tap(byId("goalDetailRun"));
            await tap(byIds("goalsPageRow")[1]);

            answer({});
            await settle();
            expect(words(byId("goalDetailRun"))).toBe(runFirst);
            expect(byId("goalDetailRun")?.hasAttribute("disabled")).toBe(false);
            expect(game.tapBrickItem.mock.calls.map((call) => call[1])).toEqual(["g1"]);

            // The one that was run says so when chosen again
            await tap(byIds("goalsPageRow")[0]);
            expect(words(byId("goalDetailRun"))).not.toBe(runFirst);
        });

        it("holds a row's Run now while the same check's is on its way beside it", async () => {
            const check = { ...goal, id: "s9", kind: "watch", words: "the front door", steps: [] };
            game.getAllBrickItems.mockResolvedValue({ items: [check] });
            let answer: (value: unknown) => void = () => undefined;
            game.tapBrickItem.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await openWide();
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));
            await tap(byId("goalsPageRow"));

            await tap(byId("goalDetailRun"));
            expect(byId("goalsPageRun")?.hasAttribute("disabled")).toBe(true);
            await tap(byId("goalsPageRun"));
            expect(game.tapBrickItem).toHaveBeenCalledTimes(1);
            answer({});
            await settle();
        });

        it("gives a check that keeps to hours its Change button and line beside the list, as on the Brick's page", async () => {
            const check = {
                ...goal,
                id: "s1",
                kind: "watch",
                words: "the gate sensor",
                cadence: { type: "every", minutes: 60, from: "08:00", to: "18:00" },
                steps: [],
            };
            game.getAllBrickItems.mockResolvedValue({ items: [check] });
            await openWide();
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));
            await tap(byId("goalsPageRow"));
            expect(byId("goalDetailChange")).not.toBeNull();
            expect(words(byId("goalDetailHours"))).not.toBe("");
            // Its line already says when it comes next: not said a second time
            expect(words(byId("goalDetailStatus")).match(/Next check/g)).toHaveLength(1);
            expect(byId("goalDetailNext")).toBeNull();
        });

        it("closes an open Brick page when a row under the list is tapped", async () => {
            await openWide();
            await tap(byIds("bricksRow")[0]);
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));
            expect(byId("goalsPage")).not.toBeNull();
            expect(byId("brickPage")).toBeNull();
        });

        it("keeps a check in step between Goals and tasks and its Brick's page beside it", async () => {
            const check = { ...goal, id: "s7", kind: "watch", words: "the side door", steps: [] };
            let stored: Record<string, unknown> = check;
            game.getAllBrickItems.mockImplementation(() => Promise.resolve({ items: [stored] }));
            game.getBrickItems.mockImplementation(() => Promise.resolve({ items: [stored] }));
            let answer: (value: unknown) => void = () => undefined;
            game.tapBrickItem.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await openWide();
            await tap(byId("bricksGoalsRow")?.querySelector<HTMLElement>("button"));
            await tap(byId("goalsPageRow"));
            await tap(byId("goalDetailBrick"));
            expect(byId("goalsPage")).not.toBeNull();
            expect(byId("goalRun")).not.toBeNull();

            // Run now on the Brick's page: the same check's on the left waits with it, and sends nothing of its own
            await tap(byId("goalRun"));
            expect(byId("goalsPageRun")?.hasAttribute("disabled")).toBe(true);
            await tap(byId("goalsPageRun"));
            expect(game.tapBrickItem).toHaveBeenCalledTimes(1);
            answer({});
            await settle();

            // Pause on the left: the Brick's page on the right offers Resume
            stored = { ...check, state: "paused" };
            await tap(byId("goalsPagePause"));
            expect(byId("goalResume")).not.toBeNull();
            expect(byId("goalPause")).toBeNull();
        });

        it("leaves the next Brick's page open when the delete of the one before lands late", async () => {
            game.listMyBricks.mockResolvedValue({ bricks: [card(), made()], deleted: [], undoDays: 7 });
            let answer: (value: unknown) => void = () => undefined;
            game.deleteMyBrick.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await openWide();
            await tap(byIds("bricksRow")[1]);
            await tap(byId("brickDelete"));
            await tap(byId("brickDeleteConfirm"));
            expect(game.deleteMyBrick).toHaveBeenCalledWith(MADE);

            await tap(byIds("bricksRow")[0]);
            answer({
                brick: made({
                    enabled: false,
                    deletedAt: "2026-11-11T18:00:00.000Z",
                    goneAt: "2026-11-18T18:00:00.000Z",
                }),
            });
            await settle();
            expect(byId("brickPage")).not.toBeNull();
            expect(byIds("bricksRow")[0].getAttribute("aria-current")).toBe("true");
        });

        it.each([
            ["bricksGoalsRow", "goalsPage"],
            ["bricksUsageRow", "usagePage"],
        ])("closes Apps, opened from a Brick's page, when %s is tapped", async (row, asked) => {
            await openWide();
            await tap(byIds("bricksRow")[0]);
            openAppsPage();
            await settle();
            expect(byId("appsPage")).not.toBeNull();
            expect(byId("bricksPage")).not.toBeNull();

            await tap(byId(row)?.querySelector<HTMLElement>("button"));
            expect(byId("appsPage")).toBeNull();
            expect(byId(asked)).not.toBeNull();
        });
    });
});
