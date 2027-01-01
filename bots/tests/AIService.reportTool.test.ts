import { afterEach, describe, expect, it, vi } from "vitest";
import { AIService } from "../ai/AIService";
import { MCPConnector } from "../mcp/MCPConnector";
import { REPORT_TOOL, newReportTurn } from "../ai/ReportTools";
import { describeStep, resultOf } from "../ai/ToolSteps";
import { openToolGate } from "./helpers/openToolGate";

vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

/** "Send to the Universe team" (mock "Brick reports inbox"): every Brick has it in its direct messages where Orbit is there, and it runs with what the chat knows. */
describe("the note to the Universe team in a Brick's replies", () => {
    const names = async (service: AIService, admin: unknown, channel: "world" | "dm") =>
        (await service["buildTools"]("b1", undefined, admin as never, channel)).tools.map((tool: { function: { name: string } }) => tool.function.name);

    it("is offered to a Brick in its direct messages when Orbit is set up; never on the map, to a room bot, or without Orbit", async () => {
        vi.spyOn(MCPConnector, "discoverToolsWithMapping").mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
        const service = openToolGate(new AIService(null!, null!, ""));
        // A room bot (no Brick) never has it
        expect(await names(service, { isConfigured: () => true }, "dm")).not.toContain(REPORT_TOOL);
        service.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
        expect(await names(service, { isConfigured: () => true }, "dm")).toContain(REPORT_TOOL);
        expect(await names(service, { isConfigured: () => true }, "world")).not.toContain(REPORT_TOOL);
        expect(await names(service, { isConfigured: () => false }, "dm")).not.toContain(REPORT_TOOL);
        expect(await names(service, undefined, "dm")).not.toContain(REPORT_TOOL);
    });

    it("runs for anyone in the chat, with the person counted, nothing they wrote sent, and the line waiting with the reply", async () => {
        const service = openToolGate(new AIService(null!, null!, ""));
        const memory = {
            userUuid: "uuid-alice",
            isGuest: false,
            playerName: "Alice",
            conversationHistory: [{ message: "Why can't you add links to my listings page", sender: "person", timestamp: 1 }],
            pendingBricks: [] as unknown[],
        };
        (service as unknown as { conversationMemory: unknown }).conversationMemory = { getMemory: () => memory };
        const sendBrickReport = vi.fn(async () => ({
            sent: true,
            id: "n1",
            takeBackKey: "k1",
            note: { kind: "problem", area: "pages", effect: "stopped", title: "Failed: Pages", operation: "none", failure: "failed", retried: false },
        }));
        const admin = { isConfigured: () => true, sendBrickReport };
        const call = (channel: "world" | "dm") => service["executeToolCalls"](
            [{ id: "1", name: REPORT_TOOL, arguments: JSON.stringify({ kind: "problem", area: "pages", effect: "stopped", title: "Why can't you add links to my listings page" }) }],
            undefined,
            admin as never,
            new Map(),
            undefined,
            undefined,
            "b1",
            7,
            undefined,
            null,
            false,
            "own-key",
            undefined,
            undefined,
            false,
            true,
            false,
            undefined,
            channel
        );
        // Not a Brick, or not its direct message: nothing is sent, whatever the model asks for
        expect((await call("dm"))[0].result).toMatchObject({ error: expect.any(String) });
        service.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
        expect((await call("world"))[0].result).toMatchObject({ error: expect.any(String) });
        expect(sendBrickReport).not.toHaveBeenCalled();
        const [result] = await call("dm");
        expect(result.result).toMatchObject({ sent: true });
        expect(sendBrickReport).toHaveBeenCalledWith(expect.objectContaining({ botId: "b1", personKey: "person:uuid-alice", context: expect.objectContaining({ ownKey: true }) }));
        expect(memory.pendingBricks).toEqual([expect.objectContaining({ kind: "report", id: "n1", key: "k1", title: "Failed: Pages" })]);
        // Product-only: nothing the person wrote (or the model wrote into the call) goes to Orbit
        expect(JSON.stringify(sendBrickReport.mock.calls)).not.toContain("listings");
    });

    it("asks Orbit which Apps the Brick may use (to name the App a note is about) only for a signed-in person in their own Brick's chat, never for a guest (8 Dec)", async () => {
        const run = async (isGuest: boolean) => {
            const service = openToolGate(new AIService(null!, null!, ""));
            (service as unknown as { conversationMemory: unknown }).conversationMemory = {
                getMemory: () => ({ userUuid: "uuid-alice", isGuest, playerName: "Alice", conversationHistory: [], pendingBricks: [] }),
            };
            service.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
            const appsOfferableFor = vi.fn(async () => [{ key: "linear", name: "Linear", blurb: "", kind: "listed", connectionId: null, connected: true, usable: false }]);
            const sendBrickReport = vi.fn(async () => ({
                sent: true,
                id: "n1",
                takeBackKey: "k1",
                note: { kind: "problem", area: "apps", effect: "stopped", title: "Not allowed: Linear App", operation: "app:linear", failure: "not_allowed", retried: false },
            }));
            const admin = { isConfigured: () => true, sendBrickReport, appsOfferableFor };
            await service["executeToolCalls"](
                [{ id: "1", name: REPORT_TOOL, arguments: JSON.stringify({ kind: "problem", area: "apps", effect: "stopped", app: "linear" }) }],
                undefined, admin as never, new Map(), undefined, undefined, "b1", 7, undefined, null, false, "own-key", undefined, undefined, false, true, false, undefined, "dm"
            );
            return { appsOfferableFor, sendBrickReport };
        };
        const owner = await run(false);
        expect(owner.appsOfferableFor).toHaveBeenCalledWith("b1", "uuid-alice");
        expect(owner.sendBrickReport).toHaveBeenCalledWith(expect.objectContaining({ operation: "app:linear", failure: "not_allowed", area: "apps" }));
        // Someone who is not the owner of a Brick that stands in a room is never asked for the owner's Apps either
        const strangerService = openToolGate(new AIService(null!, null!, ""));
        (strangerService as unknown as { conversationMemory: unknown }).conversationMemory = {
            getMemory: () => ({ userUuid: "uuid-bob", isGuest: false, playerName: "Bob", conversationHistory: [], pendingBricks: [] }),
        };
        strangerService.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
        strangerService.noteRoomBrick("b1", { ownerUuid: "uuid-alice", ownerName: "Alice", roomUrl: "https://play.example/_/a/b.json" });
        const strangerApps = vi.fn(async () => []);
        const strangerSend = vi.fn(async () => ({ sent: false, reason: "refused" }));
        await strangerService["executeToolCalls"](
            [{ id: "1", name: REPORT_TOOL, arguments: JSON.stringify({ kind: "problem", area: "apps", effect: "stopped", app: "linear" }) }],
            undefined, { isConfigured: () => true, sendBrickReport: strangerSend, appsOfferableFor: strangerApps } as never,
            new Map(), undefined, undefined, "b1", 7, undefined, null, false, "own-key", undefined, undefined, false, true, false, undefined, "dm"
        );
        expect(strangerApps).not.toHaveBeenCalled();
        expect(strangerSend).toHaveBeenCalled();
        // Nor is someone else in the direct messages of a Brick that stands in no room
        const visitorApps = vi.fn(async () => []);
        const visitorService = openToolGate(new AIService(null!, null!, ""));
        (visitorService as unknown as { conversationMemory: unknown }).conversationMemory = {
            getMemory: () => ({ userUuid: "uuid-bob", isGuest: false, playerName: "Bob", conversationHistory: [], pendingBricks: [] }),
        };
        visitorService.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
        await visitorService["executeToolCalls"](
            [{ id: "1", name: REPORT_TOOL, arguments: JSON.stringify({ kind: "problem", area: "apps", effect: "stopped", app: "linear" }) }],
            undefined, { isConfigured: () => true, sendBrickReport: vi.fn(async () => ({ sent: false, reason: "refused" })), appsOfferableFor: visitorApps } as never,
            new Map(), undefined, undefined, "b1", 7, undefined, null, false, "own-key", undefined, undefined, false, true, false, undefined, "dm"
        );
        expect(visitorApps).not.toHaveBeenCalled();
        const guest = await run(true);
        expect(guest.appsOfferableFor).not.toHaveBeenCalled();
        expect(guest.sendBrickReport).toHaveBeenCalledWith(expect.objectContaining({ operation: "none", failure: "failed" }));
    });

    it("a note in the same round as the step it is about waits for that step, and the step is recorded once", async () => {
        const service = openToolGate(new AIService(null!, null!, ""));
        (service as unknown as { conversationMemory: unknown }).conversationMemory = {
            getMemory: () => ({ userUuid: "uuid-alice", isGuest: false, playerName: "Alice", conversationHistory: [], pendingBricks: [] }),
        };
        service.noteBrick("b1", { isDefault: false, ownerId: "owner-1", ownerUuid: "uuid-alice" });
        const sendBrickReport = vi.fn(async () => ({
            sent: true,
            id: "n1",
            takeBackKey: "k1",
            note: { kind: "problem", area: "pages", effect: "stopped", title: "Failed: Pages", operation: "read_page", failure: "failed", retried: false },
        }));
        const admin = { isConfigured: () => true, sendBrickReport };
        const turn = newReportTurn("$event-1");
        const results = await service["executeToolCalls"](
            [
                { id: "1", name: REPORT_TOOL, arguments: JSON.stringify({ kind: "problem", area: "pages", effect: "stopped" }) },
                { id: "2", name: "read_page", arguments: "{}" },
            ],
            undefined,
            admin as never,
            new Map(),
            undefined,
            undefined,
            "b1",
            7,
            undefined,
            null,
            false,
            "own-key",
            undefined,
            undefined,
            false,
            true,
            false,
            undefined,
            "dm",
            undefined,
            turn,
            { apps: new Map(), offered: new Set(["read_page", REPORT_TOOL]) }
        );
        expect(results.map((r: { id: string }) => r.id)).toEqual(["1", "2"]);
        expect(turn.steps).toEqual([expect.objectContaining({ name: "read_page", operation: "read_page" })]);
        expect(sendBrickReport).toHaveBeenCalledWith(expect.objectContaining({ operation: "read_page", failure: turn.steps[0].failure }));
    });

    it("never shows a note that did not go as sent", () => {
        expect(resultOf("1", { sent: false, note: "You sent enough notes today. Do not say it was sent; carry on helping." })).toEqual({ id: "1", ok: false, note: "Not sent" });
        expect(resultOf("1", { sent: false, uncertain: true, note: "Could not confirm the note reached the Universe team." })).toEqual({ id: "1", ok: false, unknown: true, note: "Not confirmed" });
        expect(resultOf("1", { sent: false, error: "Say what kind of note it is" })).toMatchObject({ id: "1", ok: false });
        expect(resultOf("1", { sent: true, title: "Links in pages" })).toEqual({ id: "1", ok: true });
    });

    it("shows as a step with no words from the call", () => {
        const step = describeStep({ id: "1", name: REPORT_TOOL, arguments: { title: "Links in pages", words: "Alice's words" } });
        expect(step).toMatchObject({ doing: "Sending to the Universe team", done: "Sent to the Universe team" });
        expect(JSON.stringify(step)).not.toMatch(/Links in pages|Alice/);
    });
});
