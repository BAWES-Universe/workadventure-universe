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
    getAppDirectoryApp: vi.fn<(key: string, options?: { allActions?: boolean }) => Promise<unknown>>(),
    askForApp: vi.fn<(key: string) => Promise<unknown>>(),
    connectAppWithKey: vi.fn<(key: string, fields: unknown) => Promise<string>>(),
    connect: vi.fn<(app: unknown) => Promise<unknown>>(),
    warn: vi.fn<(message: string) => void>(),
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
        getAppDirectoryApp: game.getAppDirectoryApp,
        askForApp: game.askForApp,
        connectAppWithKey: game.connectAppWithKey,
        askForAppName: game.askForAppName,
        appLogoUrl: (path: string) => `https://orbit.test${path}`,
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
vi.mock("../ConnectApp", () => ({ connectApp: (app: unknown) => game.connect(app) }));
vi.mock("../Reconnect", () => ({
    reconnectApp: vi.fn(() => Promise.resolve("done")),
    signInInPopup: vi.fn(() => Promise.resolve("done")),
}));

import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import AppDirectoryPage from "../AppDirectoryPage.svelte";
import AppsPage from "../AppsPage.svelte";
import { requestAppKey } from "../AppLink";
import { forgetMyApps } from "../AppsStore";
import { appsForBrickStart } from "../AppsSearch";

const row = (over: Record<string, unknown> = {}) => ({
    key: "slack",
    name: "Slack",
    blurb: "Messages and channels",
    groups: ["chat"],
    connect: "signIn",
    logo: null,
    actions: 41,
    connectionId: null,
    asked: false,
    ...over,
});
const detail = (over: Record<string, unknown> = {}) => ({
    ...row(),
    description: "Send and read messages in your team's channels.",
    actionsByHeading: { looksUp: 20, makesNew: 10, changesThings: 6, deletesOrSends: 5 },
    sampleActions: [
        { name: "Find a message", heading: "looksUp" },
        { name: "Post a message", heading: "deletesOrSends" },
        { name: "Rename a channel", heading: "changesThings" },
        { name: "A fourth one", heading: "makesNew" },
    ],
    keyFields: null,
    guideUrl: null,
    ...over,
});
const groupsAnswer = (over: Record<string, unknown> = {}) => ({
    total: 2141,
    groups: [
        { key: "chat", name: "Chat", count: 120 },
        { key: "dev", name: "Developer tools", count: 300 },
    ],
    popular: [row(), row({ key: "notion", name: "Notion", connect: "signIn" })],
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
const wait = (ms: number) =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
    });
