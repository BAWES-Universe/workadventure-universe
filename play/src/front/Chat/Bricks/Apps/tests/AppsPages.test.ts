import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

const game = vi.hoisted(() => ({
    getMyApps: vi.fn<() => Promise<unknown>>(),
    getAppCatalog: vi.fn<() => Promise<unknown>>(),
    getReadyMadeApps: vi.fn<() => Promise<unknown>>(),
    getInstantApps: vi.fn<() => Promise<unknown>>(),
    getAppDirectory: vi.fn<(query: unknown) => Promise<unknown>>(),
    getAppDirectoryGroups: vi.fn<() => Promise<unknown>>(),
    getAppAsks: vi.fn<() => Promise<unknown>>(),
    askForAppName: vi.fn<(name: string) => Promise<unknown>>(),
    getMyApp: vi.fn<(id: string) => Promise<unknown>>(),
    getMyAppUniverses: vi.fn<() => Promise<unknown>>(),
    getUniverseApps: vi.fn<(id: string) => Promise<unknown>>(),
    getTeamApp: vi.fn<(id: string) => Promise<unknown>>(),
    lendApp: vi.fn<(id: string, lend: unknown) => Promise<unknown>>(),
    changeAppLend: vi.fn<(id: string, universe: string, change: unknown) => Promise<unknown>>(),
    takeAppBack: vi.fn<(id: string, universe: string) => Promise<unknown>>(),
    letBrickUseApp: vi.fn<(id: string, botId: string) => Promise<unknown>>(),
    removeBrickFromApp: vi.fn<(id: string, botId: string) => Promise<unknown>>(),
    disconnectMyApp: vi.fn<(id: string) => Promise<unknown>>(),
    addTeamAppManager: vi.fn<(id: string, userId: string) => Promise<unknown>>(),
    removeTeamAppManager: vi.fn<(id: string, personId: string) => Promise<unknown>>(),
    disconnectTeamApp: vi.fn<(id: string) => Promise<unknown>>(),
    getAppsABotCouldUse: vi.fn<(botId: string) => Promise<unknown>>(),
    letBotUseApp: vi.fn<(botId: string, connectionId: string) => Promise<unknown>>(),
    discoverMcpOAuthEndpoints: vi.fn<(url: string, callback: string) => Promise<unknown>>(),
    addMyApp: vi.fn<(app: unknown) => Promise<unknown>>(),
    getMyAppThings: vi.fn<(id: string) => Promise<unknown>>(),
    getBotMcpServers: vi.fn<(botId: string) => Promise<unknown>>(),
    getMcpServerTools: vi.fn<(botId: string, serverId: string) => Promise<unknown>>(),
    saveGitHubKey: vi.fn<(key: string) => Promise<unknown>>(),
    dropGitHubKey: vi.fn<() => Promise<unknown>>(),
    getAppShare: vi.fn<(id: string, botId: string) => Promise<unknown>>(),
    startAppShare: vi.fn<(id: string, botId: string, start: unknown) => Promise<unknown>>(),
    changeAppShare: vi.fn<(id: string, botId: string, change: unknown) => Promise<unknown>>(),
    stopAppShare: vi.fn<(id: string, botId: string) => Promise<unknown>>(),
    getAppPages: vi.fn<(id?: string, since?: string) => Promise<unknown>>(),
    stopAppPage: vi.fn<(jobId: string) => Promise<unknown>>(),
    getPageSales: vi.fn<(jobId: string, ask?: unknown) => Promise<unknown>>(),
    checkPageRefunds: vi.fn<(jobId: string) => Promise<unknown>>(),
    markSale: vi.fn<(orderId: string, sent: boolean) => Promise<unknown>>(),
    markItemSoldOut: vi.fn<(jobId: string, itemId: string, soldOut: boolean) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
    appLogoUrl: vi.fn<(path: string) => string | null>(),
}));
// The tests run Svelte's server build, where onMount does nothing; the pages read on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../../../external-modules/bots/services/BotApiService", () => ({
    botApiService: {
        isInitialized: () => true,
        getMyApps: game.getMyApps,
        getAppCatalog: game.getAppCatalog,
        getReadyMadeApps: game.getReadyMadeApps,
        getInstantApps: game.getInstantApps,
        getAppDirectory: game.getAppDirectory,
        getAppDirectoryGroups: game.getAppDirectoryGroups,
        getAppAsks: game.getAppAsks,
        askForAppName: game.askForAppName,
        appLogoUrl: game.appLogoUrl,
        getMyApp: game.getMyApp,
        getMyAppUniverses: game.getMyAppUniverses,
        getUniverseApps: game.getUniverseApps,
        getTeamApp: game.getTeamApp,
        lendApp: game.lendApp,
        changeAppLend: game.changeAppLend,
        takeAppBack: game.takeAppBack,
        letBrickUseApp: game.letBrickUseApp,
        removeBrickFromApp: game.removeBrickFromApp,
        disconnectMyApp: game.disconnectMyApp,
        addTeamAppManager: game.addTeamAppManager,
        removeTeamAppManager: game.removeTeamAppManager,
        disconnectTeamApp: game.disconnectTeamApp,
        getAppsABotCouldUse: game.getAppsABotCouldUse,
        letBotUseApp: game.letBotUseApp,
        discoverMcpOAuthEndpoints: game.discoverMcpOAuthEndpoints,
        addMyApp: game.addMyApp,
        getMyAppThings: game.getMyAppThings,
        getBotMcpServers: game.getBotMcpServers,
        // What the Brick's own screens ask for once opened: these tests only check that they open
        getMcpServerTools: game.getMcpServerTools,
        saveGitHubKey: game.saveGitHubKey,
        dropGitHubKey: game.dropGitHubKey,
        getAppShare: game.getAppShare,
        startAppShare: game.startAppShare,
        changeAppShare: game.changeAppShare,
        stopAppShare: game.stopAppShare,
        getAppPages: game.getAppPages,
        stopAppPage: game.stopAppPage,
        getPageSales: game.getPageSales,
        checkPageRefunds: game.checkPageRefunds,
        markSale: game.markSale,
        markItemSoldOut: game.markItemSoldOut,
    },
}));
// A Brick wearing a WOKA is drawn by the game's picture loader, which has nothing to do with these pages
vi.mock("../../BrickLookPicture", async () => {
    const store = await import("svelte/store");
    return { brickPicture: () => store.readable(undefined) };
});
// The pictures of the person's Bricks: only what the page reads from the store
vi.mock("../../MyBricksStore", async () => {
    const store = await import("svelte/store");
    return {
        myBricksStore: store.writable([{ id: "b1", name: "Brick", characterTextureId: "brick-orange" }]),
        loadMyBricks: vi.fn(() => Promise.resolve()),
    };
});
vi.mock("../../../../Stores/ErrorStore", () => ({ warningMessageStore: { addWarningMessage: game.warn } }));
vi.mock("../../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});
vi.mock("../../../../Stores/MapEditorStore", async () => {
    const store = await import("svelte/store");
    return { mapEditorVisibilityStore: store.writable(false) };
});
vi.mock("../Reconnect", () => ({
    reconnectApp: vi.fn(() => Promise.resolve("done")),
    signInInPopup: vi.fn(() => Promise.resolve("done")),
}));

import { get } from "svelte/store";
import { reconnectApp } from "../Reconnect";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import AddManagerSheet from "../AddManagerSheet.svelte";
import AppPage from "../AppPage.svelte";
import AppsPage from "../AppsPage.svelte";
import { appBrickStart, requestAppBrick, requestAppPage, takeAppBrickStart } from "../AppLink";
import { forgetMyApps } from "../AppsStore";
import { keySaves } from "../KeyForm";
import GitHubWaitingSheet from "../GitHubWaitingSheet.svelte";
import LendSheet from "../LendSheet.svelte";
import MoreApps from "../MoreApps.svelte";
import TeamAppPage from "../TeamAppPage.svelte";
import TeamAppsPage from "../TeamAppsPage.svelte";

const HEADINGS = { lookUp: "rightAway", make: "rightAway", change: "asksFirst", deleteSend: "asksFirst" };
const tavily = (over: Record<string, unknown> = {}) => ({
    id: "tavily",
    name: "Tavily",
    authType: "api-key",
    source: "link",
    connected: true,
    reconnectRequired: false,
    signInLostAt: null,
    connectedAt: "2026-11-04T09:00:00.000Z",
    lendable: true,
    kind: "mcp",
    keyLast4: null,
    keyMode: null,
    bricks: [{ botId: "b1", botName: "Brick", serverId: "s1", enabled: true, headings: HEADINGS }],
    ...over,
});
const gmail = tavily({ id: "gmail", name: "Gmail", authType: "oauth", source: "catalog", lendable: false });
const lentRow = (over: Record<string, unknown> = {}) => ({
    universeId: "u1",
    universeName: "BAWES Universe",
    things: null,
    usesPerDay: 200,
    usedToday: 12,
    bots: [{ botId: "g", botName: "Guide", serverId: "sg", enabled: true, usesThisMonth: 34 }],
    ...over,
});
const appPage = (over: Record<string, unknown> = {}) => ({
    app: tavily(),
    canLetUse: [{ id: "b2", name: "Studio Brick" }],
    lentTo: [],
    canLendTo: [
        { id: "u1", name: "BAWES Universe", access: "owner" },
        { id: "u2", name: "Kuwait Makers", access: "manage" },
    ],
    ...over,
});
const shareJob = (over: Record<string, unknown> = {}) => ({
    tool: "search",
    title: "Search the web",
    description: "Looks things up",
    heading: "lookUp",
    picked: false,
    needsPicking: false,
    inputs: [
        { name: "query", required: true, picked: false },
        { name: "max_results", required: false, picked: false },
    ],
    returns: { names: ["title", "url", "content"], picked: null },
    ...over,
});
const shareView = (over: Record<string, unknown> = {}) => ({
    shareable: true,
    shared: false,
    reachable: true,
    limits: { usesPerDayEveryone: 50, usesPerDayPerson: 5 },
    usedToday: 0,
    jobs: [shareJob()],
    ...over,
});
/** The view of a Brick that shares Search the web, with the one job picked as the owner left it */
const sharedView = (over: Record<string, unknown> = {}) =>
    shareView({
        shared: true,
        usedToday: 12,
        jobs: [
            shareJob({
                picked: true,
                inputs: [
                    { name: "query", required: true, picked: true },
                    { name: "max_results", required: false, picked: false },
                ],
                returns: { names: ["title", "url", "content"], picked: ["title", "url"] },
            }),
            shareJob({
                tool: "extract",
                title: "Read a page",
                description: null,
                inputs: [],
                returns: { names: null, picked: null },
            }),
        ],
        ...over,
    });
const teamApp = (over: Record<string, unknown> = {}) => ({
    id: "notion",
    name: "Notion",
    universeId: "u1",
    universeName: "BAWES Universe",
    authType: "oauth",
    connected: true,
    reconnectRequired: false,
    signInLostAt: null,
    connectedAt: "2026-11-12T09:00:00.000Z",
    connectedBy: { id: "k", name: "Khalid", stillManages: true },
    managers: [
        { id: "k", name: "Khalid", owner: true, you: true },
        { id: "s", name: "Sara", owner: false },
    ],
    bots: [{ botId: "g", botName: "Guide", serverId: "sg", enabled: true }],
    usesThisMonth: 212,
    youManage: true,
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

/** Types into Search Apps; the list asks Orbit once the person has stopped for a moment */
async function searchFor(term: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>('[data-testid="appsSearchInput"]');
    if (!input) throw new Error("no search field");
    input.value = term;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 300);
    });
    await settle();
}

