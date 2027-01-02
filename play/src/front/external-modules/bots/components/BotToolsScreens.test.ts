import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
    isInitialized: vi.fn(() => true),
    getBotMcpServers: vi.fn(),
    testBotMcpServer: vi.fn(),
    refreshMcpServerTools: vi.fn(),
    getMcpServerTools: vi.fn(),
    moveMcpTool: vi.fn(),
    confirmMcpTools: vi.fn(),
    closeMcpTools: vi.fn(),
    saveMcpServerSettings: vi.fn(),
    getBotToolSettings: vi.fn(),
    saveBotToolSettings: vi.fn(),
    getSharedApps: vi.fn(),
    setSharedApp: vi.fn(),
    deleteBotMcpServer: vi.fn(),
    appLogoUrl: vi.fn(() => ""),
    getAllowedMore: vi.fn(),
    endAllowedMore: vi.fn(),
    setMcpToolSetting: vi.fn(),
}));

vi.mock("../services/BotApiService", () => ({ botApiService: mocks }));
vi.mock("../../../Stores/MenuStore", async () => {
    const store = await import("svelte/store");
    return { userIsConnected: store.writable(true) };
});
vi.mock("../../../Stores/MobileLayoutStore", async () => {
    const store = await import("svelte/store");
    return { mobileLayoutStore: store.writable(true) };
});

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { BotData } from "../types";
import { beginBot, botToolsStore, setServers } from "../stores/BotToolsStore";
import type { BotToolSettings, ServerTool, ServerTools } from "../toolsModel";
import BotToolsServerScreen from "./BotToolsServerScreen.svelte";
import BotToolsActionsScreen from "./BotToolsActionsScreen.svelte";
import BotMcpServersEditor from "./BotMcpServersEditor.svelte";
import BotToolsApprovalsScreen from "./BotToolsApprovalsScreen.svelte";

const bot = { id: "b1", name: "Linear SH" } as unknown as BotData;

const server = {
    id: "s1",
    name: "Linear",
    serverUrl: "https://mcp.linear.app/mcp",
    authType: "none",
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
    lastTestResult: { success: true, toolCount: 6, toolNames: [], error: null },
};

const tool = (over: Partial<ServerTool> & { id: string; name: string }): ServerTool => ({
    title: null,
    description: null,
    suggestedHeading: null,
    suggestionSource: null,
    heading: null,
    state: "confirmed",
    confirmedBy: "Sara",
    movedBy: null,
    setting: null,
    ...over,
});

function answer(over: Partial<ServerTools> = {}): ServerTools {
    return {
        serverId: "s1",
        kind: "tools",
        state: "confirmed",
        policyRevision: 4,
        settings: {
            looksUp: "rightAway",
            makesNew: "rightAway",
            changesThings: "asksFirst",
            deletesOrSends: "asksFirst",
        },
        tools: [
            tool({
                id: "t1",
                name: "list_issues",
                title: "List issues",
                suggestedHeading: "looksUp",
                suggestionSource: "server",
            }),
            tool({
                id: "t2",
                name: "get_issue",
                title: "Get issue",
                suggestedHeading: "looksUp",
                suggestionSource: "server",
            }),
            tool({
                id: "t3",
                name: "list_comments",
                title: "List comments",
                suggestedHeading: "looksUp",
                suggestionSource: "server",
            }),
            tool({
                id: "t4",
                name: "list_teams",
                title: "List teams",
                suggestedHeading: "looksUp",
                suggestionSource: "server",
            }),
            tool({
                id: "t5",
                name: "save_comment",
                title: "Save comment",
                description: "Add a comment to an issue",
                suggestedHeading: "changesThings",
                suggestionSource: "server",
            }),
            tool({
                id: "t6",
                name: "delete_comment",
                title: "Delete comment",
                suggestedHeading: "deletesOrSends",
                suggestionSource: "server",
            }),
        ],
        truncated: false,
        totalSeen: null,
        ...over,
    };
}