async function searchFor(term: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>('[data-testid="appsSearchInput"]');
    if (!input) throw new Error("no search field");
    input.value = term;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(300);
    await settle();
}
const byId = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const allById = (id: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const words = (element: HTMLElement | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
/** A group's chip as a person using a screen reader finds it: a radio in the chip group, named by the group's name (its count follows the name). */
const chipNamed = (name: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="appsChips"] [role="radio"]')].find((chip) =>
        words(chip).startsWith(name)
    );
async function click(id: string, index = 0): Promise<void> {
    allById(id)[index]?.click();
    await settle();
}

describe("the Apps home and the page of an App that is not connected", () => {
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
        game.getMyApps.mockResolvedValue({ apps: [], bricks: [] });
        game.getMyAppUniverses.mockResolvedValue({ universes: [] });
        game.getAppCatalog.mockResolvedValue({ apps: [] });
        game.getReadyMadeApps.mockResolvedValue({ apps: [] });
        game.getInstantApps.mockResolvedValue({ apps: [] });
        game.getAppDirectory.mockResolvedValue({
            total: 2141,
            apps: [
                row(),
                row({ key: "stripe", name: "Stripe", connect: "key" }),
                row({ key: "sap", name: "SAP", connect: "setup" }),
            ],
            nextCursor: null,
        });
        game.getAppDirectoryGroups.mockResolvedValue(groupsAnswer());
        game.getAppAsks.mockResolvedValue({ asks: [] });
        game.getAppDirectoryApp.mockResolvedValue(detail());
        game.askForApp.mockResolvedValue({ asked: true });
        game.askForAppName.mockResolvedValue({ asked: true });
        game.connect.mockResolvedValue({ status: "connected", appId: "c1" });
        game.connectAppWithKey.mockResolvedValue("c2");
    });

    afterEach(() => {
        page?.$destroy();
        page = undefined;
        target.remove();
        document.body.innerHTML = "";
    });

    describe("the home", () => {
        it("counts the Apps in Search, shows the chips with their counts, the Popular grid and the list with a badge by how each connects", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsSearchInput")?.getAttribute("placeholder")).toBe("Search 2,141 Apps");
            const chips = allById("appsChip").map(words);
            expect(chips[0]).toContain("All");
            expect(chips).toContain("Popular");
            expect(chips.some((chip) => chip.includes("Chat"))).toBe(true);
            expect(allById("appsPopularTile").map(words)).toEqual(["S Slack", "N Notion"]);
            expect(words(byId("appsListTitle"))).toBe("All Apps · 2,141");
            const rows = allById("appsListRow").map(words);
            expect(rows[0]).toContain("Slack");
            expect(rows[0]).toContain("Sign in");
            expect(rows[1]).toContain("Needs a key");
            expect(rows[2]).toContain("Needs setup");
            expect(words(byId("appsSetupNote"))).toContain("Needs setup means");
        });

        it("shows None as No sign-in, and Asked for a setup App the person asked for", async () => {
            game.getAppDirectory.mockResolvedValue({
                total: 2,
                apps: [
                    row({ key: "calc", name: "Calc", connect: "none" }),
                    row({ key: "sap", name: "SAP", connect: "setup", asked: true }),
                ],
                nextCursor: null,
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const rows = allById("appsListRow").map(words);
            expect(rows[0]).toContain("No sign-in");
            expect(rows[1]).toContain("Asked");
        });

        it("keeps Your Apps working and shows the failed-list card when the list cannot be read", async () => {
            game.getAppDirectory.mockRejectedValue(new Error("down"));
            game.getMyApps.mockResolvedValue({
                apps: [
                    {
                        id: "g",
                        name: "Gmail",
                        authType: "oauth",
                        source: "catalog",
                        connected: true,
                        reconnectRequired: false,
                        signInLostAt: null,
                        connectedAt: "2026-11-04T09:00:00.000Z",
                        lendable: false,
                        kind: "mcp",
                        keyLast4: null,
                        keyMode: null,
                        bricks: [],
                    },
                ],
                bricks: [],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(byId("appsListFailed")).not.toBeNull();
            expect(words(byId("appsListFailed"))).toContain("Can't load the full list of Apps right now");
            expect(words(allById("appsRow")[0])).toContain("Gmail");
            game.getAppDirectory.mockResolvedValue({ total: 1, apps: [row()], nextCursor: null });
            await click("appsListTryAgain");
            expect(byId("appsListFailed")).toBeNull();
            expect(allById("appsListRow")).toHaveLength(1);
        });

        it("marks the states of Your Apps: connected, sign-in ended, key stopped, and switched off", async () => {
            const mine = (id: string, name: string, over: Record<string, unknown>) => ({
                id,
                name,
                authType: "oauth",
                source: "catalog",
                connected: true,
                reconnectRequired: false,
                signInLostAt: null,
                connectedAt: "2026-11-04T09:00:00.000Z",
                lendable: false,
                kind: "mcp",
                keyLast4: null,
                keyMode: null,
                bricks: [],
                ...over,
            });
            game.getMyApps.mockResolvedValue({
                apps: [
                    mine("a", "Alpha", {}),
                    mine("b", "Beta", { reconnectRequired: true }),
                    mine("c", "Gamma", { reconnectRequired: true, kind: "direct" }),
                    mine("d", "Delta", { switchedOff: true }),
                ],
                bricks: [],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const rows = allById("appsRow").map(words);
            expect(rows.find((one) => one.includes("Alpha"))).toContain("Connected");
            expect(rows.find((one) => one.includes("Beta"))).toContain("Reconnect");
            expect(rows.find((one) => one.includes("Gamma"))).toContain("Fix");
            expect(rows.find((one) => one.includes("Delta"))).toContain("Off");
            expect(words(byId("appsSwitchedOff"))).toBe("Switched off");
        });

        it("searches on Orbit once the person stops typing, and sends the group, not the old word, with a chip", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockClear();
            game.getAppDirectory.mockResolvedValue({
                total: 1,
                apps: [row({ key: "stripe", name: "Stripe", connect: "key" })],
                nextCursor: null,
            });
            await searchFor("str");
            expect(game.getAppDirectory).toHaveBeenCalledTimes(1);
            expect(game.getAppDirectory.mock.calls[0][0]).toMatchObject({ q: "str" });
            expect(words(byId("appsFound"))).toBe("1 App");
            expect(allById("appsListRow").map(words)[0]).toContain("Stripe");
        });

        it("searches every App even when a group chip was picked before", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const chat = chipNamed("Chat");
            expect(chat).toBeDefined();
            chat!.click();
            await settle();
            expect(chipNamed("Chat")?.getAttribute("aria-checked")).toBe("true");
            game.getAppDirectory.mockClear();
            game.getAppDirectory.mockResolvedValue({
                total: 1,
                apps: [row({ key: "stripe", name: "Stripe", connect: "key" })],
                nextCursor: null,
            });
            await searchFor("str");
            const sent = game.getAppDirectory.mock.calls.at(-1)?.[0] as { q?: string; group?: string };
            expect(sent.q).toBe("str");
            expect(sent.group).toBeUndefined();
        });

        it("says no App is called that, and offers to ask for it by name and to add a custom App", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
            await searchFor("acme crm");
            expect(words(byId("appsNoMatch"))).toBe("No App called “acme crm” yet.");
            expect(words(byId("appsAskFor"))).toContain("Ask for “acme crm”");
            expect(words(byId("appsAddOwn"))).toContain("Add a custom App");
            await click("appsAskFor");
            expect(game.askForAppName).toHaveBeenCalledWith("acme crm");
            expect(words(byId("appsAsked"))).toContain("Asked. We'll tell you if “acme crm” is added.");
            expect(byId("appsAskFor")).toBeNull();
        });

        it("says the ask did not go through, and lets the person try again", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
            game.askForAppName.mockRejectedValueOnce(new Error("no"));
            await searchFor("zzz");
            await click("appsAskFor");
            expect(byId("appsAskFailed")).not.toBeNull();
            await click("appsAskFor");
            expect(byId("appsAsked")).not.toBeNull();
            expect(byId("appsAskFailed")).toBeNull();
        });

        it("opens that App's page when the name asked for is on the list already", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
            game.askForAppName.mockResolvedValue({ asked: false, key: "buffer" });
            await searchFor("buffer");
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "buffer", name: "Buffer" }));
            await click("appsAskFor");
            expect(game.getAppDirectoryApp).toHaveBeenCalledWith("buffer");
            expect(byId("appDirectoryPage")).not.toBeNull();
        });

        it("opens the page of the App named by the ready note's link in a chat", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "buffer", name: "Buffer" }));
            requestAppKey("buffer");
            await settle();
            expect(game.getAppDirectoryApp).toHaveBeenCalledWith("buffer");
            expect(words(byId("appDirectoryName"))).toBe("Buffer");
        });

        it("moves between the chips with the arrow keys, one of them in the tab order, and picks as it goes", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            const chips = () => allById("appsChip");
            expect(chips().map((one) => one.getAttribute("tabindex"))).toEqual(
                chips().map((_, at) => (at === 0 ? "0" : "-1"))
            );
            const press = async (key: string) => {
                byId("appsChips")?.dispatchEvent(
                    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
                );
                await settle();
            };
            await press("ArrowRight");
            expect(chips()[1].getAttribute("aria-checked")).toBe("true");
            expect(chips()[1].getAttribute("tabindex")).toBe("0");
            await press("End");
            expect(chips().at(-1)?.getAttribute("aria-checked")).toBe("true");
            await press("ArrowRight");
            expect(chips()[0].getAttribute("aria-checked")).toBe("true");
            await press("ArrowLeft");
            expect(chips().at(-1)?.getAttribute("aria-checked")).toBe("true");
            await press("Home");
            expect(chips()[0].getAttribute("aria-checked")).toBe("true");
        });

        it("does not open the App of an old name request once the person has typed another word", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
            let answer: (value: unknown) => void = () => {};
            game.askForAppName.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            await searchFor("buffer");
            await click("appsAskFor");
            await searchFor("something else");
            answer({ asked: false, key: "buffer" });
            await settle();
            expect(byId("appDirectoryPage")).toBeNull();
            expect(game.getAppDirectoryApp).not.toHaveBeenCalled();
        });

        it("searches the Instant Apps and the Apps of the list a super admin keeps even with a group picked", async () => {
            game.getInstantApps.mockResolvedValue({
                apps: [{ key: "instant-video", name: "Instant video", blurb: "Make short videos" }],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            await click("appsChip", 2);
            expect(allById("appsInstantRow")).toHaveLength(0);
            game.getAppDirectory.mockResolvedValue({ total: 0, apps: [], nextCursor: null });
            await searchFor("video");
            expect(allById("appsInstantRow").map(words)).toEqual(["Instant video Make short videos"]);
        });

        it("reads the list again once an App is connected, so its row knows its connection", async () => {
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            await click("appsPopularTile", 0);
            const before = game.getAppDirectory.mock.calls.length;
            const groupsBefore = game.getAppDirectoryGroups.mock.calls.length;
            await click("appDirectoryConnect");
            expect(game.getAppDirectory.mock.calls.length).toBeGreaterThan(before);
            expect(game.getAppDirectoryGroups.mock.calls.length).toBeGreaterThan(groupsBefore);
        });

        it("shows an App the person asked for as ready, with Connect that opens its page", async () => {
            game.getAppAsks.mockResolvedValue({
                asks: [
                    { key: "sap", name: "SAP", readyAt: "2026-12-01T10:00:00.000Z" },
                    { key: "x", name: "Later", readyAt: null },
                ],
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(allById("appsReady")).toHaveLength(1);
            expect(words(byId("appsReady"))).toContain("SAP is ready");
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "sap", name: "SAP", connect: "signIn" }));
            await click("appsReadyConnect");
            expect(game.getAppDirectoryApp).toHaveBeenCalledWith("sap");
            expect(byId("appDirectoryPage")).not.toBeNull();
        });

        it("reads the next page on Show more and puts it after the first, without a repeat", async () => {
            game.getAppDirectory.mockResolvedValueOnce({
                total: 3,
                apps: [row(), row({ key: "b", name: "Bee" })],
                nextCursor: "c2",
            });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            expect(allById("appsListRow")).toHaveLength(2);
            game.getAppDirectory.mockResolvedValueOnce({
                total: 3,
                apps: [row({ key: "b", name: "Bee" }), row({ key: "c", name: "Cee" })],
                nextCursor: null,
            });
            await click("appsShowMore");
            expect(game.getAppDirectory.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: "c2" });
            expect(
                allById("appsListRow")
                    .map(words)
                    .map((one) => one.split(" ")[1] ?? one)
            ).toHaveLength(3);
            expect(byId("appsShowMore")).toBeNull();
        });

        it("says more could not be read, and keeps what is shown", async () => {
            game.getAppDirectory.mockResolvedValueOnce({ total: 3, apps: [row()], nextCursor: "c2" });
            page = new AppsPage({ target, props: { onBack: () => {} } });
            await settle();
            game.getAppDirectory.mockRejectedValueOnce(new Error("slow"));
            await click("appsShowMore");
            expect(byId("appsMoreFailed")).not.toBeNull();
            expect(allById("appsListRow")).toHaveLength(1);
        });

        // The list reads its next page as its end comes into view, so anything under it could only be reached after every App
        describe("what used to sit under the list", () => {
            const before = (first: HTMLElement | null, second: HTMLElement | null) =>
                Boolean(first && second && first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
            const nothingAfter = (last: HTMLElement | undefined, ids: string[]) =>
                ids.every((id) => allById(id).every((one) => !before(last ?? null, one)));

            beforeEach(() => {
                game.getMyAppUniverses.mockResolvedValue({
                    universes: [{ id: "u1", name: "BAWES Universe", apps: 2 }],
                });
                game.getAppDirectory.mockResolvedValue({
                    total: 2141,
                    apps: [row(), row({ key: "sap", name: "SAP", connect: "setup" })],
                    nextCursor: "c2",
                });
            });

            it("puts Your universes, Don't see your App? and the setup note before the list, with nothing under it", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                const title = byId("appsListTitle");
                expect(words(title)).toBe("All Apps · 2,141");
                expect(before(byId("appsPopularGrid"), byId("appsUniverses"))).toBe(true);
                expect(before(byId("appsUniverseRow"), byId("appsDontSee"))).toBe(true);
                expect(before(byId("appsDontSee"), title)).toBe(true);
                expect(before(title, byId("appsSetupNote"))).toBe(true);
                expect(before(byId("appsSetupNote"), allById("appsListRow")[0])).toBe(true);
                expect(allById("appsDontSee")).toHaveLength(1);
                expect(
                    nothingAfter(allById("appsListRow").at(-1), ["appsDontSee", "appsUniverses", "appsSetupNote"])
                ).toBe(true);
                await click("appsDontSee");
                expect(byId("missingAppPage")).not.toBeNull();
            });

            it("keeps Don't see your App? before a group's list, without Your universes", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                chipNamed("Chat")?.click();
                await settle();
                expect(chipNamed("Chat")?.getAttribute("aria-checked")).toBe("true");
                expect(words(byId("appsListTitle"))).toBe("Chat · 120 Apps");
                expect(byId("appsUniverses")).toBeNull();
                expect(before(byId("appsDontSee"), byId("appsListTitle"))).toBe(true);
                expect(nothingAfter(allById("appsListRow").at(-1), ["appsDontSee", "appsSetupNote"])).toBe(true);
            });

            it("keeps Don't see your App? after what a search found, and the setup note under its count", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                game.getAppDirectory.mockResolvedValue({
                    total: 1,
                    apps: [row({ key: "sap", name: "SAP", connect: "setup" })],
                    nextCursor: null,
                });
                await searchFor("sap");
                expect(byId("appsUniverses")).toBeNull();
                expect(allById("appsDontSee")).toHaveLength(1);
                expect(before(allById("appsListRow").at(-1) ?? null, byId("appsDontSee"))).toBe(true);
                expect(before(byId("appsFound"), byId("appsSetupNote"))).toBe(true);
                expect(before(byId("appsSetupNote"), allById("appsListRow")[0])).toBe(true);
            });

            it("keeps the setup note over rows kept from before a read that failed", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                game.getAppDirectory.mockResolvedValue({
                    total: 1,
                    apps: [row({ key: "sap", name: "SAP", connect: "setup" })],
                    nextCursor: null,
                });
                await searchFor("sap");
                expect(allById("appsListRow")).toHaveLength(1);
                game.getAppDirectory.mockRejectedValue(new Error("down"));
                await searchFor("sa");
                expect(byId("appsListFailed")).not.toBeNull();
                expect(allById("appsListRow")).toHaveLength(1);
                expect(before(byId("appsListFailed"), byId("appsSetupNote"))).toBe(true);
                expect(before(byId("appsSetupNote"), allById("appsListRow")[0])).toBe(true);
            });
        });

        // "Connect an app" on a Brick's own Apps: what is connected there is for that Brick
        describe("opened for one Brick", () => {
            beforeEach(() => {
                game.letBrickUseApp.mockResolvedValue({});
                game.getMyApp.mockResolvedValue(undefined);
                appsForBrickStart.set({ botId: "b7", botName: "Linear Brick" });
            });

            it("says it is for that Brick, and adds that Brick to an App connected there before its page opens", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                expect(words(byId("appsForBrick"))).toBe(
                    "Connecting for Linear Brick. An App you connect here is added to Linear Brick."
                );
                await click("appsListRow");
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalled();
                expect(game.letBrickUseApp).toHaveBeenCalledWith("c1", "b7");
                expect(byId("appPage")).not.toBeNull();
            });

            it("adds no Brick once the person stops connecting for it", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsForBrickStop");
                expect(byId("appsForBrick")).toBeNull();
                await click("appsListRow");
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalled();
                expect(game.letBrickUseApp).not.toHaveBeenCalled();
            });

            it("still opens the App when the Brick could not be added, and says so", async () => {
                game.letBrickUseApp.mockRejectedValue(new Error("Maximum of 5 apps per bot reached"));
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow");
                await click("appDirectoryConnect");
                expect(game.letBrickUseApp).toHaveBeenCalledWith("c1", "b7");
                expect(byId("appPage")).not.toBeNull();
                // Back on the list, which says the Brick was not added
                byId("appPage")?.querySelector("button")?.click();
                await settle();
                expect(words(byId("appsForBrickFailed"))).toBe(
                    "Connected, but Linear Brick couldn't be added. Open the App to add it."
                );
            });

            it("stops being for the Brick when the open page is asked to open again for no Brick", async () => {
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                expect(byId("appsForBrick")).not.toBeNull();
                appsForBrickStart.set(null);
                await settle();
                expect(byId("appsForBrick")).toBeNull();
                await click("appsListRow");
                await click("appDirectoryConnect");
                expect(game.letBrickUseApp).not.toHaveBeenCalled();
            });

            it("clears the could-not-add note once a later add goes through", async () => {
                game.letBrickUseApp.mockRejectedValueOnce(new Error("Maximum of 5 apps per bot reached"));
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow");
                await click("appDirectoryConnect");
                byId("appPage")?.querySelector("button")?.click();
                await settle();
                expect(byId("appsForBrickFailed")).not.toBeNull();
                await click("appsListRow");
                await click("appDirectoryConnect");
                expect(game.letBrickUseApp).toHaveBeenCalledTimes(2);
                byId("appPage")?.querySelector("button")?.click();
                await settle();
                expect(byId("appsForBrickFailed")).toBeNull();
            });

            it("is not kept for a later opening that names no Brick", async () => {
                appsForBrickStart.set(null);
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                expect(byId("appsForBrick")).toBeNull();
            });
        });

        describe("GitHub, once Orbit has Universe's own GitHub App", () => {
            const githubRow = (over: Record<string, unknown> = {}) =>
                row({ key: "github", name: "GitHub", blurb: "Code and issues", groups: ["dev"], ...over });
            const ownGitHub = (connectionId: string | null = null) => ({
                apps: [{ key: "github", name: "GitHub", blurb: "Your repositories", connectionId }],
            });
            const openGitHubPage = async () => {
                game.getAppDirectory.mockResolvedValue({ total: 2, apps: [githubRow(), row()], nextCursor: null });
                game.getAppDirectoryApp.mockResolvedValue(detail({ key: "github", name: "GitHub" }));
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow", 0);
                expect(byId("appDirectoryPage")).not.toBeNull();
            };

            it("connects a person who has no GitHub yet through Universe's own GitHub sign-in, not a new ready-made one", async () => {
                game.getAppCatalog.mockResolvedValue(ownGitHub());
                await openGitHubPage();
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledTimes(1);
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "listed", key: "github" }));
                expect(game.connect).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "readyMade" }));
            });

            it("keeps a person's older ready-made GitHub connection on its own sign-in", async () => {
                game.getAppCatalog.mockResolvedValue(ownGitHub());
                game.getAppDirectory.mockResolvedValue({
                    total: 1,
                    apps: [githubRow({ connectionId: "old" })],
                    nextCursor: null,
                });
                // Started and never finished: it is not one of their Apps yet, so its page is the one that connects it
                game.getAppDirectoryApp.mockResolvedValue(
                    detail({ key: "github", name: "GitHub", connectionId: "old" })
                );
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow", 0);
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(
                    expect.objectContaining({ kind: "readyMade", key: "github", connectionId: "old" })
                );
            });

            it("connects GitHub as a ready-made App when Orbit has no GitHub App of its own", async () => {
                game.getAppCatalog.mockResolvedValue({ apps: [] });
                await openGitHubPage();
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(
                    expect.objectContaining({ kind: "readyMade", key: "github" })
                );
            });

            it("starts nothing for a person with no GitHub when Orbit's list could not be read, and offers to read it again on the page", async () => {
                game.getAppCatalog.mockRejectedValue(new Error("offline"));
                await openGitHubPage();
                expect(byId("appDirectoryConnect")).toBeNull();
                expect(byId("appDirectoryListUnknown")?.textContent).toContain("GitHub");
                expect(game.connect).not.toHaveBeenCalled();
                // Read again, and this time it answers: the page stays open and its Connect goes through Universe's own GitHub sign-in
                game.getAppCatalog.mockResolvedValue(ownGitHub());
                await click("appDirectoryReadListAgain");
                await settle();
                expect(byId("appDirectoryPage")).not.toBeNull();
                expect(byId("appDirectoryListUnknown")).toBeNull();
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "listed", key: "github" }));
            });

            it("treats an answer that is not Orbit's list as a list it could not read", async () => {
                game.getAppCatalog.mockResolvedValue({ nothing: true });
                await openGitHubPage();
                expect(byId("appDirectoryConnect")).toBeNull();
                expect(byId("appDirectoryListUnknown")).not.toBeNull();
            });

            it("still signs a person's older GitHub connection in again, and connects every other App, when the list could not be read", async () => {
                game.getAppCatalog.mockRejectedValue(new Error("offline"));
                game.getAppDirectory.mockResolvedValue({
                    total: 2,
                    apps: [githubRow({ connectionId: "old" }), row()],
                    nextCursor: null,
                });
                game.getAppDirectoryApp.mockResolvedValue(
                    detail({ key: "github", name: "GitHub", connectionId: "old" })
                );
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow", 0);
                expect(byId("appDirectoryListUnknown")).toBeNull();
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(
                    expect.objectContaining({ kind: "readyMade", key: "github", connectionId: "old" })
                );
                page.$destroy();
                game.connect.mockClear();
                game.getAppDirectoryApp.mockResolvedValue(detail());
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow", 1);
                expect(byId("appDirectoryListUnknown")).toBeNull();
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "readyMade", key: "slack" }));
            });

            it("leaves every other App as it was", async () => {
                game.getAppCatalog.mockResolvedValue(ownGitHub());
                game.getAppDirectory.mockResolvedValue({ total: 2, apps: [githubRow(), row()], nextCursor: null });
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsListRow", 1);
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "readyMade", key: "slack" }));
            });

            it("shows the GitHub row as theirs, and opens their own page, once GitHub is connected through Orbit's own GitHub App", async () => {
                game.getAppCatalog.mockResolvedValue(ownGitHub("gh1"));
                game.getMyApps.mockResolvedValue({
                    apps: [
                        {
                            id: "gh1",
                            name: "GitHub",
                            authType: "oauth",
                            source: "github",
                            connected: true,
                            reconnectRequired: false,
                            signInLostAt: null,
                            connectedAt: "2026-12-03T09:00:00.000Z",
                            lendable: false,
                            kind: "mcp",
                            keyLast4: null,
                            keyMode: null,
                            bricks: [],
                        },
                    ],
                    bricks: [],
                });
                game.getMyApp.mockReturnValue(new Promise(() => {}));
                game.getAppDirectory.mockResolvedValue({ total: 1, apps: [githubRow()], nextCursor: null });
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                expect(words(allById("appsListRow")[0])).toContain("Connected");
                await click("appsListRow", 0);
                expect(byId("appDirectoryPage")).toBeNull();
                expect(game.getMyApp).toHaveBeenCalledWith("gh1");
            });

            it("shows GitHub's logo on its row under Your Apps when it is connected through Orbit's own GitHub App", async () => {
                game.getAppCatalog.mockResolvedValue(ownGitHub("gh1"));
                game.getMyApps.mockResolvedValue({
                    apps: [
                        {
                            id: "gh1",
                            name: "GitHub",
                            authType: "oauth",
                            source: "github",
                            connected: true,
                            reconnectRequired: false,
                            signInLostAt: null,
                            connectedAt: "2026-12-03T09:00:00.000Z",
                            lendable: false,
                            kind: "mcp",
                            keyLast4: null,
                            keyMode: null,
                            bricks: [],
                        },
                    ],
                    bricks: [],
                });
                game.getAppDirectory.mockResolvedValue({
                    total: 1,
                    apps: [githubRow({ logo: "/api/me/apps/logo/github" })],
                    nextCursor: null,
                });
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                const mine = allById("appsRow")[0];
                expect(words(mine)).toContain("GitHub");
                expect(mine?.querySelector("img")?.getAttribute("src")).toBe(
                    "https://orbit.test/api/me/apps/logo/github"
                );
            });

            it("waits for Orbit's list before Connect can be tapped", async () => {
                let answer: (value: unknown) => void = () => {};
                game.getAppCatalog.mockReturnValue(
                    new Promise((resolve) => {
                        answer = resolve;
                    })
                );
                await openGitHubPage();
                expect(byId("appDirectoryConnect")?.hasAttribute("disabled")).toBe(true);
                await click("appDirectoryConnect");
                expect(game.connect).not.toHaveBeenCalled();
                answer(ownGitHub());
                await settle();
                expect(byId("appDirectoryConnect")?.hasAttribute("disabled")).toBe(false);
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "listed", key: "github" }));
            });

            it("waits for the newest read of Orbit's list when Try again started another one", async () => {
                const answers: ((value: unknown) => void)[] = [];
                game.getAppCatalog.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            answers.push(resolve);
                        })
                );
                game.getMyApps.mockRejectedValue(new Error("down"));
                game.getAppDirectory.mockResolvedValue({ total: 1, apps: [githubRow()], nextCursor: null });
                game.getAppDirectoryApp.mockResolvedValue(detail({ key: "github", name: "GitHub" }));
                page = new AppsPage({ target, props: { onBack: () => {} } });
                await settle();
                await click("appsTryAgain");
                expect(answers).toHaveLength(2);
                await click("appsListRow", 0);
                expect(byId("appDirectoryPage")).not.toBeNull();
                // The first read ends first: the newest one is still out, so Connect still waits
                answers[0]({ apps: [] });
                await settle();
                expect(byId("appDirectoryConnect")?.hasAttribute("disabled")).toBe(true);
                answers[1](ownGitHub());
                await settle();
                expect(byId("appDirectoryConnect")?.hasAttribute("disabled")).toBe(false);
                await click("appDirectoryConnect");
                expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "listed", key: "github" }));
            });
        });
    });

    describe("the page of an App that is not connected", () => {
        const open = async (over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => {
            game.getAppDirectoryApp.mockResolvedValue(detail(over));
            const onConnected = vi.fn();
            const onBack = vi.fn();
            page = new AppDirectoryPage({
                target,
                props: {
                    appKey: typeof over.key === "string" ? over.key : "slack",
                    groups: [{ key: "chat", name: "Chat", count: 120 }],
                    onBack,
                    onConnected,
                    ...props,
                },
            });
            await settle();
            return { onConnected, onBack };
        };

        it("shows the hero, the description, the four counts and three sample actions", async () => {
            await open();
            expect(words(byId("appDirectoryName"))).toBe("Slack");
            expect(words(byId("appDirectoryDescription"))).toContain("Send and read messages");
            expect(allById("appDirectoryKind").map(words)).toEqual([
                "Look things up · 20",
                "Make new · 10",
                "Change · 6",
                "Delete or send · 5",
            ]);
            expect(allById("appDirectorySample")).toHaveLength(3);
        });

        it("says what it can do could not be read, rather than showing zeros", async () => {
            await open({ actionsByHeading: null, sampleActions: [] });
            expect(byId("appDirectoryNotRead")).not.toBeNull();
            expect(allById("appDirectoryKind")).toHaveLength(0);
        });

        it("opens the sign-in for a sign-in App and goes on with the connection that came back", async () => {
            const { onConnected } = await open();
            await click("appDirectoryConnect");
            expect(game.connect).toHaveBeenCalledWith(expect.objectContaining({ kind: "readyMade", key: "slack" }));
            expect(onConnected).toHaveBeenCalledWith("c1");
        });

        it("connects a No sign-in App the same way", async () => {
            const { onConnected } = await open({ connect: "none" });
            expect(words(byId("appDirectoryPage"))).toContain("needs no sign-in");
            await click("appDirectoryConnect");
            expect(onConnected).toHaveBeenCalledWith("c1");
            // Nothing to sign in to: no window is opened for it, and a sign-in App says so
            expect(game.connect).toHaveBeenLastCalledWith(expect.objectContaining({ noSignIn: true }));
        });

        it.each([
            ["blocked", "appDirectoryBlocked", "The sign-in window didn't open"],
            ["stopped", "appDirectoryStopped", "The sign-in didn't finish"],
            ["unchecked", "appDirectoryUnchecked", "couldn't check it just now"],
        ])("says so when the sign-in is %s", async (status, id, line) => {
            game.connect.mockResolvedValue({ status });
            const { onConnected } = await open();
            await click("appDirectoryConnect");
            expect(words(byId(id))).toContain(line);
            expect(onConnected).not.toHaveBeenCalled();
            if (status !== "unchecked") expect(byId("appDirectoryTryConnect")).not.toBeNull();
        });

        it("still tells the lists about a GitHub connected after the person left its page, and opens nothing", async () => {
            let finish: (value: unknown) => void = () => {};
            game.connect.mockReturnValue(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const onConnectedQuietly = vi.fn();
            const github = { kind: "listed", key: "github", name: "GitHub", blurb: "Code", connectionId: null };
            const { onConnected } = await open(
                { key: "github", name: "GitHub" },
                { connectAs: github, onConnectedQuietly }
            );
            await click("appDirectoryConnect");
            expect(game.connect).toHaveBeenCalledWith(github);
            page?.$destroy();
            page = undefined;
            finish({ status: "connected", appId: "gh1" });
            await settle();
            expect(onConnectedQuietly).toHaveBeenCalledWith("gh1");
            expect(onConnected).not.toHaveBeenCalled();
        });

        it("says it could not connect when the sign-in throws", async () => {
            game.connect.mockRejectedValue(new Error("boom"));
            await open();
            await click("appDirectoryConnect");
            expect(words(byId("appDirectoryFailed"))).toContain("Couldn't connect Slack just now");
        });

        it("asks for an App that needs a setup, then shows it as asked", async () => {
            await open({ key: "sap", name: "SAP", connect: "setup" });
            expect(words(byId("appDirectorySetup"))).toContain("Needs a one-time setup");
            expect(byId("appDirectoryConnect")).toBeNull();
            expect(words(byId("appDirectoryAsk"))).toBe("Ask for SAP");
            await click("appDirectoryAsk");
            expect(game.askForApp).toHaveBeenCalledWith("sap");
            expect(words(byId("appDirectoryAsked"))).toContain("Asked. We'll tell you when SAP is ready.");
            expect(words(byId("appDirectoryAskedButton"))).toBe("Asked");
        });

        it("opens already asked when the person asked before", async () => {
            await open({ key: "sap", name: "SAP", connect: "setup", asked: true });
            expect(byId("appDirectoryAsked")).not.toBeNull();
            expect(byId("appDirectoryAsk")).toBeNull();
        });

        it("says the ask did not go through, and reads the App again when Orbit says it needs no setup", async () => {
            game.askForApp.mockRejectedValueOnce(new Error("no"));
            await open({ key: "sap", name: "SAP", connect: "setup" });
            await click("appDirectoryAsk");
            expect(byId("appDirectoryAskFailed")).not.toBeNull();
            game.askForApp.mockRejectedValueOnce(Object.assign(new Error("no_setup_needed"), { status: 409 }));
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "sap", name: "SAP", connect: "signIn" }));
            await click("appDirectoryAsk");
            expect(byId("appDirectoryAsk")).toBeNull();
            expect(byId("appDirectoryConnect")).not.toBeNull();
        });

        it("shows See all only when there is more, reads every action when asked, and can fold the list back", async () => {
            await open();
            expect(words(byId("appDirectorySeeAll"))).toBe("See all 41");
            game.getAppDirectoryApp.mockResolvedValue(
                detail({
                    allActions: Array.from({ length: 6 }, (_, at) => ({ name: `Action ${at}`, heading: "looksUp" })),
                    cut: true,
                })
            );
            await click("appDirectorySeeAll");
            expect(game.getAppDirectoryApp).toHaveBeenLastCalledWith("slack", { allActions: true });
            expect(allById("appDirectorySample")).toHaveLength(6);
            expect(words(byId("appDirectoryCut"))).toBe("Showing the first 6.");
            await click("appDirectoryShowFewer");
            expect(allById("appDirectorySample")).toHaveLength(3);
            await click("appDirectorySeeAll");
            expect(allById("appDirectorySample")).toHaveLength(6);
        });

        it("hides See all when Orbit sends no list of every action, or the read fails", async () => {
            await open();
            await click("appDirectorySeeAll");
            expect(byId("appDirectorySeeAll")).toBeNull();
            expect(allById("appDirectorySample")).toHaveLength(3);
            page?.$destroy();
            game.getAppDirectoryApp.mockResolvedValueOnce(detail());
            game.getAppDirectoryApp.mockRejectedValueOnce(new Error("down"));
            page = new AppDirectoryPage({
                target,
                props: { appKey: "slack", groups: [], onBack: () => {}, onConnected: () => {} },
            });
            await settle();
            await click("appDirectorySeeAll");
            expect(byId("appDirectorySeeAll")).toBeNull();
        });

        it("shows no See all for an App with no more than its three samples", async () => {
            await open({ actions: 3 });
            expect(byId("appDirectorySeeAll")).toBeNull();
        });

        it("shows that reading again failed even when the page already has the App", async () => {
            game.askForApp.mockRejectedValueOnce(Object.assign(new Error("no_setup_needed"), { status: 409 }));
            await open({ key: "sap", name: "SAP", connect: "setup" });
            game.getAppDirectoryApp.mockRejectedValueOnce(new Error("down"));
            await click("appDirectoryAsk");
            expect(byId("appDirectoryReloadFailed")).not.toBeNull();
            expect(byId("appDirectoryDescription")).not.toBeNull();
            await click("appDirectoryReload");
            expect(byId("appDirectoryReloadFailed")).toBeNull();
        });

        it("says the App could not be read, and reads it again", async () => {
            game.getAppDirectoryApp.mockRejectedValueOnce(new Error("down"));
            page = new AppDirectoryPage({
                target,
                props: { appKey: "slack", groups: [], onBack: () => {}, onConnected: () => {} },
            });
            await settle();
            expect(byId("appDirectoryLoadFailed")).not.toBeNull();
            await click("appDirectoryTryAgain");
            expect(byId("appDirectoryDescription")).not.toBeNull();
        });
    });

    describe("the key sheet", () => {
        const keyed = {
            connect: "key",
            keyFields: [
                { name: "apiKey", label: "Secret key", secret: true, required: true, hint: "sk_live_..." },
                { name: "account", label: "Account", secret: false, required: false, hint: null },
            ],
            guideUrl: "https://example.com/where",
        };
        const open = async () => {
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "stripe", name: "Stripe", ...keyed }));
            const onConnected = vi.fn();
            page = new AppDirectoryPage({
                target,
                props: { appKey: "stripe", groups: [], onBack: () => {}, onConnected },
            });
            await settle();
            await click("appDirectoryConnect");
            return onConnected;
        };
        const type = (name: string, value: string) => {
            const input = document.querySelector<HTMLInputElement>(`[data-field="${name}"]`);
            if (!input) throw new Error(`no field ${name}`);
            input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
        };

        it("shows Orbit's fields with the secret one masked, the guide link, and the safety note", async () => {
            await open();
            const fields = allById("keyConnectField");
            expect(fields).toHaveLength(2);
            expect(fields[0].getAttribute("type")).toBe("password");
            expect(fields[1].getAttribute("type")).toBe("text");
            expect(byId("keyConnectGuide")?.getAttribute("href")).toBe("https://example.com/where");
            expect(byId("keyConnectGuide")?.getAttribute("rel")).toContain("noopener");
            expect(words(byId("keyConnectSafe"))).toBe(
                "Goes straight to Stripe's secure sign-in, never saved by Universe. No Brick, bot, chat or page ever sees it."
            );
        });

        it("does not send with a required field empty, and sends only what was typed, trimmed", async () => {
            const onConnected = await open();
            await click("keyConnectSend");
            expect(game.connectAppWithKey).not.toHaveBeenCalled();
            expect(byId("keyConnectProblem")).not.toBeNull();
            type("apiKey", "  sk_live_123  ");
            await settle();
            await click("keyConnectSend");
            expect(game.connectAppWithKey).toHaveBeenCalledWith("stripe", { apiKey: "sk_live_123" });
            expect(onConnected).toHaveBeenCalledWith("c2");
        });

        it("says the key was not accepted on a 422, and keeps what was typed (masked) so it can be fixed", async () => {
            game.connectAppWithKey.mockRejectedValue(Object.assign(new Error("key_refused"), { status: 422 }));
            await open();
            type("apiKey", "nope");
            await settle();
            await click("keyConnectSend");
            expect(words(byId("keyConnectProblem"))).toBe(
                "⚠ Stripe didn't accept that key. Check you copied all of it."
            );
            expect((allById("keyConnectField")[0] as HTMLInputElement).value).toBe("nope");
        });

        it.each([
            [503, "Couldn't reach Stripe just now"],
            [400, "Fill in everything Stripe asks for."],
            [500, "That didn't go through. Nothing was saved."],
        ])("says what a %s means in plain words", async (status, line) => {
            game.connectAppWithKey.mockRejectedValue(Object.assign(new Error("x"), { status }));
            await open();
            type("apiKey", "k");
            await settle();
            await click("keyConnectSend");
            expect(words(byId("keyConnectProblem"))).toContain(line);
        });

        it("explains a setup that is needed first, and goes back to the page which asks for it", async () => {
            game.connectAppWithKey.mockRejectedValue(Object.assign(new Error("needs_setup"), { status: 409 }));
            await open();
            type("apiKey", "k");
            await settle();
            await click("keyConnectSend");
            expect(words(byId("keyConnectProblem"))).toContain("needs a one-time setup");
            expect(byId("keyConnectSend")).toBeNull();
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "stripe", name: "Stripe", connect: "setup" }));
            await click("keyConnectSetup");
            expect(byId("keyConnectSheet")).toBeNull();
            expect(byId("appDirectorySetup")).not.toBeNull();
        });

        it("still tells the lists about an App connected after the sheet was closed, and opens nothing", async () => {
            let finish: (id: string) => void = () => {};
            game.connectAppWithKey.mockReturnValue(
                new Promise<string>((resolve) => {
                    finish = resolve;
                })
            );
            game.getAppDirectoryApp.mockResolvedValue(detail({ key: "stripe", name: "Stripe", ...keyed }));
            const onConnected = vi.fn();
            const onConnectedQuietly = vi.fn();
            page = new AppDirectoryPage({
                target,
                props: { appKey: "stripe", groups: [], onBack: () => {}, onConnected, onConnectedQuietly },
            });
            await settle();
            await click("appDirectoryConnect");
            type("apiKey", "k");
            await settle();
            await click("keyConnectSend");
            await click("keyConnectCancel");
            // Opened again while the first one is still on its way: that one finishing does not close this one
            await click("appDirectoryConnect");
            expect(byId("keyConnectSend")).not.toBeNull();
            finish("c7");
            await settle();
            expect(onConnectedQuietly).toHaveBeenCalledWith("c7");
            expect(onConnected).not.toHaveBeenCalled();
            expect(byId("keyConnectSend")).not.toBeNull();
        });

        it("says Orbit could not say what the App needs, with no form, when it sent no fields", async () => {
            game.getAppDirectoryApp.mockResolvedValue(
                detail({ key: "stripe", name: "Stripe", connect: "key", keyFields: null })
            );
            page = new AppDirectoryPage({
                target,
                props: { appKey: "stripe", groups: [], onBack: () => {}, onConnected: () => {} },
            });
            await settle();
            await click("appDirectoryConnect");
            expect(byId("keyConnectUnknown")).not.toBeNull();
            expect(allById("keyConnectField")).toHaveLength(0);
        });
    });
});
