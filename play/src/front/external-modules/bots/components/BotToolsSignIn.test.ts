import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
    isInitialized: vi.fn(() => true),
    getBotMcpServers: vi.fn(),
    getMcpServerTools: vi.fn(),
    updateBotMcpServer: vi.fn(),
    replaceBotMcpServerKey: vi.fn(),
    testBotMcpServer: vi.fn(),
    refreshMcpServerTools: vi.fn(),
    moveMcpTool: vi.fn(),
    confirmMcpTools: vi.fn(),
    saveMcpServerSettings: vi.fn(),
    getBotToolSettings: vi.fn(),
    saveBotToolSettings: vi.fn(),
    getAllowedMore: vi.fn(),
    endAllowedMore: vi.fn(),
}));
const reconnect = vi.hoisted(() => ({ reconnectBotServer: vi.fn() }));

vi.mock("../services/BotApiService", () => ({ botApiService: mocks }));
vi.mock("../services/reconnectServer", () => reconnect);

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import type { BotData } from "../types";
import { botToolsStore } from "../stores/BotToolsStore";
import BotToolsServerScreen from "./BotToolsServerScreen.svelte";

const bot = { id: "b1", name: "Tavily Researcher" } as unknown as BotData;
// Today, so the times read as a clock time and not as a weekday and a time (that is for an earlier day)
const today = (hour: number, minute: number) => new Date(new Date().setHours(hour, minute, 0, 0)).toISOString();
const LOST_AT = today(9, 54);

const server = (over: Record<string, unknown> = {}) => ({
    id: "s1",
    name: "Tavily",
    serverUrl: "https://mcp.tavily.com/mcp",
    authType: "oauth",
    oauthConnected: true,
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
    lastTestResult: { success: true, toolCount: 4, toolNames: [], error: null },
    ...over,
});