describe("the bot page's Tools screens (game #1655)", () => {
    let target: HTMLElement;
    let destroy: () => void = () => undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(() => {
        vi.clearAllMocks();
        botToolsStore.set(undefined);
        mocks.isInitialized.mockReturnValue(true);
        mocks.getBotMcpServers.mockResolvedValue([server]);
        mocks.getMcpServerTools.mockResolvedValue(answer());
        target = document.createElement("div");
        document.body.append(target);
    });

    afterEach(() => {
        destroy();
        destroy = () => undefined;
        document.body.innerHTML = "";
    });

    const settle = async () => {
        for (let i = 0; i < 6; i++) {
            // eslint-disable-next-line no-await-in-loop
            await Promise.resolve();
            // eslint-disable-next-line no-await-in-loop
            await tick();
        }
    };
    const byTestId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const click = async (el: Element | null) => {
        (el as HTMLElement).click();
        await settle();
    };

    async function mountServer(onOpenActions = vi.fn(), onOpenManage = vi.fn()) {
        const component = new BotToolsServerScreen({
            target,
            props: { bot, serverId: "s1", onOpenActions, onOpenManage, onGone: vi.fn() },
        });
        destroy = () => component.$destroy();
        await settle();
        return { onOpenActions, onOpenManage };
    }

    const row = (name: string) => byTestId(`app-row-${name}`)?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const picked = (name: string) =>
        byTestId(`app-row-${name}`)?.querySelector("[aria-checked=true]")?.textContent?.trim();

    it("shows the App and five rows, each with what is in it and its choice", async () => {
        const { onOpenActions, onOpenManage } = await mountServer();
        expect(byTestId("app-state")?.textContent).toContain("Connected");
        expect(byTestId("app-rows")?.textContent).toContain("What Linear SH may do");
        expect(row("looksUp")).toContain("List issues, Get issue +2 more");
        expect(picked("looksUp")).toBe("Always");
        expect(row("makesNew")).toContain("Nothing in Linear goes here.");
        expect(byTestId("app-row-makesNew")?.querySelector("button")).toBeNull();
        expect(row("sendOrPost")).toContain("Delete comment");
        expect(row("payOrDelete")).toContain("Nothing in Linear goes here.");

        await click(byTestId("app-one-by-one"));
        expect(onOpenActions).toHaveBeenCalledWith(false);
        await click(byTestId("app-manage"));
        expect(onOpenManage).toHaveBeenCalled();
        // A person's own Brick has nobody else to share with
        expect(byTestId("app-who")).toBeNull();
    });

    it("shows the page of an App with a key, which the Brick's list leaves out", async () => {
        mocks.getBotMcpServers.mockResolvedValue([]);
        const component = new BotToolsServerScreen({
            target,
            props: {
                bot,
                serverId: "s1",
                appName: "Stripe",
                onOpenActions: vi.fn(),
                onOpenManage: vi.fn(),
                onGone: vi.fn(),
            },
        });
        destroy = () => component.$destroy();
        await settle();
        expect(byTestId("app-head")?.textContent).toContain("Stripe");
        expect(byTestId("app-rows")).not.toBeNull();
        expect(byTestId("app-manage")).not.toBeNull();
    });

    it("never shows Always for a tool nobody confirmed", async () => {
        mocks.getMcpServerTools.mockResolvedValue(
            answer({ state: "notConfirmedYet", tools: answer().tools.map((t) => ({ ...t, state: "notConfirmedYet" })) })
        );
        await mountServer();
        expect(picked("looksUp")).toBe("Ask");
        expect(byTestId("app-row-looksUp-rightAway")).toBeNull();
        // No check step: nothing asks a person to confirm
        expect(mocks.confirmMcpTools).not.toHaveBeenCalled();
    });

    const confirmed = (over: Partial<ServerTools> = {}) =>
        answer({
            tools: answer().tools.map((t) => ({ ...t, state: "confirmed" as const, heading: t.suggestedHeading })),
            ...over,
        });

    it("saves one row's choice", async () => {
        mocks.getMcpServerTools.mockResolvedValue(confirmed());
        mocks.saveMcpServerSettings.mockResolvedValue(
            confirmed({
                policyRevision: 5,
                settings: {
                    looksUp: "rightAway",
                    makesNew: "rightAway",
                    changesThings: "off",
                    deletesOrSends: "asksFirst",
                },
            })
        );
        await mountServer();
        expect(picked("looksUp")).toBe("Always");
        await click(byTestId("app-row-changesThings-off"));
        expect(mocks.saveMcpServerSettings).toHaveBeenCalledWith("b1", "s1", { changesThings: "off" });
        expect(picked("changesThings")).toBe("Never");
        expect(mocks.setMcpToolSetting).not.toHaveBeenCalled();
    });

    it("says so when Orbit refuses a choice, and keeps what it was", async () => {
        mocks.getMcpServerTools.mockResolvedValue(confirmed());
        mocks.saveMcpServerSettings.mockRejectedValue(new Error("Forbidden"));
        await mountServer();
        await click(byTestId("app-row-changesThings-off"));
        expect(target.querySelector("[role=alert]")?.textContent).toContain("Forbidden");
        expect(picked("changesThings")).toBe("Ask");
    });

    it("checks a list nobody checked at the first choice, keeping what ran at once", async () => {
        mocks.getMcpServerTools.mockResolvedValue(answer({ state: "notCheckedYet" }));
        mocks.confirmMcpTools.mockResolvedValue(confirmed({ policyRevision: 5 }));
        mocks.saveMcpServerSettings.mockResolvedValue(confirmed({ policyRevision: 6 }));
        await mountServer();
        expect(picked("changesThings")).toBe("Always");
        await click(byTestId("app-row-changesThings-off"));
        // One write checks it and keeps what it did; then the choice
        expect(mocks.confirmMcpTools).toHaveBeenCalledWith("b1", "s1", 4, true);
        expect(mocks.saveMcpServerSettings.mock.calls).toEqual([["b1", "s1", { changesThings: "off" }]]);
    });

    const paying = (over: Partial<ServerTools> = {}) =>
        confirmed({
            payDelete: null,
            tools: [
                tool({ id: "p1", name: "send_note", title: "Send note", heading: "deletesOrSends", row: "sendOrPost" }),
                tool({
                    id: "p2",
                    name: "delete_note",
                    title: "Delete note",
                    heading: "deletesOrSends",
                    row: "payOrDelete",
                    tap: true,
                    setting: "asksFirst",
                }),
            ],
            ...over,
        });

    it("offers only Tap or Never for paying and deleting for good", async () => {
        mocks.getMcpServerTools.mockResolvedValue(paying());
        mocks.saveMcpServerSettings.mockResolvedValue(
            paying({
                policyRevision: 5,
                payDelete: "off",
                tools: paying().tools.map((t) => (t.tap ? { ...t, setting: "off" } : t)),
            })
        );
        await mountServer();
        expect(row("payOrDelete")).toContain("Only your tap does it");
        expect(
            [...(byTestId("app-row-payOrDelete")?.querySelectorAll("[role=radio]") ?? [])].map((b) =>
                b.textContent?.trim()
            )
        ).toEqual(["Tap", "Never"]);
        expect(picked("payOrDelete")).toBe("Tap");
        await click(byTestId("app-row-payOrDelete-off"));
        expect(mocks.saveMcpServerSettings).toHaveBeenCalledWith("b1", "s1", { payDelete: "off" });
        expect(picked("payOrDelete")).toBe("Never");
    });

    it("says Mixed where actions differ, and opens them one by one", async () => {
        mocks.getMcpServerTools.mockResolvedValue(
            confirmed({ tools: confirmed().tools.map((t) => (t.id === "t2" ? { ...t, setting: "off" } : t)) })
        );
        const { onOpenActions } = await mountServer();
        expect(row("looksUp")).toContain("List issues +2 more on Always, Get issue on Never");
        await click(byTestId("app-row-mixed-looksUp"));
        expect(onOpenActions).toHaveBeenCalledWith(false, "looksUp");
    });

    it("says who can use it on a Brick in a room, and only its own person changes it", async () => {
        mocks.getSharedApps.mockResolvedValue({
            bot: { name: "Linear SH", room: "Café Lobby" },
            shares: [
                { serverId: "s1", connectionId: "c1", name: "Linear", audience: "onlyMe", mine: true, settings: {} },
            ],
            mine: [],
        });
        await mountServer();
        expect(target.textContent).toContain("Who can use it in Café Lobby");
        expect(byTestId("app-who")?.textContent).toContain("Only you");
        expect(byTestId("app-who")?.textContent).toContain("New Apps start like this");
        expect(byTestId("bot-tools-share-change")).not.toBeNull();
    });

    it("keeps an App of the Brick that was never confirmed to the people who manage it", async () => {
        mocks.getSharedApps.mockResolvedValue({ bot: { name: "Linear SH", room: "Café Lobby" }, shares: [], mine: [] });
        mocks.getMcpServerTools.mockResolvedValue(
            answer({ state: "notConfirmedYet", tools: answer().tools.map((t) => ({ ...t, state: "notConfirmedYet" })) })
        );
        mocks.confirmMcpTools.mockResolvedValue(confirmed({ policyRevision: 5 }));
        await mountServer();
        expect(byTestId("app-who")?.textContent).toContain("People who manage Linear SH");

        await click(byTestId("bot-tools-share-change"));
        const everyone = document.querySelector('[data-testid="app-who-everyone"]');
        expect(everyone?.textContent).toContain("Looks up without asking. The rest only for people you allow");
        // Nothing is opened until it is chosen
        expect(mocks.confirmMcpTools).not.toHaveBeenCalled();
        await click(everyone);
        expect(mocks.confirmMcpTools).toHaveBeenCalledWith("b1", "s1", 4);
        expect(document.querySelector('[data-testid="app-who-sheet"]')).toBeNull();
        expect(byTestId("app-who")?.textContent).toContain("Everyone there");

        // It can be taken back
        mocks.closeMcpTools.mockResolvedValue(
            answer({
                policyRevision: 6,
                state: "notConfirmedYet",
                tools: answer().tools.map((t) => ({ ...t, state: "notConfirmedYet" })),
            })
        );
        await click(byTestId("bot-tools-share-change"));
        expect(document.querySelector('[data-testid="app-who-everyone"]')?.getAttribute("aria-pressed")).toBe("true");
        await click(document.querySelector('[data-testid="app-who-managers"]'));
        expect(mocks.closeMcpTools).toHaveBeenCalledWith("b1", "s1", 5);
        expect(byTestId("app-who")?.textContent).toContain("People who manage Linear SH");
    });

    it("says who alone can use an App signed in as one person, and offers no opening", async () => {
        mocks.getSharedApps.mockResolvedValue({ bot: { name: "Linear SH", room: "Café Lobby" }, shares: [], mine: [] });
        mocks.getBotMcpServers.mockResolvedValue([{ ...server, onlyFor: { name: "Noor" } }]);
        mocks.getMcpServerTools.mockResolvedValue(
            answer({ state: "notConfirmedYet", tools: answer().tools.map((t) => ({ ...t, state: "notConfirmedYet" })) })
        );
        await mountServer();
        expect(byTestId("app-who")?.textContent).toContain("Only Noor");
        expect(byTestId("bot-tools-share-change")).toBeNull();
    });

    it("names what pays or deletes where anyone who may say OK can tap", async () => {
        mocks.getBotMcpServers.mockResolvedValue([{ ...server, tapBy: "anyone" }]);
        mocks.getMcpServerTools.mockResolvedValue(paying());
        await mountServer();
        expect(row("payOrDelete")).toContain("Delete note");
        expect(row("payOrDelete")).not.toContain("tap does it");
    });

    it("confirms one action of an App with a key when its owner chooses Always for it", async () => {
        const untried = () =>
            confirmed({
                state: "notConfirmedYet",
                tools: [
                    tool({
                        id: "k1",
                        name: "make_note",
                        title: "Make a note",
                        suggestedHeading: "makesNew",
                        row: "makesNew",
                        state: "notConfirmedYet",
                        ownerConfirms: true,
                    }),
                ],
            });
        mocks.getMcpServerTools.mockResolvedValue(untried());
        mocks.confirmMcpTools.mockResolvedValue(confirmed({ policyRevision: 5, tools: untried().tools }));
        mocks.saveMcpServerSettings.mockResolvedValue(confirmed({ policyRevision: 6 }));
        await mountServer();
        expect(picked("makesNew")).toBe("Ask");
        await click(byTestId("app-row-makesNew-rightAway"));
        expect(mocks.confirmMcpTools).toHaveBeenCalledWith("b1", "s1", 4, false, ["k1"]);
    });

    describe("a server with more tools than Orbit keeps (Orbit #801)", () => {
        const cut = (count: number, over: Partial<ServerTools> = {}) =>
            answer({
                truncated: true,
                tools: Array.from({ length: count }, (_, i) =>
                    tool({ id: `c${i}`, name: `tool_${i}`, suggestedHeading: "looksUp", suggestionSource: "server" })
                ),
                ...over,
            });

        it("says the list is cut, with the numbers Orbit sent", async () => {
            mocks.getMcpServerTools.mockResolvedValue(cut(500, { totalSeen: 731 }));
            await mountServer();
            expect(byTestId("bot-tools-cut")?.textContent).toContain("Showing the first 500 of the 731 things");
        });

        it("still says it is cut when the server's count is not known", async () => {
            mocks.getMcpServerTools.mockResolvedValue(cut(500));
            await mountServer();
            expect(byTestId("bot-tools-cut")?.textContent).toContain("Showing the first 500 things");
        });

        it("shows no line when the list is whole", async () => {
            await mountServer();
            expect(byTestId("bot-tools-cut")).toBeNull();
        });
    });

    describe("Check it works", () => {
        const press = async () => {
            byTestId("bot-test-server")?.click();
            await settle();
        };

        it("has the bot server read the tools, then shows them on the page", async () => {
            // Orbit has no tools until the bot server has read and saved them
            let saved = false;
            mocks.getMcpServerTools.mockImplementation(() => Promise.resolve(saved ? answer() : answer({ tools: [] })));
            mocks.testBotMcpServer.mockResolvedValue({ success: true, toolCount: 6, toolNames: [] });
            mocks.refreshMcpServerTools.mockImplementation(() => {
                saved = true;
                return Promise.resolve({ tools: 6, saved: "saved" });
            });
            await mountServer();
            expect(target.textContent).toContain("hasn't said what it can do yet");

            await press();

            expect(mocks.testBotMcpServer).toHaveBeenCalledWith("b1", "s1");
            expect(mocks.refreshMcpServerTools).toHaveBeenCalledWith("b1", "s1");
            expect(target.textContent).not.toContain("hasn't said what it can do yet");
            expect(byTestId("app-row-looksUp")).not.toBeNull();
        });

        it("says so when the bot server could not read the tools, instead of showing the same page", async () => {
            mocks.getMcpServerTools.mockResolvedValue(answer({ tools: [] }));
            mocks.testBotMcpServer.mockResolvedValue({ success: true, toolCount: 6, toolNames: [] });
            mocks.refreshMcpServerTools.mockRejectedValue(new Error("Bot-server API error: 502"));
            await mountServer();
            await press();
            expect(byTestId("bot-test-problem")?.textContent).toContain("Couldn't read the tools right now");
        });

        it("says so when the bot server read the tools but Orbit did not get them", async () => {
            mocks.getMcpServerTools.mockResolvedValue(answer({ tools: [] }));
            mocks.testBotMcpServer.mockResolvedValue({ success: true, toolCount: 6, toolNames: [] });
            mocks.refreshMcpServerTools.mockResolvedValue({ tools: 6, saved: "skipped" });
            await mountServer();
            await press();
            expect(byTestId("bot-test-problem")?.textContent).toContain("Couldn't read the tools right now");
        });

        it("does not ask the bot server to read when the server did not answer the test", async () => {
            mocks.getMcpServerTools.mockResolvedValue(answer({ tools: [] }));
            mocks.testBotMcpServer.mockResolvedValue({
                success: false,
                toolCount: 0,
                toolNames: [],
                error: "HTTP 401",
            });
            await mountServer();
            await press();
            expect(mocks.refreshMcpServerTools).not.toHaveBeenCalled();
        });

        it("is left out for an App with a key, which is not in the Brick's list and can still be disconnected", async () => {
            mocks.getBotMcpServers.mockResolvedValue([]);
            const component = new BotMcpServersEditor({
                target,
                props: { botId: "b1", botName: "Linear SH", onlyServerId: "s1", appName: "Stripe" },
            });
            destroy = () => component.$destroy();
            await settle();
            expect(byTestId("bot-tools-server-head")?.textContent).toContain("Stripe");
            expect(byTestId("bot-test-server")).toBeNull();
            expect(byTestId("bot-disconnect")).not.toBeNull();
        });

        it("disconnects only after a second tap", async () => {
            mocks.deleteBotMcpServer.mockResolvedValue(undefined);
            const component = new BotMcpServersEditor({
                target,
                props: { botId: "b1", botName: "Linear SH", onlyServerId: "s1" },
            });
            destroy = () => component.$destroy();
            await settle();
            expect(byTestId("bot-disconnect")?.textContent).toContain("Linear SH stops using it.");
            await click(byTestId("bot-disconnect"));
            expect(mocks.deleteBotMcpServer).not.toHaveBeenCalled();
            await click(byTestId("bot-disconnect-yes"));
            expect(mocks.deleteBotMcpServer).toHaveBeenCalledWith("b1", "s1");
        });
    });

    describe("Choose one by one", () => {
        async function mountActions(readOnly = false) {
            beginBot("b1");
            setServers("b1", [server] as never);
            const component = new BotToolsActionsScreen({ target, props: { bot, serverId: "s1", readOnly } });
            destroy = () => component.$destroy();
            await settle();
        }
        const action = (name: string) => byTestId(`bot-tools-tool-${name}`);
        const open = (name: string) => click(action(name)?.querySelector("button[aria-expanded]") ?? null);

        it("lists every action under its row, with one search", async () => {
            mocks.getMcpServerTools.mockResolvedValue(confirmed());
            await mountActions();
            const search = byTestId("bot-tools-search") as HTMLInputElement;
            expect(search.placeholder).toBe("Search 6 actions");
            expect(byTestId("bot-tools-group-looksUp")?.textContent).toContain("List teams");
            expect(byTestId("bot-tools-group-makesNew")).toBeNull();
            search.value = "comment";
            search.dispatchEvent(new Event("input"));
            await settle();
            expect(action("list_issues")).toBeNull();
            expect(action("save_comment")).not.toBeNull();
        });

        it("saves one action's own choice", async () => {
            mocks.getMcpServerTools.mockResolvedValue(confirmed());
            mocks.setMcpToolSetting.mockResolvedValue(
                confirmed({ tools: confirmed().tools.map((t) => (t.id === "t2" ? { ...t, setting: "off" } : t)) })
            );
            await mountActions();
            await click(byTestId("bot-tools-action-get_issue-off"));
            expect(mocks.setMcpToolSetting).toHaveBeenCalledWith("b1", "s1", "t2", "off");
            expect(action("get_issue")?.querySelector("[aria-checked=true]")?.textContent?.trim()).toBe("Never");
        });

        it("only reads another person's App: what it may do is said, with no choice and no move", async () => {
            mocks.getMcpServerTools.mockResolvedValue(confirmed());
            await mountActions(true);
            expect(target.querySelector("[role=radiogroup]")).toBeNull();
            await open("list_issues");
            expect(target.querySelector('[data-testid^="bot-tools-move-"]')).toBeNull();
        });

        it("moves a tool of a bot's own server under another row", async () => {
            mocks.getMcpServerTools.mockResolvedValue(confirmed());
            mocks.moveMcpTool.mockResolvedValue(
                confirmed({
                    policyRevision: 5,
                    tools: confirmed().tools.map((t) => (t.id === "t5" ? { ...t, heading: "deletesOrSends" } : t)),
                })
            );
            await mountActions();
            await open("save_comment");
            await click(byTestId("bot-tools-move-deletesOrSends"));
            expect(mocks.moveMcpTool).toHaveBeenCalledWith("b1", "s1", "t5", "deletesOrSends");
            expect(byTestId("bot-tools-moved")?.textContent).toContain("Moved Save comment under Send or post");
        });
    });

    describe("Asking for approvals", () => {
        const settings: BotToolSettings = {
            askBeforeMaking: 5,
            askWhichWay: "rarely",
            cardWaitMinutes: 10,
            allowMoreIdleMinutes: 60,
            allowMoreMaxMinutes: 480,
        };
        beforeEach(() => {
            mocks.getAllowedMore.mockReset().mockResolvedValue([]);
            mocks.endAllowedMore.mockReset();
        });

        async function mountApprovals() {
            const component = new BotToolsApprovalsScreen({ target, props: { bot } });
            destroy = () => component.$destroy();
            await settle();
        }
        const picked = (label: string) =>
            [...(target.querySelector(`[role=radiogroup][aria-label="${label}"]`)?.querySelectorAll("button") ?? [])]
                .find((b) => b.getAttribute("aria-checked") === "true")
                ?.textContent?.trim();

        it("shows how long a card waits, the most things it makes before asking, and when it asks which way to go", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            await mountApprovals();
            expect(target.textContent).toContain("Before this Brick changes, deletes or sends something");
            expect(picked("Waits for a tap")).toBe("10 min");
            expect(picked("Asks before making more than")).toBe("5");
            expect(picked("Asks which way to go")).toBe("Rarely");
        });

        it("saves only the one that was picked, and shows No limit as a choice", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.saveBotToolSettings.mockResolvedValue({ ...settings, askBeforeMaking: null });
            await mountApprovals();
            const chip = [...target.querySelectorAll<HTMLButtonElement>("button")].find(
                (b) => b.textContent?.trim() === "No limit"
            );
            await click(chip ?? null);
            expect(mocks.saveBotToolSettings).toHaveBeenCalledWith("b1", { askBeforeMaking: null });
            expect(picked("Asks before making more than")).toBe("No limit");
        });

        it("puts the choice back and says so when Orbit refuses it", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.saveBotToolSettings.mockRejectedValue(new Error("Forbidden"));
            await mountApprovals();
            await click(
                [...target.querySelectorAll<HTMLButtonElement>("button")].find(
                    (b) => b.textContent?.trim() === "30 min"
                ) ?? null
            );
            expect(target.querySelector("[role=alert]")?.textContent).toContain("Forbidden");
            expect(picked("Waits for a tap")).toBe("10 min");
        });

        it("shows how long “allow more” waits for the person and lasts at most, with the recommended ones picked", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            await mountApprovals();
            expect(target.textContent).toContain("Allow more");
            expect(picked("When the person is quiet for")).toBe("1 hour");
            expect(picked("After at most")).toBe("8 hours");
            const labels = (name: string) =>
                [
                    ...(target.querySelector(`[role=radiogroup][aria-label="${name}"]`)?.querySelectorAll("button") ??
                        []),
                ].map((b) => b.textContent?.trim());
            expect(labels("When the person is quiet for")).toEqual(["30 min", "1 hour", "2 hours"]);
            expect(labels("After at most")).toEqual(["4 hours", "8 hours", "24 hours"]);
        });

        it("saves only the allow-more time that was picked", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.saveBotToolSettings.mockResolvedValue({ ...settings, allowMoreMaxMinutes: 1440 });
            await mountApprovals();
            await click(
                [...target.querySelectorAll<HTMLButtonElement>("button")].find(
                    (b) => b.textContent?.trim() === "24 hours"
                ) ?? null
            );
            expect(mocks.saveBotToolSettings).toHaveBeenCalledWith("b1", { allowMoreMaxMinutes: 1440 });
            expect(picked("After at most")).toBe("24 hours");
        });

        it("says nobody is allowed more right now, with no End all", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            await mountApprovals();
            expect(byTestId("bot-tools-allowed-more")?.textContent).toContain("Allowed more right now");
            expect(byTestId("bot-tools-allowed-more")?.textContent).toContain("Nobody right now");
            expect(byTestId("bot-tools-end-all")).toBeNull();
        });

        it("lists who is allowed more right now and ends them all with End all", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.getAllowedMore.mockResolvedValue([
                { id: "g1", name: "Khalid", isGuest: false, tool: "Create issue", fixed: "WEB" },
                { id: "g2", name: null, isGuest: true, tool: "Create issue", fixed: "" },
                { id: "g3", name: null, isGuest: false, tool: "Create issue", fixed: "MAP" },
            ]);
            mocks.endAllowedMore.mockResolvedValue(3);
            await mountApprovals();
            const rows = [...target.querySelectorAll("[data-testid=bot-tools-allowed-row]")].map((r) => r.textContent);
            expect(rows).toEqual([
                "Khalid: Create issue, more with WEB",
                "A guest: more Create issue",
                "Someone: Create issue, more with MAP",
            ]);
            await click(byTestId("bot-tools-end-all"));
            expect(mocks.endAllowedMore).toHaveBeenCalledWith("b1");
            expect(target.querySelectorAll("[data-testid=bot-tools-allowed-row]")).toHaveLength(0);
            expect(byTestId("bot-tools-allowed-more")?.textContent).toContain("Nobody right now");
            expect(byTestId("bot-tools-end-all")).toBeNull();
        });

        it("keeps the list and says so when End all fails", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.getAllowedMore.mockResolvedValue([
                { id: "g1", name: "Khalid", isGuest: false, tool: "Create issue", fixed: "WEB" },
            ]);
            mocks.endAllowedMore.mockRejectedValue(new Error("Forbidden"));
            await mountApprovals();
            await click(byTestId("bot-tools-end-all"));
            expect(target.querySelector("[role=alert]")?.textContent).toContain("Forbidden");
            expect(target.querySelectorAll("[data-testid=bot-tools-allowed-row]")).toHaveLength(1);
        });

        it("leaves the list out when Orbit can't say, and the settings still show", async () => {
            mocks.getBotToolSettings.mockResolvedValue(settings);
            mocks.getAllowedMore.mockRejectedValue(new Error("down"));
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            await mountApprovals();
            expect(byTestId("bot-tools-allowed-more")).toBeNull();
            expect(picked("After at most")).toBe("8 hours");
        });
    });
});
