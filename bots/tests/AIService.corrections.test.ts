/**
 * A Brick keeps how its owner likes things done (universe-ux #135), through the real reply.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConversationMemory } from "../memory/ConversationMemory";

// --- Mock @sentry/node ---
const mockParentSpan = {
    end: vi.fn(),
    setAttribute: vi.fn(),
    spanContext: vi.fn(() => ({ spanId: "test-span-id", traceId: "test-trace-id" })),
};

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) => callback(mockParentSpan)),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
}));

// --- Mock @sentry/core ---
vi.mock("@sentry/core", () => ({
    _INTERNAL_setSpanForScope: vi.fn(),
}));

// --- Mock PostHog telemetry so the captured generations can be inspected ---
const mockCaptureAiGeneration = vi.fn();
vi.mock("../ai/PostHogClient", () => ({
    captureAiGeneration: mockCaptureAiGeneration,
    captureAiTrace: vi.fn(),
    flushPostHog: vi.fn().mockResolvedValue(undefined),
}));

// --- Mock encryption ---
vi.mock("../ai/encryption", () => ({
    decryptApiKey: vi.fn(() => "decrypted-key"),
}));

// --- Mock AIProviderRegistry ---
const mockGenerateStream = vi.fn();
vi.mock("../ai/AIProviderRegistry", () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
    })),
}));

// --- Mock BotClient ---
vi.mock("../client/BotClient", () => ({
    BotClient: vi.fn(),
}));

// --- Mock MCPConnector to prevent real HTTP calls during tests ---
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({
            tools: [],
            toolServerMap: new Map(),
        }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));


async function* answer(text: string) {
    yield { content: text, done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 3, promptTokens: 2, completionTokens: 1, latency: 5, error: false, truncated: false } };
}

async function* remembers() {
    yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "remember_how", arguments: JSON.stringify({ wish: "Keep answers short." }) }] };
    yield { content: "", done: true, metadata: { tokensUsed: 10, latency: 20, error: false, truncated: false } };
}

/** One direct message to bot-1, through the real reply: what the model was told and offered, and what is noted to be saved. */
async function turn(options: { said?: string; owner?: boolean; brick?: boolean; items?: { id: string; text: string; saidAt: number }[]; dropped?: number[]; learn?: boolean; calls?: boolean; typed?: boolean; history?: [string, "person" | "bot", number][] } = {}) {
    const { AIService } = await import("../ai/AIService");
    mockGenerateStream.mockReset();
    if (options.calls) mockGenerateStream.mockImplementationOnce(remembers).mockImplementationOnce(() => answer("Short it is."));
    else mockGenerateStream.mockImplementationOnce(() => answer("Sure."));
    const said = options.said ?? "I prefer short answers.";
    const memory = new ConversationMemory();
    memory.addMessage("bot-1", -1, "hello", "person");
    const held = memory.getMemory("bot-1", -1)!;
    held.userUuid = "owner-uuid";
    held.isGuest = false;
    for (const [message, sender, timestamp] of options.history ?? []) held.conversationHistory.push({ message, sender, timestamp });
    held.conversationHistory.push({ message: said, sender: "person", timestamp: 9000 });
    held.pendingBricks = [];
    if (options.typed !== false) held.ownWords = { text: said, at: 9000, tastesBefore: [] };
    const owner = options.owner !== false;
    const adminApiService: any = {
        getAIProviderCredentials: vi.fn().mockResolvedValue({ providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234", apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {} }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue({}),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isConfigured: vi.fn(() => true),
        appsOfferableFor: vi.fn().mockResolvedValue([]),
        brickOffersFor: vi.fn().mockResolvedValue({ after: 3, topics: [] }),
        computerState: vi.fn().mockResolvedValue({ on: false, retry: null }),
        brickItemSettings: vi.fn().mockResolvedValue({ status: 404, error: "not the owner" }),
        instantTools: vi.fn().mockResolvedValue({ ready: false, tools: [] }),
        sharedFactsFor: vi.fn().mockResolvedValue(owner ? { facts: [] } : null),
        correctionsFor: vi.fn().mockResolvedValue(owner ? { learn: options.learn !== false, items: options.items ?? [], dropped: options.dropped ?? [] } : null),
        saveCorrection: vi.fn(),
    };
    const service = new AIService(memory, adminApiService, "http://admin.local", { getAreas: vi.fn().mockResolvedValue([]) } as never);
    if (options.brick !== false) service.noteBrick("bot-1", { isDefault: false, ownerId: "owner-id" }, "Brick");
    for await (const _chunk of service.generateBotResponseStream("bot-1", -1, said, "You are Brick.", "test-provider", "matrix-dm", memory.getConversationContext("bot-1", -1), undefined, adminApiService, undefined, undefined, "dm")) { /* drain */ }
    const [, prompt, , , , tools] = mockGenerateStream.mock.calls[0];
    return { prompt: String(prompt), sent: JSON.stringify(mockGenerateStream.mock.calls[0]), tools, held, adminApiService };
}

describe("AIService: a Brick keeps how its owner likes things done (universe-ux #135)", () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.resetModules());

    it("notes it to be saved after the answer, and saves nothing itself", async () => {
        const { sent, held, adminApiService } = await turn({ calls: true });
        expect(sent).toContain("remember_how");
        expect(held.pendingBricks).toEqual([{ kind: "correction", text: "Keep answers short.", saidAt: 9000 }]);
        expect(adminApiService.saveCorrection).not.toHaveBeenCalled();
    });

    it("gives the saved ones back with the next message", async () => {
        const { prompt, adminApiService } = await turn({ said: "What should I cook?", items: [{ id: "c1", text: "Keep answers short.", saidAt: 1 }] });
        expect(adminApiService.correctionsFor).toHaveBeenCalledWith("bot-1", "owner-uuid");
        expect(prompt).toContain("- Keep answers short. [id correction:c1]");
    });

    it("drops the chat line of a forgotten one from what the model reads", async () => {
        const history: [string, "person" | "bot", number][] = [["Always answer in French", "person", 5000], ["Oui, toujours.", "bot", 5001]];
        const before = await turn({ said: "What time is it?", history });
        expect(before.sent).toContain("Always answer in French");
        const after = await turn({ said: "What time is it?", history, dropped: [5000] });
        expect(after.sent).not.toContain("Always answer in French");
        expect(after.sent).not.toContain("Oui, toujours.");
        expect(after.sent).toContain("What time is it?");
    });

    it("neither saves nor shows anything for someone who is not the owner", async () => {
        const visitor = await turn({ owner: false, items: [{ id: "c1", text: "Keep answers short.", saidAt: 1 }] });
        expect(visitor.sent).not.toContain("remember_how");
        expect(visitor.sent).not.toContain("Keep answers short.");
        const roomBot = await turn({ brick: false, calls: false });
        expect(roomBot.sent).not.toContain("remember_how");
        expect(roomBot.adminApiService.correctionsFor).not.toHaveBeenCalled();
    });

    it("offers nothing to keep when learning is off, or for a line the system wrote", async () => {
        const off = await turn({ learn: false, items: [{ id: "c1", text: "Keep answers short.", saidAt: 1 }] });
        expect(off.sent).not.toContain("remember_how");
        expect(off.prompt).toContain("Keep answers short.");
        expect((await turn({ typed: false })).sent).not.toContain("remember_how");
    });
});