const byId = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const allById = (id: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const words = (element: HTMLElement | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
async function click(id: string, index = 0): Promise<void> {
    allById(id)[index]?.click();
    await settle();
}

describe("the Apps pages (#2001)", () => {
    let target: HTMLElement;
    let page: { $destroy: () => void } | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        vi.clearAllMocks();
        forgetMyApps();
        target = document.createElement("div");
        document.body.appendChild(target);
        game.getMyApps.mockResolvedValue({ apps: [gmail, tavily()], bricks: [] });
        game.getMyAppUniverses.mockResolvedValue({ universes: [] });
        game.getAppCatalog.mockResolvedValue({ apps: [] });
        game.getReadyMadeApps.mockResolvedValue({ apps: [] });
        game.getInstantApps.mockResolvedValue({ apps: [] });
        game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
        game.getAppDirectoryGroups.mockResolvedValue({ total: 0, groups: [], popular: [] });
        game.getAppAsks.mockResolvedValue({ asks: [] });
        game.getMyApp.mockResolvedValue(appPage());
        game.lendApp.mockResolvedValue({});
        game.changeAppLend.mockResolvedValue({});
        game.takeAppBack.mockResolvedValue(undefined);
        game.letBrickUseApp.mockResolvedValue({});
        game.removeBrickFromApp.mockResolvedValue(undefined);
        game.disconnectMyApp.mockResolvedValue(undefined);
        game.getTeamApp.mockResolvedValue({
            app: teamApp(),
            canAddAsManager: [
                { id: "n", name: "Noura" },
                { id: "f", name: "Fahad" },
            ],
        });
        game.addTeamAppManager.mockResolvedValue({});
        game.removeTeamAppManager.mockResolvedValue(undefined);
        game.disconnectTeamApp.mockResolvedValue(undefined);
        game.getAppsABotCouldUse.mockResolvedValue({ apps: [] });
        game.letBotUseApp.mockResolvedValue({});
        game.getBotMcpServers.mockResolvedValue([]);
        game.getMcpServerTools.mockReturnValue(new Promise(() => {}));
        game.getAppShare.mockResolvedValue(shareView());
        game.startAppShare.mockResolvedValue(sharedView());
        game.changeAppShare.mockResolvedValue(sharedView());
        game.stopAppShare.mockResolvedValue(undefined);
        game.getAppPages.mockResolvedValue({ pages: [] });
        game.stopAppPage.mockResolvedValue({ stopped: true });
    });

    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
        document.body.innerHTML = "";
    });

    describe("the Apps page", () => {
        it("draws a connected App's own logo when no row of the list carries it, and a letter only for one that has none", async () => {
            game.appLogoUrl.mockImplementation((path) => `https://orbit.example.com${path}`);
            const github = tavily({ id: "gh", name: "GitHub", source: "github", logo: "/api/me/apps/logo/github" });
            game.getMyApps.mockResolvedValue({ apps: [github, tavily()], bricks: [] });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const rows = allById("appsRow");
            expect(rows[0].querySelector("img")?.getAttribute("src")).toBe(
                "https://orbit.example.com/api/me/apps/logo/github"
            );
            expect(rows[1].querySelector("img")).toBeNull();
            expect(words(rows[1])).toMatch(/^T Tavily/);
        });

        it("lists the connected apps with the Bricks that use them, and marks one added by the person", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const rows = allById("appsRow").map(words);
            expect(rows[0]).toBe("G Gmail Used by Brick Connected");
            expect(rows[1]).toBe("T Tavily Added by you · Used by Brick Connected");
            expect(byId("appsUniverses")).toBeNull();
        });

        it("lists the Instant Apps as Ready to use, with no Connect button, and no section when there are none", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsInstant")).toBeNull();
            expect(allById("appsInstantRow")).toHaveLength(0);
            page.$destroy();
            game.getInstantApps.mockResolvedValue({
                apps: [
                    { key: "instant-video", name: "Instant video", blurb: "Make short videos" },
                    { key: "instant-flights", name: "Instant flights", blurb: "" },
                ],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(words(byId("appsInstant"))).toBe("Ready to use");
            const rows = allById("appsInstantRow");
            expect(rows.map(words)).toEqual(["Instant video Make short videos", "Instant flights"]);
            expect(rows[0].querySelector('[data-testid="appsConnect"]')).toBeNull();
            expect(rows[0].tagName).toBe("DIV");
        });

        it("searches the Instant Apps by name and line, and shows no price or provider", async () => {
            game.getInstantApps.mockResolvedValue({
                apps: [
                    { key: "instant-video", name: "Instant video", blurb: "Make short videos" },
                    { key: "instant-flights", name: "Instant flights", blurb: "Find flights" },
                ],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            await searchFor("flights");
            expect(allById("appsInstantRow").map(words)).toEqual(["Instant flights Find flights"]);
            expect(words(byId("appsFound"))).toBe("1 App");
            expect(document.body.textContent).not.toMatch(/\$|composio|per use|credit/i);
        });

        it("shows the rest of the page when the Instant Apps could not be read", async () => {
            game.getInstantApps.mockRejectedValue(new Error("offline"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            warn.mockRestore();
            expect(allById("appsRow")).toHaveLength(2);
            expect(byId("appsInstant")).toBeNull();
            expect(byId("appsLoadFailed")).toBeNull();
        });

        it("treats an Instant Apps answer it cannot read as a failed read, with the message and Try again in a search", async () => {
            game.getInstantApps.mockResolvedValue({ apps: [{ name: "Instant video", blurb: "Make short videos" }] });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsInstant")).toBeNull();
            await searchFor("video");
            expect(byId("appsInstantFailed")).not.toBeNull();
            expect(byId("appsNoMatch")).toBeNull();
            game.getInstantApps.mockResolvedValue({
                apps: [{ key: "instant-video", name: "Instant video", blurb: "Make short videos" }],
            });
            await click("appsInstantTryAgain");
            warn.mockRestore();
            expect(byId("appsInstantFailed")).toBeNull();
            expect(allById("appsInstantRow").map(words)).toEqual(["Instant video Make short videos"]);
        });

        it("says the ready-to-use apps could not be read when a search needs them, and reads them again", async () => {
            game.getInstantApps.mockReset();
            game.getInstantApps.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
                apps: [{ key: "instant-flights", name: "Instant flights", blurb: "Find flights" }],
            });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsInstantFailed")).toBeNull();
            await searchFor("flights");
            // No claim of "no match" and no count that leaves them out
            expect(byId("appsNoMatch")).toBeNull();
            expect(byId("appsFound")).toBeNull();
            expect(words(byId("appsInstantFailed"))).toBe(
                "Couldn't load the ready-to-use apps, so they are not in these results."
            );
            await click("appsInstantTryAgain");
            warn.mockRestore();
            expect(byId("appsInstantFailed")).toBeNull();
            expect(allById("appsInstantRow").map(words)).toEqual(["Instant flights Find flights"]);
            expect(words(byId("appsFound"))).toBe("1 App");
        });

        it("has Don't see your App? as its last row, which leads to the custom App sheet, and Done opens the new app's page to choose Bricks", async () => {
            game.discoverMcpOAuthEndpoints.mockResolvedValue({
                discovered: true,
                name: "Zapier",
                signsInWith: "Zapier",
                authorizeUrl: "https://zapier.com/authorize",
                tokenUrl: "https://zapier.com/token",
                clientId: "c1",
                registrationStatus: "auto",
            });
            game.addMyApp.mockResolvedValue({ id: "zapier", name: "Zapier" });
            game.getMyAppThings.mockResolvedValue({ things: ["Find Events"] });
            game.getMyApp.mockResolvedValue(appPage({ app: tavily({ id: "zapier", name: "Zapier" }) }));
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(words(byId("appsDontSee"))).toBe("Don't see your App? Ask for it, or add a custom App");
            expect(byId("addAppSheet")).toBeNull();
            await click("appsDontSee");
            expect(byId("missingAppPage")).not.toBeNull();
            await click("missingAddCustom");
            expect(byId("addAppSheet")).not.toBeNull();
            const link = byId("addAppLink") as HTMLInputElement;
            link.value = "https://mcp.zapier.com/api/mcp/mcp";
            link.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));
            await settle();
            await click("addAppSignIn");
            expect(byId("addAppConnected")).not.toBeNull();
            await click("addAppDone");
            expect(byId("addAppSheet")).toBeNull();
            expect(game.getMyApp).toHaveBeenCalledWith("zapier");
            expect(byId("appPage")).not.toBeNull();
        });

        it("says so when no Brick uses an app yet, and when its sign-in ended", async () => {
            game.getMyApps.mockResolvedValue({
                apps: [tavily({ bricks: [] }), gmail && { ...gmail, reconnectRequired: true }],
                bricks: [],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const rows = allById("appsRow").map(words);
            expect(rows[0]).toBe("T Tavily Added by you · Not used by any Brick yet Connected");
            expect(rows[1]).toBe("G Gmail Sign-in ended. Brick can't use it until you sign in again. Reconnect");
        });

        it("shows Your universes only for someone who manages bots somewhere, and opens a universe's apps", async () => {
            game.getMyAppUniverses.mockResolvedValue({
                universes: [
                    { id: "u1", name: "BAWES Universe", apps: 2 },
                    { id: "u2", name: "Kuwait Makers", apps: 0 },
                ],
            });
            game.getUniverseApps.mockResolvedValue({ apps: [teamApp()] });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(allById("appsUniverseRow").map(words)).toEqual([
                "BAWES Universe 2 apps · they belong to the universe",
                "Kuwait Makers No apps yet",
            ]);
            await click("appsUniverseRow");
            expect(byId("teamAppsPage")).not.toBeNull();
            expect(game.getUniverseApps).toHaveBeenCalledWith("u1");
            expect(words(byId("teamAppRow"))).toBe("Notion Used by Guide");
        });

        it("says it could not read the apps, and tries again", async () => {
            game.getMyApps.mockRejectedValueOnce(new Error("down"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsLoadFailed")).not.toBeNull();
            await click("appsTryAgain");
            warn.mockRestore();
            expect(allById("appsRow")).toHaveLength(2);
        });

        it("opens an app's page from its row", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            await click("appsRow", 1);
            expect(byId("appPage")).not.toBeNull();
            expect(game.getMyApp).toHaveBeenCalledWith("tavily");
        });
    });

    describe("Other people: letting others use an app through a Brick (#2006)", () => {
        const open = async (id = "tavily") => {
            page = new AppPage({ target, props: { appId: id, onBack: () => {} } });
            await settle();
        };
        const sheetButton = (label: string): HTMLElement | undefined =>
            [...document.querySelectorAll<HTMLElement>('[data-testid="appShareSheet"] button')].find(
                (one) => words(one) === label
            );
        const tapSheet = async (label: string) => {
            sheetButton(label)?.click();
            await settle();
        };
        const twoJobs = () =>
            shareView({
                jobs: [
                    shareJob(),
                    shareJob({
                        tool: "extract",
                        title: "Read a page",
                        description: null,
                        inputs: [],
                        returns: { names: null, picked: null },
                    }),
                ],
            });

        it("says Only you with one button for a Brick that uses the app, reading what is shared for that Brick", async () => {
            await open();
            expect(game.getAppShare).toHaveBeenCalledWith("tavily", "b1");
            expect(words(byId("appShareOff"))).toBe(
                "Only you People who chat with Brick can't use it Let others use it"
            );
            expect(allById("appShareStart")).toHaveLength(1);
            expect(byId("appOnlyYou")).toBeNull();
        });

        it("starts at once when the app has one thing to ask for, then shows what people can ask for and the two limits", async () => {
            await open();
            await click("appShareStart");
            expect(game.startAppShare).toHaveBeenCalledWith("tavily", "b1", {});
            expect(byId("appShareSheet")).toBeNull();
            expect(words(byId("appShareOn"))).toContain("People who chat with Brick Can ask for: Search the web");
            expect(words(byId("appShareLimits"))).toBe("50 uses a day for everyone · 5 for each person");
            expect(words(byId("appShareToday"))).toBe("Today: 12 of 50 used. Your own chats never count.");
        });

        it("opens a sheet to pick jobs when there are several, and starts only the ones picked, with what they fill in and get back", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            await open();
            await click("appShareStart");
            expect(game.startAppShare).not.toHaveBeenCalled();
            expect(byId("appShareSheet")).not.toBeNull();
            // Nothing picked yet: nothing can be sent
            expect(byId("appSharePickOne")).not.toBeNull();
            expect(byId("appShareConfirm")?.hasAttribute("disabled")).toBe(true);
            await click("appShareJobPick", 0);
            expect(byId("appSharePickOne")).toBeNull();
            expect(byId("appShareConfirm")?.hasAttribute("disabled")).toBe(false);
            // What it cannot work without is offered and cannot be taken out; the optional one is the owner's to add
            const inputs = allById("appShareInput");
            expect(inputs.map((one) => one.getAttribute("aria-checked"))).toEqual(["true", "false"]);
            expect(inputs[0]?.hasAttribute("disabled")).toBe(true);
            await click("appShareInput", 1);
            // One field of its answer taken out
            await click("appShareReturn", 2);
            await tapSheet("Let others use it");
            expect(game.startAppShare).toHaveBeenCalledWith("tavily", "b1", {
                jobs: [{ tool: "search", inputs: ["query", "max_results"], returns: ["title", "url"] }],
                usesPerDayEveryone: 50,
                usesPerDayPerson: 5,
            });
            expect(byId("appShareSheet")).toBeNull();
            expect(byId("appShareOn")).not.toBeNull();
        });

        it("says a job that gives back no named fields gives its whole answer, nothing more", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 1);
            expect(words(byId("appShareGetBackAll"))).toBe("Its whole answer, nothing else of Tavily");
            await tapSheet("Let others use it");
            expect(game.startAppShare).toHaveBeenCalledWith("tavily", "b1", {
                jobs: [{ tool: "extract", inputs: [], returns: null }],
                usesPerDayEveryone: 50,
                usesPerDayPerson: 5,
            });
        });

        it("brings back what was set for a job when it is unticked and ticked again", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 0);
            // Only title and url come back, and the optional input is added
            await click("appShareReturn", 2);
            await click("appShareInput", 1);
            await click("appShareJobPick", 0);
            await click("appShareJobPick", 0);
            expect(allById("appShareReturn").map((one) => one.getAttribute("aria-checked"))).toEqual([
                "true",
                "true",
                "false",
            ]);
            expect(allById("appShareInput").map((one) => one.getAttribute("aria-checked"))).toEqual(["true", "true"]);
            await tapSheet("Let others use it");
            expect(game.startAppShare).toHaveBeenCalledWith("tavily", "b1", {
                jobs: [{ tool: "search", inputs: ["query", "max_results"], returns: ["title", "url"] }],
                usesPerDayEveryone: 50,
                usesPerDayPerson: 5,
            });
        });

        it("cannot send a job with nothing coming back", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 0);
            await click("appShareReturn", 0);
            await click("appShareReturn", 1);
            await click("appShareReturn", 2);
            expect(byId("appShareGetBackOne")).not.toBeNull();
            expect(byId("appShareConfirm")?.hasAttribute("disabled")).toBe(true);
        });

        it("changes what is shared and the limits in one go, with the jobs already shared picked as they are", async () => {
            game.getAppShare.mockResolvedValue(sharedView());
            await open();
            await click("appShareChange");
            const picks = allById("appShareJobPick").map((one) => one.getAttribute("aria-checked"));
            expect(picks).toEqual(["true", "false"]);
            // The returns the owner left are kept: title and url, not content
            expect(allById("appShareReturn").map((one) => one.getAttribute("aria-checked"))).toEqual([
                "true",
                "true",
                "false",
            ]);
            const chip = [
                ...document.querySelectorAll<HTMLElement>('[data-testid="appShareSheet"] [role="radio"]'),
            ].find((one) => words(one) === "100");
            chip?.click();
            await settle();
            await tapSheet("Save");
            expect(game.changeAppShare).toHaveBeenCalledWith("tavily", "b1", {
                jobs: [{ tool: "search", inputs: ["query"], returns: ["title", "url"] }],
                usesPerDayEveryone: 100,
                usesPerDayPerson: 5,
            });
            expect(byId("appShareSheet")).toBeNull();
        });

        it("shows a restricted choice for a job whose app no longer names its fields, never as the whole answer", async () => {
            game.getAppShare.mockResolvedValue(
                sharedView({
                    jobs: [
                        shareJob({
                            picked: true,
                            inputs: [{ name: "query", required: true, picked: true }],
                            returns: { names: null, picked: ["title", "url"] },
                        }),
                    ],
                })
            );
            await open();
            await click("appShareChange");
            expect(byId("appShareGetBackAll")).toBeNull();
            expect(allById("appShareGetBackKept").map((one) => words(one))).toEqual(["title", "url"]);
        });

        it("reads what is shared again when a change got no answer (a timeout), and keeps the old state as it was only for a definite refusal", async () => {
            game.getAppShare.mockResolvedValue(sharedView());
            game.changeAppShare.mockRejectedValue(new Error("offline"));
            await open();
            await click("appShareChange");
            await tapSheet("Save");
            expect(game.getAppShare).toHaveBeenCalledTimes(2);
            game.getAppShare.mockClear();
            // A definite refusal: nothing changed, nothing is read again
            game.changeAppShare.mockRejectedValue(Object.assign(new Error("No."), { status: 409 }));
            await click("appShareChange");
            await tapSheet("Save");
            expect(game.getAppShare).not.toHaveBeenCalled();
        });

        it("keeps the sheet, its picks and its failure line open when a save got no answer and what is shared is read again", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            game.startAppShare.mockRejectedValue(new Error("offline"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 1);
            await tapSheet("Let others use it");
            warn.mockRestore();
            // It was read again (the answer may have gone through), and the sheet is still there with what was picked and a failure shown
            expect(game.getAppShare).toHaveBeenCalledTimes(2);
            expect(byId("appShareSheet")).not.toBeNull();
            expect(byId("appShareFailed")).not.toBeNull();
            expect(allById("appShareJobPick").map((one) => one.getAttribute("aria-checked"))).toEqual([
                "false",
                "true",
            ]);
        });

        it("stops at once with one tap and nothing to confirm, and then says Only you again", async () => {
            game.getAppShare.mockResolvedValueOnce(sharedView());
            await open();
            expect(words(byId("appShareStopLine"))).toBe(
                "Anyone asking after this gets nothing from Tavily, also in a chat that is already open."
            );
            game.getAppShare.mockResolvedValue(shareView());
            await click("appShareStop");
            expect(game.stopAppShare).toHaveBeenCalledWith("tavily", "b1");
            expect(byId("appShareSheet")).toBeNull();
            expect(byId("appShareOff")).not.toBeNull();
            expect(byId("appShareOn")).toBeNull();
        });

        it("keeps sharing shown and says nothing changed when Orbit refused to stop it", async () => {
            game.getAppShare.mockResolvedValue(sharedView());
            game.stopAppShare.mockRejectedValue(Object.assign(new Error("refused"), { status: 409 }));
            await open();
            await click("appShareStop");
            expect(game.warn).toHaveBeenCalledWith("That didn't go through. Nothing changed.");
            expect(byId("appShareOn")).not.toBeNull();
            // Only the first read: a refusal leaves sharing as it was
            expect(game.getAppShare).toHaveBeenCalledTimes(1);
        });

        it("does not say nothing changed when the answer to stopping never came: it reads what is shared again", async () => {
            game.getAppShare.mockResolvedValueOnce(sharedView());
            game.stopAppShare.mockRejectedValue(new Error("Orbit did not answer in time"));
            await open();
            // Orbit did stop it, only the answer was lost
            game.getAppShare.mockResolvedValue(shareView());
            await click("appShareStop");
            expect(game.warn).toHaveBeenCalledWith("We couldn't tell if sharing stopped. Checking now.");
            expect(game.warn).not.toHaveBeenCalledWith("That didn't go through. Nothing changed.");
            expect(game.getAppShare).toHaveBeenCalledTimes(2);
            expect(byId("appShareOff")).not.toBeNull();
            expect(byId("appShareOn")).toBeNull();
        });

        it("does not show sharing as on when it stopped but reading what is shared again failed, and offers to try again", async () => {
            game.getAppShare.mockResolvedValueOnce(sharedView());
            await open();
            game.getAppShare.mockRejectedValueOnce(new Error("down"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await click("appShareStop");
            expect(game.stopAppShare).toHaveBeenCalledWith("tavily", "b1");
            expect(byId("appShareOn")).toBeNull();
            expect(byId("appShareLoadFailed")).not.toBeNull();
            game.getAppShare.mockResolvedValue(shareView());
            await click("appShareTryAgain");
            warn.mockRestore();
            expect(byId("appShareOff")).not.toBeNull();
        });

        it("keeps the row locked until what is shared has been read again after stopping", async () => {
            game.getAppShare.mockResolvedValueOnce(sharedView());
            await open();
            let finishRead: (value: unknown) => void = () => undefined;
            game.getAppShare.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finishRead = resolve;
                    })
            );
            await click("appShareStop");
            // Reading again has not finished: the old row is gone, so Change cannot open an editor for sharing that has stopped
            expect(byId("appShareChange")).toBeNull();
            expect(byId("appShareSheet")).toBeNull();
            finishRead(shareView());
            await settle();
            expect(byId("appShareOff")).not.toBeNull();
        });

        it("says so, and offers no way to change what is shared, when sharing is on but the app cannot be read", async () => {
            game.getAppShare.mockResolvedValue(sharedView({ reachable: false }));
            await open();
            expect(byId("appShareUnreachable")).not.toBeNull();
            expect(byId("appShareChange")).toBeNull();
            // Stopping is always possible
            expect(byId("appShareStop")).not.toBeNull();
        });

        it("keeps the sheet's choices from changing while it is saving, and lets them change again when saving failed", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 0);
            let answer: (value: unknown) => void = () => undefined;
            let failSave: (error: unknown) => void = () => undefined;
            game.startAppShare.mockImplementation(
                () =>
                    new Promise((resolve, reject) => {
                        answer = resolve;
                        failSave = reject;
                    })
            );
            await tapSheet("Let others use it");
            const locked = [
                ...allById("appShareJobPick"),
                ...allById("appShareReturn"),
                ...document.querySelectorAll<HTMLElement>('[data-testid="appShareSheet"] [role="radio"]'),
            ];
            expect(locked.length).toBeGreaterThan(4);
            expect(locked.every((one) => one.hasAttribute("disabled"))).toBe(true);
            expect(allById("appShareInput").every((one) => one.hasAttribute("disabled"))).toBe(true);
            expect(answer).toBeDefined();
            // Nor does the sheet close under a save that is on its way: not by Cancel, Escape or a tap beside it
            expect(byId("appShareCancel")?.hasAttribute("disabled")).toBe(true);
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            document.querySelector<HTMLElement>(".sh-scrim")?.click();
            await settle();
            expect(byId("appShareSheet")).not.toBeNull();
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            failSave(new Error("offline"));
            await settle();
            expect(byId("appShareCancel")?.hasAttribute("disabled")).toBe(false);
            expect(allById("appShareJobPick").every((one) => !one.hasAttribute("disabled"))).toBe(true);
            expect(allById("appShareReturn").every((one) => !one.hasAttribute("disabled"))).toBe(true);
        });

        it("shows Orbit's own words in the sheet when it would not take a pick, and keeps the sheet open", async () => {
            game.getAppShare.mockResolvedValue(twoJobs());
            const refused = Object.assign(
                new Error("The job needs an input that is not offered, so nobody could ask for it"),
                { status: 400 }
            );
            game.startAppShare.mockRejectedValue(refused);
            await open();
            await click("appShareStart");
            await click("appShareJobPick", 0);
            await tapSheet("Let others use it");
            expect(words(byId("appShareFailed"))).toBe(
                "The job needs an input that is not offered, so nobody could ask for it"
            );
            expect(byId("appShareSheet")).not.toBeNull();
        });

        it("offers no button when the app did not answer, and says to try again soon", async () => {
            game.getAppShare.mockResolvedValue(shareView({ reachable: false }));
            await open();
            expect(byId("appShareStart")).toBeNull();
            expect(words(byId("appShareUnreachable"))).toBe(
                "Tavily didn't answer just now, so what people can ask for can't be picked. Try again soon."
            );
        });

        it("says there is nothing to ask for, with no button, when the app has no job that can be shared", async () => {
            game.getAppShare.mockResolvedValue(shareView({ jobs: [] }));
            await open();
            expect(byId("appShareStart")).toBeNull();
            expect(byId("appShareNothing")).not.toBeNull();
        });

        it("marks a job that changed since it was shared as paused, and does not count it as shared", async () => {
            game.getAppShare.mockResolvedValue(
                sharedView({
                    jobs: [
                        shareJob({ picked: true }),
                        shareJob({
                            tool: "extract",
                            title: "Read a page",
                            needsPicking: true,
                            inputs: [],
                            returns: { names: null, picked: null },
                        }),
                    ],
                })
            );
            await open();
            expect(words(byId("appShareOn"))).toContain("Can ask for: Search the web");
            expect(words(byId("appShareOn"))).not.toContain("Read a page");
            await click("appShareChange");
            expect(words(byId("appSharePaused"))).toBe(
                "It changed since you shared it, so it is paused. Pick it again to share it."
            );
        });

        it("has a block for each Brick that uses the app", async () => {
            game.getMyApp.mockResolvedValue(
                appPage({
                    app: tavily({
                        bricks: [
                            { botId: "b1", botName: "Brick", serverId: "s1", enabled: true, headings: HEADINGS },
                            { botId: "b2", botName: "Studio Brick", serverId: "s2", enabled: true, headings: HEADINGS },
                        ],
                    }),
                })
            );
            await open();
            expect(game.getAppShare).toHaveBeenCalledWith("tavily", "b1");
            expect(game.getAppShare).toHaveBeenCalledWith("tavily", "b2");
            expect(allById("appShareOff").map(words)).toEqual([
                "Only you People who chat with Brick can't use it Let others use it",
                "Only you People who chat with Studio Brick can't use it Let others use it",
            ]);
        });

        it("says Only for you, with no button and no reading of shares, for an app signed in as the person", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: gmail }));
            await open("gmail");
            expect(byId("appOnlyForYou")).not.toBeNull();
            expect(byId("appShare")).toBeNull();
            expect(game.getAppShare).not.toHaveBeenCalled();
        });

        it("says so, with Try again, when what is shared could not be read", async () => {
            game.getAppShare.mockRejectedValueOnce(new Error("offline"));
            await open();
            expect(words(byId("appShareLoadFailed"))).toBe("Couldn't read who can ask for this.");
            await click("appShareTryAgain");
            expect(byId("appShareOff")).not.toBeNull();
        });
    });

    describe("a ready-made App's actions on a Brick (Ask, Do, Ignore)", () => {
        const action = (id: string, name: string, title: string, heading: string, setting: string | null = null) => ({
            id,
            name,
            title,
            description: null,
            suggestedHeading: heading,
            suggestionSource: "builtIn",
            heading,
            state: "confirmed",
            confirmedBy: null,
            movedBy: null,
            setting,
        });
        beforeEach(() => {
            takeAppBrickStart();
            game.getMyApp.mockResolvedValue(appPage({ app: gmail, canLendTo: [], canLetUse: [] }));
            game.getBotMcpServers.mockResolvedValue([
                { id: "s1", name: "Gmail", serverUrl: "https://orbit.example/link", authType: "none", enabled: true },
            ]);
            game.getMcpServerTools.mockResolvedValue({
                serverId: "s1",
                kind: "appActions",
                state: "confirmed",
                policyRevision: 3,
                settings: {
                    looksUp: "rightAway",
                    makesNew: "rightAway",
                    changesThings: "asksFirst",
                    deletesOrSends: "asksFirst",
                },
                tools: [
                    action("a1", "GMAIL_FETCH_EMAILS", "Fetch emails", "looksUp"),
                    action("a2", "GMAIL_SEND_EMAIL", "Send email", "deletesOrSends"),
                ],
                truncated: false,
                totalSeen: null,
            });
        });

        it("titles the Brick's screen with the App and the Brick, and a heading's screen with the heading", async () => {
            page = new AppPage({ target, props: { appId: "gmail", onBack: () => {} } });
            await settle();
            await click("appBrickOneByOne");
            const screen = byId("appBrickScreen");
            expect(words(screen)).toContain("Gmail for Brick");
            expect(screen?.querySelector('[data-testid="edit-panel-back"]')?.getAttribute("aria-label")).toBe("Gmail");
            expect(byId("bot-tools-server-head")).toBeNull();
            await click("bot-tools-open-deletesOrSends");
            expect(words(byId("appBrickScreen"))).toContain("Deletes or sends out");
            // Back goes to "{app} for {brick}"
            const back = byId("appBrickScreen")?.querySelector('[data-testid="edit-panel-back"]');
            expect(back?.getAttribute("aria-label")).toBe("Gmail for Brick");
            expect(words(byId("appBrickScreen"))).toContain("Tap one to set it on its own.");
        });

        it("opens the Brick's screen of the App from a card's link", async () => {
            requestAppBrick({ botId: "b1", serverId: "s1" });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            await settle();
            expect(game.getMyApp).toHaveBeenCalledWith("gmail");
            expect(byId("appBrickScreen")).not.toBeNull();
            expect(words(byId("appBrickScreen"))).toContain("Gmail for Brick");
            expect(get(appBrickStart)).toBeUndefined();
        });

        it("looks for the card's Brick in a list read after the tap, not in one read before an App was connected elsewhere", async () => {
            game.getMyApps.mockResolvedValueOnce({ apps: [tavily({ bricks: [] })], bricks: [] });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsPage")).not.toBeNull();
            requestAppBrick({ botId: "b1", serverId: "s1" });
            await settle();
            await settle();
            expect(game.getMyApps).toHaveBeenCalledTimes(2);
            expect(game.getMyApp).toHaveBeenCalledWith("gmail");
            expect(byId("appBrickScreen")).not.toBeNull();
            expect(get(appBrickStart)).toBeUndefined();
        });

        it("keeps the card's request when the read after the tap failed and the list held lacks the App, and opens it on the next read", async () => {
            game.getMyApps.mockResolvedValueOnce({ apps: [tavily({ bricks: [] })], bricks: [] });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsPage")).not.toBeNull();
            game.getMyApps.mockRejectedValueOnce(new Error("down"));
            const tapped = { botId: "b1", serverId: "s1" };
            requestAppBrick(tapped);
            await settle();
            await settle();
            warn.mockRestore();
            expect(game.getMyApps).toHaveBeenCalledTimes(2);
            expect(byId("appBrickScreen")).toBeNull();
            expect(get(appBrickStart)).toBe(tapped);
            // The next tap on a card reads again: now the list has the App
            requestAppBrick({ botId: "b1", serverId: "s1" });
            await settle();
            await settle();
            expect(game.getMyApps).toHaveBeenCalledTimes(3);
            expect(game.getMyApp).toHaveBeenCalledWith("gmail");
            expect(byId("appBrickScreen")).not.toBeNull();
            expect(get(appBrickStart)).toBeUndefined();
        });

        it("still opens the card's App from the list held when the read after the tap failed", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getMyApps.mockRejectedValueOnce(new Error("down"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            requestAppBrick({ botId: "b1", serverId: "s1" });
            await settle();
            await settle();
            warn.mockRestore();
            expect(byId("appBrickScreen")).not.toBeNull();
            expect(get(appBrickStart)).toBeUndefined();
        });

        it("reads the card's App afresh when the page already shows another App", async () => {
            requestAppPage("tavily");
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(game.getMyApp).toHaveBeenLastCalledWith("tavily");
            requestAppBrick({ botId: "b1", serverId: "s1" });
            await settle();
            await settle();
            expect(game.getMyApp).toHaveBeenLastCalledWith("gmail");
            expect(byId("appBrickScreen")).not.toBeNull();
        });

        it("leaves the Apps page open when the card's Brick does not use one of the person's own Apps", async () => {
            requestAppBrick({ botId: "b9", serverId: "s9" });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsPage")).not.toBeNull();
            expect(byId("appBrickScreen")).toBeNull();
            expect(get(appBrickStart)).toBeUndefined();
        });
    });

    describe("pages that take payments through a key app (#2330)", () => {
        const tap = tavily({ id: "tap", name: "Tap", kind: "direct", keyLast4: "9f2c", keyMode: "live", pages: 2 });
        const pageUse = (over: Record<string, unknown> = {}) => ({
            id: "job-cookie",
            title: "Cookie box",
            amount: "4.500",
            currency: "KWD",
            status: "active",
            paidSince: 3,
            testPaidSince: 0,
            ...over,
        });
        const both = [
            pageUse(),
            pageUse({ id: "job-tea", title: "Tea shop", amount: "1.000", paidSince: 0, testPaidSince: 1 }),
        ];
        const open = async () => {
            page = new AppPage({ target, props: { appId: "tap", onBack: () => {} } });
            await settle();
        };
        beforeEach(() => {
            game.getMyApp.mockResolvedValue(appPage({ app: tap }));
            game.getAppPages.mockResolvedValue({ pages: both });
        });

        it("lists each page with its price and what it took today, and asks from the start of the person's day", async () => {
            await open();
            const [cookie, tea] = allById("appPageUse").map((row) => words(row));
            expect(cookie).toContain("Cookie box Opens Tap checkout for 4.500 KWD · 3 paid today");
            expect(tea).toContain("Tea shop Opens Tap checkout for 1.000 KWD · 1 test payment today");
            expect(words(byId("appPage"))).toContain("A page never holds your key.");
            const [appId, since] = game.getAppPages.mock.calls[0];
            expect(appId).toBe("tap");
            const asked = new Date(since ?? "");
            expect([asked.getHours(), asked.getMinutes(), asked.toDateString()]).toEqual([
                0,
                0,
                new Date().toDateString(),
            ]);
        });

        const sale = (over: Record<string, unknown> = {}) => ({
            id: "o1",
            state: "paid",
            amount: "4.500",
            currency: "KWD",
            at: new Date().toISOString(),
            note: "Please leave it at reception",
            contact: "dana@example.com",
            number: 1002,
            ref: "chg_1002",
            app: "Tap",
            buyer: { name: "Dana", chatId: null, woka: [] },
            ...over,
        });
        const stats = {
            today: { count: 2, totals: [{ currency: "KWD", amount: "9.000" }] },
            week: { count: 5, totals: [{ currency: "KWD", amount: "22.500" }] },
            toSend: { count: 1, oldest: new Date().toISOString() },
        };
        const salesView = (over: Record<string, unknown> = {}) => ({
            page: { title: "Cookie box", status: "active", takesPayments: true, app: "Tap", currency: "KWD" },
            live: {
                orders: [sale(), sale({ id: "o2", number: 1003, state: "checking", note: null, contact: null })],
                next: null,
            },
            test: { orders: [sale({ id: "t1", number: 1001, note: null, contact: null, buyer: null })], next: null },
            refundsReported: true,
            stats,
            ...over,
        });
        const openSales = async () => {
            await open();
            await click("appRowGo", 0);
            await settle();
        };
        /** The names are wrapped in direction marks, which nobody sees */
        const read = (id: string) => words(byId(id)).replace(/[\u2068\u2069]/g, "");
        const typeSearch = async (value: string) => {
            const input = byId("salesSearch") as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 350);
            });
            await settle();
        };
        const lastAsked = () => game.getPageSales.mock.calls[game.getPageSales.mock.calls.length - 1];

        it("checks all Apps after Stop from Sales when the page moved", async () => {
            game.getPageSales.mockResolvedValue(salesView({ refundsReported: false }));
            await openSales();
            game.getAppPages
                .mockResolvedValueOnce({ pages: [both[1]] })
                .mockResolvedValue({ pages: [pageUse({ connectionId: "another" }), both[1]] });
            await click("salesStop");
            expect(game.stopAppPage).toHaveBeenCalledWith("job-cookie");
            expect(game.getAppPages).toHaveBeenLastCalledWith();
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't confirm the page stopped. It may use another App now, so check your other Apps."
            );
        });

        it("checks the page again after a lost Stop reply from Sales", async () => {
            const stopped = { title: "Cookie box", status: "stopped", takesPayments: false, app: "Tap", currency: "KWD" };
            game.getPageSales
                .mockResolvedValueOnce(salesView({ refundsReported: false }))
                .mockResolvedValue(salesView({ page: stopped, refundsReported: false }));
            game.stopAppPage.mockRejectedValueOnce(new Error("lost"));
            await openSales();
            game.getAppPages.mockResolvedValue({ pages: [pageUse({ status: "stopped" }), both[1]] });
            await click("salesStop");
            expect(game.stopAppPage).toHaveBeenCalledTimes(1);
            expect(game.getAppPages).toHaveBeenCalledTimes(2);
            expect(byId("salesStop")).toBeNull();
            expect(game.warn).not.toHaveBeenCalled();
        });

        it("opens Sales from a page's row: the totals, each order, and the first one open beside them", async () => {
            game.getPageSales.mockResolvedValue(salesView());
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            await openSales();
            const [jobId, asked] = lastAsked() as [string, { today: string; week: string }];
            expect(jobId).toBe("job-cookie");
            expect(new Date(asked.today).getHours()).toBe(0);
            expect(new Date(asked.week).getTime()).toBeLessThanOrEqual(new Date(asked.today).getTime());
            expect(game.checkPageRefunds).toHaveBeenCalledWith("job-cookie");
            expect(words(byId("salesStats-today"))).toBe("Today 9.000 KWD 2 orders");
            expect(words(byId("salesStats-week"))).toBe("This week 22.500 KWD 5 orders");
            expect(read("salesStats-tosend")).toContain("To send 1 oldest from today");
            expect(words(byId("salesFilter-tosend"))).toBe("To send 1");
            expect(words(byId("salesPage"))).toBe("Cookie box Taking payments Stop");
            const [live, checking, test] = allById("sale");
            expect(words(live)).toContain("Dana Cookie box 4.500 KWD To send");
            expect(words(checking)).toContain("Being checked");
            expect(words(test)).toContain("Buyer");
            expect([live, checking, test].map((one) => one.dataset.kind)).toEqual(["live", "live", "test"]);
            expect(words(byId("salesGroup-test"))).toBe("Test payments No money moved.");
            expect(read("saleDetail")).toContain("Order 1002, today");
            expect(words(byId("saleNote"))).toContain("Please leave it at reception");
            expect(words(byId("saleContact"))).toContain("dana@example.com");
            expect(byId("saleMarkSent")).not.toBeNull();
            expect(words(byId("salesFoot"))).toBe(
                "Refunds are made in your payment service. Paid means the service itself confirmed it."
            );

            // An order being checked has no next step yet
            checking.click();
            await settle();
            expect(byId("saleMarkSent")).toBeNull();
            expect(byId("saleRefund")).toBeNull();
        });

        it("narrows the list by a filter and by what is typed", async () => {
            game.getPageSales.mockResolvedValue(salesView());
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            await openSales();
            await click("salesFilter-sent");
            await settle();
            expect(lastAsked()?.[1]).toMatchObject({ filter: "sent" });
            game.getPageSales.mockResolvedValue(
                salesView({ live: { orders: [], next: null }, test: { orders: [], next: null } })
            );
            await typeSearch("zzz");
            expect(lastAsked()?.[1]).toMatchObject({ filter: "sent", q: "zzz" });
            expect(words(byId("salesNone"))).toBe("Nothing matches.");
        });

        it("marks a sale as sent with an Undo, and reads again when a refund is found", async () => {
            game.getPageSales
                .mockResolvedValueOnce(salesView())
                .mockResolvedValue(salesView({ live: { orders: [sale({ state: "sent" })], next: null } }));
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            game.markSale.mockResolvedValue({});
            await openSales();
            await click("saleMarkSent", 0);
            await settle();
            expect(game.markSale).toHaveBeenCalledWith("o1", true);
            expect(words(allById("sale")[0])).toContain("Sent");
            await click("saleUndoSent", 0);
            expect(game.markSale).toHaveBeenLastCalledWith("o1", false);
        });

        it("says where to refund and which payment it is, and moves no money itself", async () => {
            game.getPageSales.mockResolvedValue(salesView());
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            await openSales();
            await click("saleRefund");
            await settle();
            expect(read("refundSheet")).toContain("The money went through Tap, so you refund it there.");
            expect(words(byId("refundRef"))).toBe("chg_1002");
            expect(game.markSale).not.toHaveBeenCalled();
        });

        it("names no App to refund in when the one the money went through is no longer connected", async () => {
            game.getPageSales.mockResolvedValue(salesView({ live: { orders: [sale({ app: null })], next: null } }));
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            await openSales();
            await click("saleRefund");
            await settle();
            expect(read("refundSheet")).toContain("The money went through an App that is no longer connected");
            expect(read("refundSheet")).not.toContain("Tap");
        });

        it("shows the way to reach a buyer who has no chat here, and offers no message when there is none", async () => {
            game.getPageSales.mockResolvedValue(
                salesView({
                    live: { orders: [sale(), sale({ id: "o2", note: null, contact: null })], next: null },
                })
            );
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            await openSales();
            await click("saleMessage");
            await settle();
            expect(words(byId("contactSheet"))).toContain("dana@example.com");
            await click("contactClose");
            allById("sale")[1].click();
            await settle();
            expect((byId("saleMessage") as HTMLButtonElement).disabled).toBe(true);
            expect(words(byId("saleNoWay"))).toBe("They didn’t leave a way to reach them.");
        });

        it("lists what was bought, and marks an item sold out", async () => {
            game.getPageSales.mockResolvedValue(
                salesView({
                    page: {
                        title: "Dana's candles",
                        status: "active",
                        takesPayments: true,
                        currency: "KWD",
                        items: [{ id: "i1", name: "Cedar", amount: "3.000", soldOut: false }],
                    },
                    live: {
                        orders: [
                            sale({
                                lines: [
                                    { name: "Cedar", qty: 1, amount: "3.000" },
                                    { name: "Sea salt", qty: 2, amount: "1.500" },
                                ],
                            }),
                        ],
                        next: null,
                    },
                    refundsReported: false,
                })
            );
            game.markItemSoldOut.mockResolvedValue({});
            await openSales();
            expect(read("saleLines")).toBe("Cedar, 2 Sea salt");
            expect(read("saleDetail")).toContain("2 Sea salt 1.500 KWD");
            expect(words(byId("salesItem"))).toBe("Cedar 3.000 KWD Mark sold out");
            await click("salesItemSoldOut", 0);
            expect(game.markItemSoldOut).toHaveBeenCalledWith("job-cookie", "i1", true);
        });

        it("says when only part of a sale was refunded, and it can still be marked as sent", async () => {
            game.getPageSales.mockResolvedValue(
                salesView({
                    live: {
                        orders: [
                            sale({ state: "partly_refunded", sent: false }),
                            sale({ id: "o2", state: "partly_refunded", sent: true }),
                            sale({ id: "o3", state: "refunded", sent: false }),
                        ],
                        next: null,
                    },
                    test: { orders: [], next: null },
                })
            );
            game.checkPageRefunds.mockResolvedValue({ refunded: [] });
            game.markSale.mockResolvedValue({});
            await openSales();
            const [unsent, sent, whole] = allById("sale");
            expect(words(unsent)).toContain("Partly refunded");
            for (const one of [sent, whole]) {
                one.click();
                // eslint-disable-next-line no-await-in-loop
                await settle();
                expect(byId("saleMarkSent")).toBeNull();
            }
            unsent.click();
            await settle();
            await click("saleMarkSent", 0);
            expect(game.markSale).toHaveBeenCalledWith("o1", true);
        });

        it("says to check the amount where money was given back and could not be read", async () => {
            const orders = (refundUnread: boolean) =>
                salesView({ live: { orders: [sale({ refundUnread })], next: null }, test: { orders: [], next: null } });
            game.getPageSales.mockResolvedValueOnce(orders(false)).mockResolvedValue(orders(true));
            game.checkPageRefunds.mockResolvedValue({ refunded: [], unread: ["o1"] });
            await openSales();
            expect(words(byId("saleRefundUnread"))).toContain("Check the amount in your payment App");
            expect(game.getPageSales).toHaveBeenCalledTimes(2);
        });

        it("says when the payment service tells nothing about refunds, and asks it nothing", async () => {
            game.getPageSales.mockResolvedValue(salesView({ refundsReported: false }));
            await openSales();
            expect(game.checkPageRefunds).not.toHaveBeenCalled();
            expect(byId("salesNoRefunds")).not.toBeNull();
        });

        it("says the sales could not be read, never that there are none", async () => {
            game.getPageSales.mockRejectedValue(new Error("no"));
            await openSales();
            expect(byId("salesFailed")).not.toBeNull();
            expect(byId("salesPage")).toBeNull();
            expect(byId("salesNone")).toBeNull();
        });

        it("keeps the amount and currency together in Arabic, apart from the paid count", async () => {
            loadLocale("ar-SA");
            try {
                setLocale("ar-SA");
                await open();
                const cookie = words(allById("appPageUse")[0]);
                expect(cookie).toContain("\u20664.500 KWD\u2069");
                expect(cookie).toContain("3 مدفوعة اليوم");
                expect(words(allById("appPageStop")[0])).toBe("إيقاف");
                expect(game.stopAppPage).not.toHaveBeenCalled();
            } finally {
                setLocale("en-US");
            }
        });

        it.each([
            ["a duplicate row", pageUse()],
            ["a row from another App", pageUse({ id: "other", connectionId: "another" })],
            ["an unrecognized state", pageUse({ id: "other", status: "pending" })],
        ])("offers a retry instead of Stop on a list with %s", async (_, extra) => {
            game.getAppPages.mockResolvedValue({ pages: [both[0], extra] });
            await open();
            expect(byId("appPagesTryAgain")).not.toBeNull();
            expect(byId("appPageStop")).toBeNull();
            expect(game.stopAppPage).not.toHaveBeenCalled();
        });

        it("stops one page and leaves the other taking payments", async () => {
            await open();
            game.getAppPages.mockResolvedValue({ pages: [pageUse({ status: "stopped" }), both[1]] });
            await click("appPageStop", 0);
            expect(game.stopAppPage).toHaveBeenCalledWith("job-cookie");
            expect(game.disconnectMyApp).not.toHaveBeenCalled();
            expect(words(allById("appPageUse")[0])).toBe(
                "Cookie box Stopped. Tapping Pay there says “Payments unavailable” · 4.500 KWD · 3 paid today"
            );
            expect(allById("appPageStop")).toHaveLength(1);
        });

        it("keeps the page as it was and says so when Stop does not go through", async () => {
            game.stopAppPage.mockRejectedValue(new Error("no"));
            await open();
            await click("appPageStop", 0);
            expect(game.warn).toHaveBeenCalled();
            expect(allById("appPageStop")).toHaveLength(2);
        });

        it("shows a Stop that went through but whose answer was lost as stopped, with no warning", async () => {
            game.stopAppPage.mockRejectedValue(new Error("lost"));
            await open();
            game.getAppPages.mockResolvedValue({ pages: [pageUse({ status: "stopped" }), both[1]] });
            await click("appPageStop", 0);
            expect(game.warn).not.toHaveBeenCalled();
            expect(allById("appPageStop")).toHaveLength(1);
        });

        it("does not say nothing changed when it cannot tell whether the page stopped", async () => {
            game.stopAppPage.mockRejectedValue(new Error("lost"));
            await open();
            game.getAppPages.mockRejectedValue(new Error("down"));
            await click("appPageStop", 0);
            expect(game.warn).toHaveBeenCalledWith("Couldn't confirm the page stopped. Tap Try again to check.");
            // Nor is the list from before shown again, with its Stop buttons
            expect(byId("appPageUse")).toBeNull();
            expect(byId("appPagesFailed")).not.toBeNull();
            // The old titles are not repeated: only Orbit's own count is said
            await click("appDisconnect");
            expect(words(byId("appDisconnectSheet"))).toContain("Your Bricks and your 2 pages stop using it at once.");
        });

        it("never takes a page that left this app's list for a stopped one", async () => {
            game.stopAppPage.mockRejectedValue(new Error("lost"));
            await open();
            game.getAppPages.mockResolvedValue({ pages: [both[1]] });
            await click("appPageStop", 0);
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't confirm the page stopped. It may use another App now, so check your other Apps."
            );
        });

        it("does not count a page just stopped when the next reading fails", async () => {
            await open();
            game.getMyApp.mockRejectedValue(new Error("down"));
            await click("appPageStop", 0);
            await click("appDisconnect");
            expect(words(byId("appDisconnectSheet"))).toContain("Your Bricks and your page stop using it at once.");
        });

        it("never says a page opens checkout when it would refuse, or before its visitors can pay", async () => {
            game.getAppPages.mockResolvedValue({
                pages: [
                    pageUse({ takesPayments: false, paidSince: 0 }),
                    pageUse({ id: "job-tea", title: "Tea shop", waitsForPublish: true, testPaidSince: 1 }),
                ],
            });
            await open();
            const [cookie, tea] = allById("appPageUse").map((row) => words(row));
            expect(cookie).toContain(
                "Cookie box Not taking payments. Replace the key, or ask your Brick to set it up again"
            );
            expect(cookie).not.toContain("checkout");
            // It opens no checkout, and its price is still shown
            expect(cookie).toContain("4.500 KWD");
            expect(tea).toContain("Visitors can pay after you publish it · 3 paid today · 1 test payment today");
        });

        it("still says what happens to the pages when their list could not be read", async () => {
            game.getAppPages.mockRejectedValue(new Error("down"));
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your Bricks and your 2 pages stop using it at once.");
            expect(sheet).toContain("2 pages stay up, and tapping Pay there says “Payments unavailable”.");
            expect(sheet).toContain("Universe can't confirm it once you disconnect");
        });

        it("says the pages could not be loaded, which is not the same as having none", async () => {
            game.getAppPages.mockRejectedValue(new Error("down"));
            await open();
            expect(words(byId("appPagesFailed"))).toContain("Couldn't load the pages that use it.");
            expect(byId("appPageUse")).toBeNull();
        });

        it("says what disconnecting does to the pages that are still taking payments", async () => {
            game.getAppPages.mockResolvedValue({ pages: [pageUse(), pageUse({ id: "old", status: "stopped" })] });
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your Bricks and the Cookie box page stop using it at once.");
            expect(sheet).toContain("Cookie box stays up, and tapping Pay there says “Payments unavailable”.");
            expect(sheet).toContain("A checkout someone already opened at Tap may still go through.");
            expect(sheet).toContain("Your key still works at Tap.");
            expect(sheet).toContain(
                "Your past sales are kept. You'll see a page's sales again once it takes payments."
            );
        });

        it("does not bring the old list back while a retry is still reading it", async () => {
            await open();
            game.getMyApp.mockRejectedValueOnce(new Error("down"));
            keySaves.update((count) => count + 1);
            await settle();
            expect(byId("appPageUse")).toBeNull();
            game.getAppPages.mockImplementation(() => new Promise(() => {}));
            await click("appTryAgain");
            expect(byId("appLoadFailed")).toBeNull();
            expect(byId("appPageUse")).toBeNull();
        });

        it("does not show what the old key's pages did while a replaced key is being read", async () => {
            await open();
            expect(byId("appPageUse")).not.toBeNull();
            game.getAppPages.mockImplementation(() => new Promise(() => {}));
            keySaves.update((count) => count + 1);
            await settle();
            expect(byId("appPageUse")).toBeNull();
            expect(byId("appPageStop")).toBeNull();
        });

        it("names no old page on the Disconnect sheet while a replaced key is being read", async () => {
            await open();
            game.getAppPages.mockImplementation(() => new Promise(() => {}));
            keySaves.update((count) => count + 1);
            await settle();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your Bricks and your 2 pages stop using it at once.");
            expect(sheet).not.toContain("Cookie box");
        });

        it("sends the person to their other Apps when the page is gone and they have left", async () => {
            let fail: (error: Error) => void = () => {};
            game.stopAppPage.mockImplementation(
                () =>
                    new Promise((_resolve, reject) => {
                        fail = reject;
                    })
            );
            await open();
            await click("appPageStop", 0);
            page?.$destroy();
            page = undefined;
            game.getAppPages.mockResolvedValue({ pages: [] });
            fail(new Error("lost"));
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't confirm the page “Cookie box” stopped. It may use another App now, so check your other Apps."
            );
        });

        it("names the page when a Stop fails after the person left the screen", async () => {
            let fail: (error: Error) => void = () => {};
            game.stopAppPage.mockImplementation(
                () =>
                    new Promise((_resolve, reject) => {
                        fail = reject;
                    })
            );
            await open();
            await click("appPageStop", 0);
            page?.$destroy();
            page = undefined;
            fail(new Error("lost"));
            await settle();
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't confirm the page “Cookie box” stopped. Open Tap to check."
            );
        });

        it("does not say a refused key still works", async () => {
            game.getMyApp.mockResolvedValue(
                appPage({ app: { ...tap, reconnectRequired: true, signInLostAt: new Date().toISOString() } })
            );
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Disconnect doesn't switch your key off at Tap.");
            expect(sheet).not.toContain("Your key still works");
        });

        it("says the key outlasts Disconnect also when no page ever used it", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: { ...tap, pages: 0 } }));
            game.getAppPages.mockResolvedValue({ pages: [] });
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your key still works at Tap.");
            expect(sheet).not.toContain("checkout");
        });

        it("neither claims nor rules out an open checkout when the pages of a key could not be read", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: { ...tap, pages: 0 } }));
            game.getAppPages.mockRejectedValue(new Error("down"));
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your key still works at Tap.");
            expect(sheet).toContain("If someone already has a checkout open at Tap, it may still go through.");
            expect(sheet).not.toContain("A checkout someone already opened");
        });

        it("waits for the newest reading before it says whether a Stop went through", async () => {
            game.stopAppPage.mockRejectedValue(new Error("lost"));
            await open();
            const answers: Array<(value: unknown) => void> = [];
            game.getAppPages.mockImplementation(
                () =>
                    new Promise((resolve) => {
                        answers.push(resolve);
                    })
            );
            await click("appPageStop", 0);
            // A key saved meanwhile starts a newer reading, which replaces the one the Stop asked for
            keySaves.update((count) => count + 1);
            await settle();
            answers[0]({ pages: both });
            await settle();
            expect(game.warn).not.toHaveBeenCalled();
            answers[1]({ pages: [pageUse({ status: "stopped" }), both[1]] });
            await settle();
            expect(game.warn).not.toHaveBeenCalled();
            expect(allById("appPageStop")).toHaveLength(1);
        });

        it("says so when the page it stopped had moved to another app", async () => {
            await open();
            // This app's list no longer has it; the list of every app has it, stopped
            game.getAppPages.mockImplementation((id) =>
                Promise.resolve({ pages: id ? [both[1]] : [pageUse({ status: "stopped" }), both[1]] })
            );
            await click("appPageStop", 0);
            expect(game.warn).toHaveBeenCalledWith("“Cookie box” is stopped. It had moved to another App.");
        });

        it.each([
            ["is on again on another app", () => Promise.resolve({ pages: both })],
            ["is on no list", () => Promise.resolve({ pages: [both[1]] })],
            ["cannot be looked up", () => Promise.reject(new Error("down"))],
        ])("never calls a page that moved stopped when it %s", async (_case, everyApp) => {
            await open();
            game.getAppPages.mockImplementation((id) => (id ? Promise.resolve({ pages: [both[1]] }) : everyApp()));
            await click("appPageStop", 0);
            expect(game.warn).toHaveBeenCalledTimes(1);
            expect(game.warn).toHaveBeenCalledWith(
                "Couldn't confirm the page stopped. It may use another App now, so check your other Apps."
            );
        });

        it("names who loses the app as well as the pages that stop", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: tap, lentTo: [lentRow()] }));
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("Your Bricks and your 2 pages stop using it at once.");
            expect(sheet).toMatch(/Guide will stop using Tap\./);
        });

        it("still warns of an open checkout and of the key once every page is stopped", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: { ...tap, pages: 0 } }));
            game.getAppPages.mockResolvedValue({ pages: [pageUse({ status: "stopped" })] });
            await open();
            await click("appDisconnect");
            const sheet = words(byId("appDisconnectSheet"));
            expect(sheet).toContain("A checkout someone already opened at Tap may still go through.");
            expect(sheet).toContain("Your key still works at Tap.");
            expect(sheet).not.toContain("stay up");
        });

        it("keeps the page count on a row whose key stopped working", async () => {
            game.getMyApps.mockResolvedValue({ apps: [{ ...tap, reconnectRequired: true }], bricks: [] });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(words(byId("appsRow"))).toContain("Key stopped working. Paste a new one. · 2 pages");
        });

        it("says when the service stopped accepting the key", async () => {
            game.getMyApp.mockResolvedValue(
                appPage({ app: { ...tap, reconnectRequired: true, signInLostAt: new Date().toISOString() } })
            );
            await open();
            expect(words(byId("appKeyStopped"))).toContain("Key stopped working Tap refused it at");
        });

        it("asks for no pages for an app that is not a key app", async () => {
            game.getMyApp.mockResolvedValue(appPage());
            page = new AppPage({ target, props: { appId: "tavily", onBack: () => {} } });
            await settle();
            expect(game.getAppPages).not.toHaveBeenCalled();
        });

        it("counts the pages on the app's row in the list", async () => {
            game.getMyApps.mockResolvedValue({ apps: [tap], bricks: [] });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(words(byId("appsRow"))).toContain("Used by Brick · 2 pages");
        });
    });

    describe("an app of the person's own", () => {
        const open = async (id = "tavily") => {
            page = new AppPage({ target, props: { appId: id, onBack: () => {} } });
            await settle();
        };

        it("shows Lent to, with nowhere yet, for an app added with a link and a key", async () => {
            await open();
            expect(byId("appLentTo")).not.toBeNull();
            expect(words(byId("appPage"))).toContain(
                "No universe yet. Bricks in a universe can't use Tavily until you lend it there."
            );
            expect(byId("appLendGo")).not.toBeNull();
            expect(byId("appOnlyForYou")).toBeNull();
        });

        it("says Only you under Other people, with no button, for an app that can be lent and no Brick uses yet", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: tavily({ bricks: [] }) }));
            await open();
            expect(words(byId("appOnlyYou"))).toBe("Only you People who chat with your Bricks can't use it");
            expect(byId("appOnlyYou")?.querySelector("button")).toBeNull();
            expect(words(byId("appPage"))).toContain("Other people");
            expect(game.getAppShare).not.toHaveBeenCalled();
        });

        it("shows each Brick's picture, and opens what that Brick may do from its row and its arrow", async () => {
            await open();
            const row = byId("appBrickRow");
            expect(row?.querySelector("img.bk-look")).not.toBeNull();
            expect(words(byId("appPage"))).toContain("Your Bricks using it");
            // The first Brick's Ask, Do or Ignore shows under the list; tapping a Brick shows its own
            expect(words(byId("appBrickCard"))).toContain("Brick with Tavily");
            expect(byId("appBrickScreen")).toBeNull();
            await click("appRowOpen");
            expect(words(byId("appBrickCard"))).toContain("Brick with Tavily");
            expect(byId("appBrickScreen")).toBeNull();
        });

        it("says Only for you, and has no Lent to at all, for an app signed in as the person", async () => {
            game.getMyApp.mockResolvedValue(appPage({ app: gmail, canLendTo: [], canLetUse: [] }));
            await open("gmail");
            expect(words(byId("appOnlyForYou"))).toContain("Only for you");
            expect(byId("appLentTo")).toBeNull();
            expect(byId("appLendGo")).toBeNull();
            expect(byId("appLentTo")).toBeNull();
        });

        it("lends to the universe picked, for all four things and 200 a day, then reads the page again", async () => {
            await open();
            await click("appLendGo");
            expect(words(byId("appLendSheet"))).toContain("Lend Tavily");
            expect(allById("appLendUniverse").map(words)).toEqual([
                "BAWES Universe You own this universe",
                "Kuwait Makers You have Manage Bricks here",
            ]);
            await click("appLendUniverse", 1);
            game.getMyApp.mockResolvedValue(
                appPage({ lentTo: [lentRow({ universeId: "u2", universeName: "Kuwait Makers", bots: [] })] })
            );
            await click("appLendConfirm");
            expect(game.lendApp).toHaveBeenCalledWith("tavily", { universeId: "u2", things: null, usesPerDay: 200 });
            expect(byId("appLendSheet")).toBeNull();
            expect(words(byId("appLent"))).toContain("Kuwait Makers");
            expect(words(byId("appLent"))).toContain("Do all 4 things · 200 uses a day");
            expect(words(byId("appLent"))).toContain(
                "No Brick uses it yet. In a Brick you manage there, let it use Tavily under Apps."
            );
        });

        it("lends only the things ticked, and the limit picked, and cannot lend with none ticked", async () => {
            await open();
            await click("appLendGo");
            await click("appLendOnly");
            // All four start ticked: untick every one
            // eslint-disable-next-line no-await-in-loop
            for (let i = 0; i < 4; i++) await click("appLendThing", i);
            expect(byId("appLendPickOne")).not.toBeNull();
            expect((byId("appLendConfirm") as HTMLButtonElement).disabled).toBe(true);
            await click("appLendThing", 0);
            await click("appLendThing", 1);
            const chips = [...document.querySelectorAll<HTMLElement>('[role="radiogroup"] .bp-chip')];
            chips.find((chip) => chip.textContent?.trim() === "No limit")?.click();
            await settle();
            await click("appLendConfirm");
            expect(game.lendApp).toHaveBeenCalledWith("tavily", {
                universeId: "u1",
                things: ["lookUp", "make"],
                usesPerDay: null,
            });
        });

        it("says it did not go through, and keeps the sheet, when Orbit refuses", async () => {
            game.lendApp.mockRejectedValue(new Error("403"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await open();
            await click("appLendGo");
            await click("appLendConfirm");
            warn.mockRestore();
            expect(byId("appLendSheet")).not.toBeNull();
            expect(game.warn).toHaveBeenCalledWith("That didn't go through. Nothing changed.");
        });

        it("shows a lend with what bots may do, each bot's uses, and today's count, and changes it", async () => {
            game.getMyApp.mockResolvedValue(
                appPage({ lentTo: [lentRow({ things: ["lookUp", "make"] })], canLendTo: [] })
            );
            await open();
            const lent = words(byId("appLent"));
            expect(lent).toContain("Only: looks things up, makes new things · 200 uses a day");
            expect(lent).toContain("Guide · 34 uses this month");
            expect(lent).toContain("Today 12 of 200 used. Every use is counted on your Usage page.");
            await click("appLendChange");
            expect(words(byId("appLendSheet"))).toContain("Change Tavily for BAWES Universe");
            expect(allById("appLendUniverse")).toHaveLength(0);
            await click("appLendConfirm");
            expect(game.changeAppLend).toHaveBeenCalledWith("tavily", "u1", {
                things: ["lookUp", "make"],
                usesPerDay: 200,
            });
        });

        it("says no limit on a lend with none, and does not say '0 of' anything", async () => {
            game.getMyApp.mockResolvedValue(appPage({ lentTo: [lentRow({ usesPerDay: null })], canLendTo: [] }));
            await open();
            const lent = words(byId("appLent"));
            expect(lent).toContain("No limit on uses");
            expect(lent).toContain("Today 12 used. Every use is counted on your Usage page.");
        });

        it("takes an app back only after asking, and says what stops", async () => {
            game.getMyApp.mockResolvedValue(appPage({ lentTo: [lentRow()], canLendTo: [] }));
            await open();
            await click("appTakeBack");
            expect(game.takeAppBack).not.toHaveBeenCalled();
            expect(words(byId("appTakeBackSheet"))).toContain("Take Tavily back from BAWES Universe?");
            expect(words(byId("appTakeBackSheet"))).toContain(
                "Guide stops using Tavily at once, also in a chat that is already open."
            );
            expect(words(byId("appTakeBackSheet"))).toContain("Lending it again later does not give it back to them.");
            await click("appTakeBackSheet-confirm");
            expect(game.takeAppBack).toHaveBeenCalledWith("tavily", "u1");
        });

        it("names the bots that stop when two or more use the lend, and says 'Bots there' only when none does", async () => {
            const bot = (botId: string, botName: string) => ({
                botId,
                botName,
                serverId: `s${botId}`,
                enabled: true,
                usesThisMonth: 1,
            });
            game.getMyApp.mockResolvedValue(
                appPage({ lentTo: [lentRow({ bots: [bot("g", "Guide"), bot("s", "Scout")] })], canLendTo: [] })
            );
            await open();
            await click("appTakeBack");
            expect(words(byId("appTakeBackSheet"))).toContain(
                "Guide and Scout stop using Tavily at once, also in a chat that is already open."
            );
            expect(words(byId("appTakeBackSheet"))).not.toContain("Bricks there");
            page?.$destroy();
            game.getMyApp.mockResolvedValue(
                appPage({
                    lentTo: [
                        lentRow({ bots: [bot("g", "Guide"), bot("s", "Scout"), bot("h", "Helper"), bot("k", "Kit")] }),
                    ],
                    canLendTo: [],
                })
            );
            await open();
            await click("appTakeBack");
            expect(words(byId("appTakeBackSheet"))).toContain(
                "Guide, Scout and 2 more stop using Tavily at once, also in a chat that is already open."
            );
            page?.$destroy();
            game.getMyApp.mockResolvedValue(appPage({ lentTo: [lentRow({ bots: [] })], canLendTo: [] }));
            await open();
            await click("appTakeBack");
            expect(words(byId("appTakeBackSheet"))).toContain(
                "Bricks there stop using Tavily at once, also in a chat that is already open."
            );
        });

        it("closes the lend sheet and says nothing is wrong when the lend went through but reading the page again failed", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await open();
            await click("appLendGo");
            game.getMyApp.mockRejectedValue(new Error("down"));
            await click("appLendConfirm");
            warn.mockRestore();
            expect(game.lendApp).toHaveBeenCalledTimes(1);
            expect(byId("appLendSheet")).toBeNull();
            expect(game.warn).not.toHaveBeenCalledWith("That didn't go through. Nothing changed.");
        });

        it("asks nothing of anyone when Cancel is chosen on Take back", async () => {
            game.getMyApp.mockResolvedValue(appPage({ lentTo: [lentRow()], canLendTo: [] }));
            await open();
            await click("appTakeBack");
            await click("appTakeBackSheet-cancel");
            expect(game.takeAppBack).not.toHaveBeenCalled();
            expect(byId("appTakeBackSheet")).toBeNull();
        });

        it("lets one of the person's Bricks use it, and takes it from one", async () => {
            await open();
            await click("appAddBrick");
            await click("appBrickLetUse");
            expect(game.letBrickUseApp).toHaveBeenCalledWith("tavily", "b2");
            await click("appBrickRemove");
            expect(game.removeBrickFromApp).toHaveBeenCalledWith("tavily", "b1");
        });

        it("closes only the Add a Brick sheet that picked, never a sheet opened while Orbit was answering", async () => {
            await open();
            let answer: (value: unknown) => void = () => {};
            game.letBrickUseApp.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await click("appAddBrick");
            await click("appBrickLetUse");
            await click("appAddBrickClose");
            await click("appLendGo");
            expect(byId("appLendSheet")).not.toBeNull();
            answer({});
            await settle();
            expect(byId("appLendSheet")).not.toBeNull();
        });

        it("does not let a Brick card that was dropped claim the tools for its Brick", async () => {
            let servers: (value: unknown) => void = () => {};
            game.getBotMcpServers.mockReturnValue(
                new Promise((resolve) => {
                    servers = resolve;
                })
            );
            await open();
            game.getMcpServerTools.mockClear();
            page?.$destroy();
            page = undefined;
            servers([]);
            await settle();
            expect(game.getMcpServerTools).not.toHaveBeenCalled();
        });

        it("does not leave the screen the person moved to when a Disconnect answers late", async () => {
            let done: () => void = () => {};
            game.disconnectMyApp.mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        done = resolve;
                    })
            );
            const onBack = vi.fn();
            page = new AppPage({ target, props: { appId: "tavily", onBack } });
            await settle();
            await click("appDisconnect");
            await click("appDisconnectSheet-confirm");
            page.$destroy();
            page = undefined;
            done();
            await settle();
            expect(onBack).not.toHaveBeenCalled();
        });

        it("asks before it disconnects", async () => {
            await open();
            await click("appDisconnect");
            expect(game.disconnectMyApp).not.toHaveBeenCalled();
            expect(words(byId("appDisconnectSheet"))).toContain("Disconnect Tavily?");
            expect(words(byId("appDisconnectSheet"))).toContain(
                "Brick will stop using Tavily. Your things in Tavily stay."
            );
            await click("appDisconnectSheet-confirm");
            expect(game.disconnectMyApp).toHaveBeenCalledWith("tavily");
        });

        it("offers Reconnect when the sign-in ended", async () => {
            game.getMyApp.mockResolvedValue(
                appPage({ app: { ...gmail, reconnectRequired: true }, canLendTo: [], canLetUse: [] })
            );
            await open("gmail");
            expect(words(byId("appSignInEnded"))).toContain("Your Bricks can't use Gmail until you reconnect it.");
            expect(words(byId("appReconnect"))).toBe("Reconnect Gmail");
        });
    });

    describe("GitHub (#2041)", () => {
        const github = (over: Record<string, unknown> = {}) =>
            appPage({
                app: tavily({ id: "gh", name: "GitHub", authType: "oauth", source: "github", lendable: false }),
                canLendTo: [],
                canLetUse: [],
                github: {
                    login: "BAWES",
                    ownKey: false,
                    places: [
                        {
                            account: "BAWES",
                            type: "User",
                            repos: "all",
                            manageUrl: "https://github.com/settings/installations/1",
                        },
                        {
                            account: "BAWES-Universe",
                            type: "Organization",
                            repos: "all",
                            manageUrl: "https://github.com/x/2",
                        },
                    ],
                    waiting: [{ account: "acme-corp", type: "Organization" }],
                    addPlaceUrl: "https://github.com/apps/bawes-universe/installations/select_target",
                    installUrl: "https://github.com/apps/bawes-universe/installations/new",
                    ownKeyPage: "https://github.com/settings/tokens/new",
                    known: true,
                    ...over,
                },
            });
        const open = async () => {
            page = new AppPage({ target, props: { appId: "gh", onBack: () => {} } });
            await settle();
        };
        const type = async (value: string) => {
            const input = byId("gitHubKeyInput") as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event("input"));
            await settle();
        };

        beforeEach(() => {
            game.getMyApp.mockResolvedValue(github());
            game.saveGitHubKey.mockResolvedValue({ id: "gh", login: "BAWES" });
            game.dropGitHubKey.mockResolvedValue({ id: "gh" });
        });

        it("says who it is signed in as, where it works, what waits for an owner, and that Bricks work as the person", async () => {
            await open();
            expect(words(byId("appPage"))).toContain("Signed in as @BAWES");
            expect(allById("gitHubPlace").map(words)).toEqual([
                "BAWES Your account · all repos",
                "BAWES-Universe All repos",
            ]);
            expect(words(byId("gitHubWaiting"))).toBe("acme-corp Waiting for an owner's OK");
            expect(words(byId("gitHubAddPlace"))).toBe("Add a place or change repos Opens GitHub");
            expect(words(byId("appPage"))).toContain(
                "Your Bricks work as you. What they push, open and merge shows as @BAWES on GitHub."
            );
            expect(words(byId("appOnlyForYou"))).toContain("GitHub is signed in as you");
            expect(words(byId("gitHubUseKey"))).toContain("Use my own GitHub key instead");
            expect(words(byId("appPage"))).toContain(
                "Every Brick stops using it at once. Nothing on GitHub is deleted."
            );
            expect(byId("gitHubKeyEverywhere")).toBeNull();
        });

        it("says it could not check with GitHub, and says when it is added nowhere yet", async () => {
            game.getMyApp.mockResolvedValue(github({ known: false, places: [], waiting: [] }));
            await open();
            expect(words(byId("appPage"))).toContain("Couldn't check with GitHub just now.");
            page?.$destroy();
            game.getMyApp.mockResolvedValue(github({ places: [], waiting: [] }));
            await open();
            expect(words(byId("appPage"))).toContain("Not added anywhere yet.");
        });

        it("opens GitHub to add a place, and reads the page again on coming back", async () => {
            const opened = vi.spyOn(window, "open").mockReturnValue(null);
            await open();
            await click("gitHubAddPlace");
            expect(opened).toHaveBeenCalledWith(
                "https://github.com/apps/bawes-universe/installations/select_target",
                "_blank",
                "noopener"
            );
            game.getMyApp.mockClear();
            window.dispatchEvent(new Event("focus"));
            await settle();
            expect(game.getMyApp).toHaveBeenCalledTimes(1);
            window.dispatchEvent(new Event("focus"));
            await settle();
            expect(game.getMyApp).toHaveBeenCalledTimes(1);
            opened.mockRestore();
        });

        it("never lets a slower reading from coming back to the page undo the key that was just saved", async () => {
            const opened = vi.spyOn(window, "open").mockReturnValue(null);
            await open();
            await click("gitHubAddPlace");
            let answerLate: (value: unknown) => void = () => undefined;
            game.getMyApp.mockReturnValueOnce(
                new Promise((resolve) => {
                    answerLate = resolve;
                })
            );
            window.dispatchEvent(new Event("focus"));
            await settle();
            game.getMyApp.mockResolvedValue(github({ ownKey: true }));
            await click("gitHubUseKey");
            await type("ghp_abcdefghij1234");
            await click("gitHubKeySave");
            expect(words(byId("appPage"))).toContain("Your own key · @BAWES");
            answerLate(github());
            await settle();
            expect(words(byId("appPage"))).toContain("Your own key · @BAWES");
            expect(byId("gitHubKeyEverywhere")).not.toBeNull();
            opened.mockRestore();
        });

        it("shows the waiting sheet with the link to send, and goes on to the key from there", async () => {
            await open();
            await click("gitHubWaiting");
            expect(words(byId("gitHubWaitingSheet"))).toContain("Waiting for acme-corp");
            expect(words(byId("gitHubInstallLink"))).toBe("github.com/apps/bawes-universe/installations/new");
            await click("gitHubCantWait");
            expect(byId("gitHubWaitingSheet")).toBeNull();
            expect(byId("gitHubKeySheet")).not.toBeNull();
        });

        it("saves a pasted key cleaned of spaces, says when GitHub refuses one, and closes when it is taken", async () => {
            await open();
            await click("gitHubUseKey");
            expect((byId("gitHubKeySave") as HTMLButtonElement).disabled).toBe(true);
            game.saveGitHubKey.mockRejectedValueOnce(
                Object.assign(new Error("GitHub did not take this key"), { code: "refused" })
            );
            await type(" ghp_abcdefghij\n1234 ");
            await click("gitHubKeySave");
            expect(game.saveGitHubKey).toHaveBeenCalledWith("ghp_abcdefghij1234");
            expect(words(byId("gitHubKeyProblem"))).toContain("GitHub didn't take this key");
            game.saveGitHubKey.mockRejectedValueOnce(new Error("Orbit did not answer in time"));
            await click("gitHubKeySave");
            expect(words(byId("gitHubKeyProblem"))).toContain("Couldn't reach GitHub just now");
            game.getMyApp.mockResolvedValue(github({ ownKey: true }));
            await click("gitHubKeySave");
            expect(byId("gitHubKeySheet")).toBeNull();
            expect(words(byId("appPage"))).toContain("Your own key · @BAWES");
        });

        it("does not let a key save that was started before a Cancel close the sheet that was opened after it", async () => {
            let finish: (value: unknown) => void = () => undefined;
            game.saveGitHubKey.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            await open();
            await click("gitHubUseKey");
            await type("ghp_abcdefghij1234");
            await click("gitHubKeySave");
            await click("gitHubKeyCancel");
            expect(byId("gitHubKeySheet")).toBeNull();
            await click("gitHubUseKey");
            await type("ghp_second1234567");
            finish({ id: "gh", login: "BAWES" });
            await settle();
            expect(byId("gitHubKeySheet")).not.toBeNull();
            expect((byId("gitHubKeyInput") as HTMLInputElement).value).toBe("ghp_second1234567");
        });

        it("with the person's own key: works everywhere it does, switches back through GitHub's sign-in, and offers no key", async () => {
            game.getMyApp.mockResolvedValue(github({ ownKey: true }));
            await open();
            expect(words(byId("gitHubKeyEverywhere"))).toBe(
                "Everywhere your key works Every repo you can reach on GitHub"
            );
            expect(byId("gitHubPlace")).toBeNull();
            expect(byId("gitHubAddPlace")).toBeNull();
            expect(byId("gitHubUseKey")).toBeNull();
            await click("gitHubSwitchBack");
            expect(reconnectApp).toHaveBeenCalledWith("gh");
            expect(game.dropGitHubKey).toHaveBeenCalledTimes(1);
        });

        it("keeps the key when the sign-in is stopped", async () => {
            vi.mocked(reconnectApp).mockResolvedValueOnce("stopped");
            game.getMyApp.mockResolvedValue(github({ ownKey: true }));
            await open();
            await click("gitHubSwitchBack");
            expect(game.dropGitHubKey).not.toHaveBeenCalled();
        });
    });

    describe("a universe's own app", () => {
        const open = async () => {
            page = new TeamAppPage({ target, props: { appId: "notion", onBack: () => {} } });
            await settle();
        };

        it("says whose it is, who connected it, its bots, its managers and this month's uses", async () => {
            await open();
            const text = words(byId("teamAppPage"));
            expect(text).toContain("Belongs to BAWES Universe");
            expect(text).toContain("Connected by Khalid");
            expect(text).toContain("Since 12 Nov");
            expect(words(byId("teamAppBot"))).toBe("Guide Uses it");
            expect(words(byId("teamAppPage"))).toContain("Tap one that uses it to change what it may do");
            expect(allById("teamAppManager").map(words)).toEqual(["Khalid (you) Owns BAWES Universe", "Sara Remove"]);
            expect(words(byId("teamAppUses"))).toBe("212 uses");
            expect(text).toContain("Counted for BAWES Universe, in Orbit's costs.");
            expect(byId("teamAppEnded")).toBeNull();
            expect(byId("teamAppLeft")).toBeNull();
        });

        it("opens what a bot may do with the app from its row", async () => {
            await open();
            await click("appRowGo");
            expect(byId("appBrickScreen")).not.toBeNull();
            expect(byId("teamAppPage")).toBeNull();
        });

        it("offers Let it use for the bots in the universe that cannot use it yet, and reads the page again", async () => {
            game.getTeamApp.mockResolvedValue({
                app: teamApp(),
                canAddAsManager: [],
                canLetUse: [{ id: "h", name: "Hala" }],
            });
            await open();
            expect(words(byId("teamAppBotOff"))).toBe("Hala Can't use Notion Let it use Notion");
            await click("teamAppLetUse");
            expect(game.letBotUseApp).toHaveBeenCalledWith("h", "notion");
            expect(game.getTeamApp).toHaveBeenCalledTimes(2);
        });

        it("says the page could not be read again, and offers Try again, when it did not come back after a change", async () => {
            game.getTeamApp.mockResolvedValueOnce({
                app: teamApp(),
                canAddAsManager: [],
                canLetUse: [{ id: "h", name: "Hala" }],
            });
            await open();
            game.getTeamApp.mockRejectedValueOnce(new Error("offline"));
            await click("teamAppLetUse");
            // What was read before is still shown, with a line that it may be out of date
            expect(byId("teamAppLoadFailed")).not.toBeNull();
            expect(byId("teamAppTryAgain")).not.toBeNull();
            expect(words(byId("teamAppPage"))).toContain("Belongs to BAWES Universe");
        });

        it("never lets a slow older read bring back a manager that a newer read no longer shows", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const withSara = { app: teamApp(), canAddAsManager: [], canLetUse: [{ id: "h", name: "Hala" }] };
            const withoutSara = {
                app: teamApp({ managers: [{ id: "k", name: "Khalid", owner: true, you: true }] }),
                canAddAsManager: [],
                canLetUse: [],
            };
            game.getTeamApp.mockResolvedValueOnce(withSara);
            await open();
            // The read after a change fails: Try again is offered, and is tapped twice
            game.getTeamApp.mockRejectedValueOnce(new Error("offline"));
            await click("teamAppLetUse");
            let older: (value: unknown) => void = () => undefined;
            game.getTeamApp.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        older = resolve;
                    })
            );
            await click("teamAppTryAgain");
            game.getTeamApp.mockResolvedValueOnce(withoutSara);
            await click("teamAppTryAgain");
            expect(allById("teamAppManager").map(words)).toEqual(["Khalid (you) Owns BAWES Universe"]);
            older(withSara);
            await settle();
            expect(allById("teamAppManager").map(words)).toEqual(["Khalid (you) Owns BAWES Universe"]);
            expect(byId("teamAppLoadFailed")).toBeNull();
            warn.mockRestore();
        });

        it("offers no Let it use when Orbit sends nobody, and says Orbit's line when it refuses", async () => {
            await open();
            expect(byId("teamAppBotOff")).toBeNull();
            page?.$destroy();
            page = undefined;
            game.getTeamApp.mockResolvedValue({
                app: teamApp(),
                canAddAsManager: [],
                canLetUse: [{ id: "h", name: "Hala" }],
            });
            game.letBotUseApp.mockRejectedValue(
                Object.assign(new Error("Maximum of 5 apps per Brick reached"), { status: 422 })
            );
            await open();
            await click("teamAppLetUse");
            expect(game.warn).toHaveBeenCalledWith("Maximum of 5 apps per Brick reached");
        });

        it("offers Remove only for someone Orbit says does not own the universe", async () => {
            game.getTeamApp.mockResolvedValue({
                app: teamApp({
                    managers: [
                        { id: "k", name: "Khalid" },
                        { id: "s", name: "Sara", owner: false },
                    ],
                }),
                canAddAsManager: [],
            });
            await open();
            expect(allById("teamAppRemoveManager")).toHaveLength(1);
            await click("teamAppRemoveManager");
            expect(game.removeTeamAppManager).toHaveBeenCalledWith("notion", "s");
        });

        it("says the sign-in ended, who can reconnect it, and offers one Reconnect", async () => {
            game.getTeamApp.mockResolvedValue({
                app: teamApp({ reconnectRequired: true, signInLostAt: "2026-11-11T09:00:00.000Z" }),
                canAddAsManager: [],
            });
            await open();
            const ended = words(byId("teamAppEnded"));
            expect(ended).toContain("Sign-in ended on 11 Nov");
            expect(ended).toContain(
                "Bricks can't use Notion until it is reconnected. Khalid and Sara can reconnect it."
            );
            expect(words(byId("teamAppReconnect"))).toBe("Reconnect Notion");
        });

        it("says so, and offers Reconnect, when the person who connected it no longer manages it", async () => {
            game.getTeamApp.mockResolvedValue({
                app: teamApp({ name: "GitHub", connectedBy: { id: "o", name: "Omar", stillManages: false } }),
                canAddAsManager: [],
            });
            await open();
            const left = words(byId("teamAppLeft"));
            expect(left).toContain("Omar no longer manages GitHub");
            expect(left).toContain("Bricks keep using it for now, on Omar's sign-in.");
            expect(left).toContain("so it no longer depends on Omar");
            expect(words(byId("teamAppReconnect"))).toBe("Reconnect GitHub");
        });

        it("says nothing of a connector who left when the app is a key and not a sign-in", async () => {
            game.getTeamApp.mockResolvedValue({
                app: teamApp({ authType: "api-key", connectedBy: { id: "o", name: "Omar", stillManages: false } }),
                canAddAsManager: [],
            });
            await open();
            expect(byId("teamAppLeft")).toBeNull();
            expect(byId("teamAppReconnect")).toBeNull();
        });

        it("adds a manager from the people Orbit offers, and reads the page again", async () => {
            await open();
            await click("teamAppAddManager");
            expect(words(byId("addManagerSheet"))).toContain("Add a manager to Notion");
            expect(allById("addManagerPerson").map((one) => words(one).split(" ")[0])).toEqual(["N", "F"]);
            await click("addManagerPerson", 1);
            expect(words(byId("addManagerGo"))).toBe("Add Fahad");
            await click("addManagerGo");
            expect(game.addTeamAppManager).toHaveBeenCalledWith("notion", "f");
            expect(byId("addManagerSheet")).toBeNull();
        });

        it("asks before it disconnects, and goes back when it did", async () => {
            const back = vi.fn();
            page = new TeamAppPage({ target, props: { appId: "notion", onBack: back } });
            await settle();
            await click("teamAppDisconnect");
            expect(game.disconnectTeamApp).not.toHaveBeenCalled();
            await click("teamAppDisconnectSheet-confirm");
            expect(game.disconnectTeamApp).toHaveBeenCalledWith("notion");
            expect(back).toHaveBeenCalled();
        });
    });

    describe("a universe's apps", () => {
        it("warns on an app whose sign-in ended and on one whose connector no longer manages it", async () => {
            game.getUniverseApps.mockResolvedValue({
                apps: [
                    teamApp({ id: "a", name: "Notion", reconnectRequired: true }),
                    teamApp({ id: "b", name: "GitHub", connectedBy: { id: "o", name: "Omar", stillManages: false } }),
                    teamApp({ id: "c", name: "Slack", bots: [] }),
                ],
            });
            page = new TeamAppsPage({
                target,
                props: { universe: { id: "u1", name: "BAWES Universe", apps: 3 }, onBack: () => {} },
            });
            await settle();
            expect(allById("teamAppRow").map(words)).toEqual([
                "Notion Sign-in ended · reconnect it",
                "GitHub Omar no longer manages it · reconnect it",
                "Slack No Brick uses it yet",
            ]);
        });

        it("never lets a slow older read bring back an app that a newer read no longer shows", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            game.getUniverseApps.mockRejectedValueOnce(new Error("offline"));
            page = new TeamAppsPage({
                target,
                props: { universe: { id: "u1", name: "BAWES Universe", apps: 2 }, onBack: () => {} },
            });
            await settle();
            let older: (value: unknown) => void = () => undefined;
            game.getUniverseApps.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        older = resolve;
                    })
            );
            await click("teamAppsTryAgain");
            game.getUniverseApps.mockResolvedValueOnce({ apps: [teamApp({ id: "a", name: "Notion" })] });
            await click("teamAppsTryAgain");
            expect(allById("teamAppRow")).toHaveLength(1);
            older({ apps: [teamApp({ id: "a", name: "Notion" }), teamApp({ id: "b", name: "GitHub" })] });
            await settle();
            expect(allById("teamAppRow").map((row) => words(row).split(" ")[0])).toEqual(["Notion"]);
            warn.mockRestore();
        });

        it("says nothing is connected yet", async () => {
            game.getUniverseApps.mockResolvedValue({ apps: [] });
            page = new TeamAppsPage({
                target,
                props: { universe: { id: "u1", name: "BAWES Universe", apps: 0 }, onBack: () => {} },
            });
            await settle();
            expect(words(byId("teamAppsPage"))).toContain("Nothing is connected here yet.");
        });
    });

    describe("a bot's page: more apps it can use here", () => {
        it("offers each app lent here or owned by the universe, and lets the bot use one", async () => {
            game.getAppsABotCouldUse.mockResolvedValue({
                apps: [
                    { connectionId: "c1", name: "Tavily", kind: "lent" },
                    { connectionId: "c2", name: "Notion", kind: "team" },
                ],
            });
            const onLet = vi.fn();
            page = new MoreApps({ target, props: { botId: "guide", botName: "Guide", onLet } });
            await settle();
            expect(allById("moreAppsRow").map(words)).toEqual([
                "Tavily Lent by you Let Guide use it",
                "Notion Belongs to the universe · you manage it Let Guide use it",
            ]);
            expect(words(byId("moreApps"))).toContain("More apps it can use here");
            await click("moreAppsLet", 1);
            expect(game.letBotUseApp).toHaveBeenCalledWith("guide", "c2");
            expect(onLet).toHaveBeenCalled();
        });

        it("shows nothing when there is nothing to offer, and nothing for a bot Orbit will not say anything about", async () => {
            page = new MoreApps({ target, props: { botId: "guide", botName: "Guide", onLet: () => {} } });
            await settle();
            expect(byId("moreApps")).toBeNull();
            page.$destroy();
            game.getAppsABotCouldUse.mockRejectedValue(new Error("404"));
            page = new MoreApps({ target, props: { botId: "brick", botName: "Brick", onLet: () => {} } });
            await settle();
            expect(byId("moreApps")).toBeNull();
        });

        it("says so when the bot could not be let use it", async () => {
            game.getAppsABotCouldUse.mockResolvedValue({
                apps: [{ connectionId: "c1", name: "Tavily", kind: "lent" }],
            });
            game.letBotUseApp.mockRejectedValue(new Error("404"));
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const onLet = vi.fn();
            page = new MoreApps({ target, props: { botId: "guide", botName: "Guide", onLet } });
            await settle();
            await click("moreAppsLet");
            warn.mockRestore();
            expect(game.warn).toHaveBeenCalledWith("That didn't go through. Nothing changed.");
            expect(onLet).not.toHaveBeenCalled();
        });

        it("shows Orbit's own words when the bot already has all the apps it may have", async () => {
            game.getAppsABotCouldUse.mockResolvedValue({
                apps: [{ connectionId: "c1", name: "Tavily", kind: "lent" }],
            });
            game.letBotUseApp.mockRejectedValue(
                Object.assign(new Error("Maximum of 5 apps per Brick reached"), { status: 422 })
            );
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const onLet = vi.fn();
            page = new MoreApps({ target, props: { botId: "guide", botName: "Guide", onLet } });
            await settle();
            await click("moreAppsLet");
            warn.mockRestore();
            expect(game.warn).toHaveBeenCalledWith("Maximum of 5 apps per Brick reached");
            expect(onLet).not.toHaveBeenCalled();
        });

        it("shows the line Orbit gives for a cap other than 5, and not a 500's words", async () => {
            game.getAppsABotCouldUse.mockResolvedValue({
                apps: [{ connectionId: "c1", name: "Tavily", kind: "lent" }],
            });
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            page = new MoreApps({ target, props: { botId: "guide", botName: "Guide", onLet: vi.fn() } });
            await settle();
            game.letBotUseApp.mockRejectedValueOnce(
                Object.assign(new Error("Maximum of 8 apps per Brick reached"), { status: 422 })
            );
            await click("moreAppsLet");
            expect(game.warn).toHaveBeenLastCalledWith("Maximum of 8 apps per Brick reached");
            game.letBotUseApp.mockRejectedValueOnce(Object.assign(new Error("prisma exploded"), { status: 500 }));
            await click("moreAppsLet");
            warn.mockRestore();
            expect(game.warn).toHaveBeenLastCalledWith("That didn't go through. Nothing changed.");
        });
    });

    describe("the sheets on their own", () => {
        it("does not stay shut for good when the lend is rejected: it says so and a tap tries again", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const onSubmit = vi
                .fn<() => Promise<boolean>>()
                .mockRejectedValueOnce(new Error("down"))
                .mockResolvedValue(true);
            page = new LendSheet({
                target,
                props: {
                    app: "Tavily",
                    universes: [{ id: "u2", name: "Kuwait Makers", access: "manage" }],
                    onSubmit,
                    onClose: () => {},
                },
            });
            await settle();
            await click("appLendConfirm");
            expect((byId("appLendConfirm") as HTMLButtonElement).disabled).toBe(false);
            expect(byId("appLendFailed")).not.toBeNull();
            await click("appLendConfirm");
            expect(onSubmit).toHaveBeenCalledTimes(2);
            warn.mockRestore();
        });

        it("shows the whole install link to copy by hand when the browser does not let it be copied", async () => {
            const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
            const writeText = vi.fn<(text: string) => Promise<void>>().mockRejectedValueOnce(new Error("denied"));
            Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
            page = new GitHubWaitingSheet({
                target,
                props: {
                    account: "acme-corp",
                    installUrl: "https://github.com/apps/bawes-universe/installations/new?target_id=42",
                    onUseKey: () => {},
                    onClose: () => {},
                },
            });
            await settle();
            expect(byId("gitHubCopyFailed")).toBeNull();
            await click("gitHubCopyLink");
            expect(words(byId("gitHubCopyFailed"))).toBe(
                "Couldn't copy it. Select the whole link below and copy it yourself."
            );
            expect(words(byId("gitHubInstallFull"))).toBe(
                "https://github.com/apps/bawes-universe/installations/new?target_id=42"
            );
            // a copy that works afterwards says so and drops the fallback
            writeText.mockResolvedValue(undefined);
            await click("gitHubCopyLink");
            expect(byId("gitHubCopyFailed")).toBeNull();
            expect(words(byId("gitHubCopyLink"))).toBe("Copied");
            warn.mockRestore();
        });

        it("shows 'You have Manage bots here' for a person who does not own the universe, and sends what was picked", async () => {
            const onSubmit = vi.fn(() => Promise.resolve(true));
            page = new LendSheet({
                target,
                props: {
                    app: "Tavily",
                    universes: [{ id: "u2", name: "Kuwait Makers", access: "manage" }],
                    onSubmit,
                    onClose: () => {},
                },
            });
            await settle();
            expect(words(byId("appLendUniverse"))).toBe("Kuwait Makers You have Manage Bricks here");
            await click("appLendConfirm");
            expect(onSubmit).toHaveBeenCalledWith({ universeId: "u2", things: null, usesPerDay: 200 });
        });

        it("closes on Escape and on Cancel", async () => {
            const onClose = vi.fn();
            page = new AddManagerSheet({
                target,
                props: {
                    app: "Notion",
                    universe: "BAWES Universe",
                    people: [],
                    onAdd: () => Promise.resolve(true),
                    onClose,
                },
            });
            await settle();
            expect(byId("addManagerNone")).not.toBeNull();
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            expect(onClose).toHaveBeenCalledTimes(1);
            await click("addManagerCancel");
            expect(onClose).toHaveBeenCalledTimes(2);
        });
    });
});
