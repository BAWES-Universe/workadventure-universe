import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({
    isInitialized: vi.fn(() => true),
    getBotMcpServers: vi.fn(),
    getMcpServerTools: vi.fn(),
    updateBotMcpServer: vi.fn(),
    getBotToolSettings: vi.fn(),
    getAllowedMore: vi.fn(),
}));

vi.mock("../services/BotApiService", () => ({ botApiService: mocks }));
vi.mock("../services/reconnectServer", () => ({ reconnectBotServer: vi.fn() }));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { botToolsStore } from "../stores/BotToolsStore";
import BotMcpServersEditor from "./BotMcpServersEditor.svelte";

const OLD = "https://mcp.example.com/mcp";
const server = {
    id: "s1",
    name: "Example",
    serverUrl: OLD,
    authType: "none",
    headers: { "X-Tenant": "one" },
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
};

describe("editing a server's address when it has extra headers", () => {
    let target: HTMLElement;
    let destroy: () => void = () => undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    beforeEach(async () => {
        vi.clearAllMocks();
        botToolsStore.set(undefined);
        mocks.getBotMcpServers.mockResolvedValue([server]);
        mocks.getMcpServerTools.mockResolvedValue({ serverId: "s1", state: "confirmed", tools: [] });
        mocks.updateBotMcpServer.mockResolvedValue(server);
        target = document.createElement("div");
        document.body.append(target);
        const component = new BotMcpServersEditor({ target, props: { botId: "b1", onlyServerId: "s1" } });
        destroy = () => component.$destroy();
        await settle();
        press("Edit server");
        await settle();
    });

    afterEach(() => {
        destroy();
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
    const press = (label: string) =>
        [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)?.click();
    const input = (value: string) =>
        [...document.body.querySelectorAll("input")].find((i) => i.value === value) as HTMLInputElement;
    const type = (element: HTMLInputElement, value: string) => {
        element.value = value;
        element.dispatchEvent(new Event("input"));
    };
    const save = async () => {
        press("Update Server");
        await settle();
    };
    const sent = () => mocks.updateBotMcpServer.mock.calls[0]?.[2];

    it("empties the saved values and asks for them again before sending them to a new address", async () => {
        type(input(OLD), "https://other.example.com/mcp");
        await save();
        expect(mocks.updateBotMcpServer).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain("The address changed, so enter the extra headers again");
        expect(input("one")).toBeUndefined();
        await save();
        expect(mocks.updateBotMcpServer).not.toHaveBeenCalled();
        // The same value typed again is the person's own choice
        type(input(""), "one");
        await save();
        expect(sent()).toMatchObject({
            serverUrl: "https://other.example.com/mcp",
            headers: { "X-Tenant": "one" },
        });
    });

    it("brings the saved values back when the address goes back", async () => {
        type(input(OLD), "https://other.example.com/mcp");
        await save();
        type(input("https://other.example.com/mcp"), OLD);
        await save();
        expect(sent()).toMatchObject({ serverUrl: OLD, headers: { "X-Tenant": "one" } });
    });

    it("keeps the headers as they are when the address stays", async () => {
        await save();
        expect(sent()).toMatchObject({ headers: { "X-Tenant": "one" } });
    });
});