describe("a tool server the bot server found with a lost sign-in (#1819)", () => {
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
        mocks.getMcpServerTools.mockResolvedValue({
            serverId: "s1",
            state: "confirmed",
            policyRevision: 1,
            settings: {
                looksUp: "rightAway",
                makesNew: "rightAway",
                changesThings: "asksFirst",
                deletesOrSends: "asksFirst",
            },
            tools: [],
            truncated: false,
            totalSeen: null,
        });
        mocks.testBotMcpServer.mockResolvedValue({ success: true, toolCount: 4, toolNames: [] });
        mocks.refreshMcpServerTools.mockResolvedValue({ saved: "saved" });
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
    const head = () => (byTestId("bot-tools-server-head")?.textContent ?? "").replace(/\s+/g, " ").trim();

    async function mountServer() {
        const component = new BotToolsServerScreen({
            target,
            props: { bot, serverId: "s1", onOpenHeading: vi.fn(), onGone: vi.fn() },
        });
        destroy = () => component.$destroy();
        await settle();
    }

    it("says Sign-in expired with the time, with no Test needed, and offers Reconnect for a sign-in", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ signInLostAt: LOST_AT })]);
        await mountServer();
        expect(head()).toMatch(/Sign-in expired at \d{1,2}:\d{2}/);
        expect(head()).toContain(
            "Until it's reconnected, Tavily Researcher answers without Tavily and tells people who ask for it"
        );
        expect(byTestId("bot-reconnect")?.textContent).toContain("Reconnect Tavily");
        expect(head()).toContain("Sign in with the Tavily account Tavily Researcher should use.");
    });

    it("opens the provider's window from Reconnect, then reads the page again and checks the tools", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ signInLostAt: LOST_AT })]);
        reconnect.reconnectBotServer.mockResolvedValue("done");
        await mountServer();
        mocks.getBotMcpServers.mockResolvedValue([server({ reconnectedAt: today(10, 20) })]);
        byTestId("bot-reconnect")?.click();
        await settle();
        expect(reconnect.reconnectBotServer).toHaveBeenCalledWith("b1", "s1");
        expect(mocks.testBotMcpServer).toHaveBeenCalledWith("b1", "s1");
        expect(mocks.refreshMcpServerTools).toHaveBeenCalledWith("b1", "s1");
        expect(byTestId("bot-test-problem")).toBeNull();
        expect(byTestId("bot-reconnect")).toBeNull();
        expect(head()).toMatch(/Connected · it can do 4 things · reconnected at \d{1,2}:\d{2}/);
    });

    it("says so when the browser blocked the window, and stays on Reconnect", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ signInLostAt: LOST_AT })]);
        reconnect.reconnectBotServer.mockResolvedValue("blocked");
        await mountServer();
        byTestId("bot-reconnect")?.click();
        await settle();
        expect(head()).toContain(
            "Couldn't open the sign-in window. Allow pop-ups for this site, or try again in a moment."
        );
        expect(byTestId("bot-reconnect")).not.toBeNull();
        expect(mocks.testBotMcpServer).not.toHaveBeenCalled();
    });

    it("uses Arabic for the refused key and its replacement form", async () => {
        loadLocale("ar-SA");
        setLocale("ar-SA");
        try {
            mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", signInLostAt: LOST_AT })]);
            await mountServer();
            expect(head()).toContain("رُفض المفتاح");
            expect(head()).toContain("مفتاح API جديد من");
            expect(byTestId("bot-save-key")?.textContent).toContain("حفظ وتحقّق");
            expect(byTestId("bot-test-server")?.textContent).toContain("اختبار");
        } finally {
            setLocale("en-US");
        }
    });

    it.each([
        ["accepted", "Working · it can do 4 things"],
        ["unchecked", "Actions available · Key not checked"],
    ])("checks a replacement once and shows its %s result until an explicit Test", async (check, line) => {
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", signInLostAt: LOST_AT })]);
        mocks.replaceBotMcpServerKey.mockResolvedValue({ saved: true, success: true, check });
        await mountServer();
        expect(head()).toContain("New API key from Tavily");
        expect(byTestId("bot-reconnect")).toBeNull();
        const save = byTestId("bot-save-key") as HTMLButtonElement;
        expect(save.disabled).toBe(true);
        const field = target.querySelector<HTMLInputElement>("#mcp-newkey")!;
        field.value = "  tvly-new  ";
        field.dispatchEvent(new Event("input"));
        await settle();
        mocks.getBotMcpServers.mockResolvedValue([
            server({ authType: "api-key", lastTestResult: { success: true, toolCount: 4, check } }),
        ]);
        save.click();
        await settle();
        expect(mocks.replaceBotMcpServerKey).toHaveBeenCalledWith("b1", "s1", "tvly-new");
        expect(mocks.replaceBotMcpServerKey).toHaveBeenCalledTimes(1);
        expect(mocks.testBotMcpServer).not.toHaveBeenCalled();
        expect(mocks.refreshMcpServerTools).toHaveBeenCalledTimes(1);
        expect(mocks.refreshMcpServerTools).toHaveBeenCalledWith("b1", "s1");
        expect(head()).toContain(line);
        expect(byTestId("bot-test-problem")).toBeNull();
        expect(byTestId("bot-save-key")).toBeNull();

        byTestId("bot-test-server")?.click();
        await settle();
        expect(mocks.testBotMcpServer).toHaveBeenCalledTimes(1);
        expect(mocks.testBotMcpServer).toHaveBeenCalledWith("b1", "s1");
        expect(mocks.refreshMcpServerTools).toHaveBeenCalledTimes(2);
        expect(mocks.replaceBotMcpServerKey).toHaveBeenCalledTimes(1);
    });

    it("leaves a saved key unverified when the App did not answer, without a second request to the App", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "bearer", signInLostAt: LOST_AT })]);
        mocks.replaceBotMcpServerKey.mockResolvedValue({ saved: true, success: false });
        await mountServer();
        const field = target.querySelector<HTMLInputElement>("#mcp-newkey")!;
        field.value = "new-token";
        field.dispatchEvent(new Event("input"));
        await settle();
        mocks.getBotMcpServers.mockResolvedValue([
            server({ authType: "bearer", noAnswerAt: LOST_AT, lastTestResult: { success: false } }),
        ]);
        byTestId("bot-save-key")?.click();
        await settle();
        expect(mocks.replaceBotMcpServerKey).toHaveBeenCalledTimes(1);
        expect(mocks.testBotMcpServer).not.toHaveBeenCalled();
        expect(mocks.refreshMcpServerTools).not.toHaveBeenCalled();
        expect(head()).toContain("Didn't answer");
        expect(head()).not.toMatch(/Working|rejected|Key refused/);
        expect(byTestId("bot-save-key")).toBeNull();
    });

    it("says the key was refused, never that a sign-in expired, and keeps the old key when the new one is refused too", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", signInLostAt: LOST_AT })]);
        mocks.replaceBotMcpServerKey.mockResolvedValue({ saved: false, success: false, check: "refused" });
        await mountServer();
        expect(head()).toMatch(/Key refused at \d{1,2}:\d{2}/);
        expect(head()).not.toContain("Sign-in");
        expect(head()).not.toContain("Connected");
        const field = target.querySelector<HTMLInputElement>("#mcp-newkey")!;
        field.value = "wrong";
        field.dispatchEvent(new Event("input"));
        await settle();
        (byTestId("bot-save-key") as HTMLButtonElement).click();
        await settle();
        expect(head()).toContain("Tavily rejected the new key. Your previous key is still saved.");
        expect(mocks.replaceBotMcpServerKey).toHaveBeenCalledTimes(1);
        expect(mocks.updateBotMcpServer).not.toHaveBeenCalled();
        expect(mocks.refreshMcpServerTools).not.toHaveBeenCalled();
        expect(byTestId("bot-save-key")).not.toBeNull();
        expect(mocks.testBotMcpServer).not.toHaveBeenCalled();
    });

    it("says an extra header was rejected, never that a sign-in expired, and where to change it", async () => {
        mocks.getBotMcpServers.mockResolvedValue([
            server({ authType: "none", hasHeaders: true, signInLostAt: LOST_AT }),
        ]);
        await mountServer();
        expect(head()).toContain("Extra header rejected at");
        expect(head()).toContain("Tavily rejected an extra header. Tap Edit server to change it.");
        expect(head()).not.toContain("Sign-in expired");
        expect(head()).not.toContain("asks for a sign-in");
    });

    it.each(["api-key", "bearer", "oauth"])(
        "speaks of the extra header, not the key or sign-in, when one goes in its place (%s)",
        async (authType) => {
            mocks.getBotMcpServers.mockResolvedValue([
                server({ authType, hasHeaders: true, headerStandsIn: true, signInLostAt: LOST_AT }),
            ]);
            await mountServer();
            expect(head()).toContain("Extra header rejected at");
            expect(head()).toContain("Tavily rejected an extra header. Tap Edit server to change it.");
            expect(target.textContent).not.toMatch(/Key refused|Sign-in expired|Replace key/);
            expect(byTestId("bot-reconnect")).toBeNull();
            expect(byTestId("bot-save-key")).toBeNull();
        }
    );

    it.each(["oauth", "api-key"])(
        "tells a borrower to ask whoever shared the app, with no way offered to change or sign in (%s)",
        async (authType) => {
            mocks.getBotMcpServers.mockResolvedValue([
                server({ authType, connectionId: "c1", borrowed: true, signInLostAt: LOST_AT }),
            ]);
            await mountServer();
            expect(head()).toContain(
                "Tavily needs to be reconnected. Ask the person who shared it with you to reconnect it in Apps."
            );
            expect(byTestId("bot-reconnect")).toBeNull();
            expect(byTestId("bot-test-server")).toBeNull();
            expect(target.textContent).not.toContain("Edit server");
            expect(target.textContent).not.toContain("Replace key");
        }
    );

    it("leaves Test out for a borrower, and every line that asks them to tap it", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", connectionId: "c1", borrowed: true })]);
        await mountServer();
        expect(byTestId("bot-test-server")).toBeNull();
        expect(target.textContent).not.toContain("Tap Test");
    });

    it("asks a borrower to ask the owner about a rejected extra header", async () => {
        mocks.getBotMcpServers.mockResolvedValue([
            server({ authType: "none", hasHeaders: true, connectionId: "c1", borrowed: true, signInLostAt: LOST_AT }),
        ]);
        await mountServer();
        expect(head()).toContain("Tavily rejected an extra header. Ask the owner to update the server settings.");
        expect(target.textContent).not.toContain("Edit server");
    });

    it("does not call a key app working from its list alone, and lets the key be replaced without removing it", async () => {
        const result = { success: true, toolCount: 4, toolNames: [], error: null, check: "unchecked" };
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", lastTestResult: result })]);
        await mountServer();
        expect(head()).toContain("Actions available · Key not checked");
        expect(head()).toContain("lists its actions without checking the key");
        expect(byTestId("bot-save-key")).toBeNull();
        byTestId("bot-replace-key")?.click();
        await settle();
        expect(byTestId("bot-save-key")).not.toBeNull();
    });

    it("calls a key app working once a real call was accepted", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ authType: "api-key", lastWorkedAt: LOST_AT })]);
        await mountServer();
        expect(head()).toContain("Working · it can do 4 things");
    });

    it("says a server that did not answer is not a sign-in: no Reconnect", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server({ noAnswerAt: LOST_AT })]);
        await mountServer();
        expect(head()).toMatch(/Didn't answer at \d{1,2}:\d{2}\D+· tried again when next used, after a few minutes/);
        expect(byTestId("bot-reconnect")).toBeNull();
        expect(byTestId("bot-save-key")).toBeNull();
    });

    it("shows a healthy server as before", async () => {
        mocks.getBotMcpServers.mockResolvedValue([server()]);
        await mountServer();
        expect(head()).toContain("Connected · it can do 4 things");
        expect(head()).not.toContain("Sign-in expired");
        expect(byTestId("bot-reconnect")).toBeNull();
    });
});
