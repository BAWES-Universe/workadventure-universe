/**
 * A reply is asked about and reported under one id, so Orbit holds its place in the person's limits while it is being made
 * and counts it once. Orbit and the model are stand-ins.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const hoisted = vi.hoisted(() => ({
    span: { end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) },
    generateStream: vi.fn(),
    axios: { get: vi.fn(), post: vi.fn(), put: vi.fn(), isAxiosError: (e: any) => !!e?.isAxiosError },
}));

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) => callback(hoisted.span)),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
}));
vi.mock("@sentry/core", () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock("../ai/PostHogClient", () => ({ captureAiGeneration: vi.fn(), captureAiTrace: vi.fn(), flushPostHog: vi.fn(async () => {}) }));
vi.mock("../ai/encryption", () => ({ decryptApiKey: vi.fn(() => "decrypted-key") }));
vi.mock("../ai/AIProviderRegistry", () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({ generateStream: hoisted.generateStream })),
}));
vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));
vi.mock("axios", () => ({ default: hoisted.axios, ...hoisted.axios }));

async function* plainAnswer() {
    yield { content: "Hello there.", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 33, promptTokens: 30, completionTokens: 3, latency: 10, error: false, truncated: false } };
}

function adminApiMock() {
    return {
        getAIProviderCredentials: vi.fn().mockResolvedValue({
            providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234",
            apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
        }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isBotPrivate: vi.fn(async () => false),
    } as any;
}

async function harness(over: { allowance?: unknown; person?: Record<string, unknown> } = {}) {
    const { AIService } = await import("../ai/AIService");
    const adminApi = {
        ...adminApiMock(),
        checkReplyAllowance: vi.fn(async () => over.allowance ?? { allowed: true }),
        replyPlaces: vi.fn(async () => undefined),
    };
    const person: any = { userUuid: "wa-uuid-sara", isGuest: false, ...over.person };
    const memory: any = { getMemory: vi.fn(() => person), getPendingMediaNotice: vi.fn(() => "") };
    const service = new AIService(memory, adminApi, "http://admin.local");
    const reply = async (channel: "world" | "dm", isRetry = false, signal?: AbortSignal) => {
        const stream = service.generateBotResponseStream("bot-1", 42, "hi", "You are a bot.", "test-provider", "space-1", "", undefined, undefined, signal, undefined, channel, undefined, undefined, undefined, isRetry);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        return chunks;
    };
    const askedWith = () => adminApi.checkReplyAllowance.mock.calls.map((call: any[]) => call[1].replyId);
    const reportedWith = () => adminApi.trackAIUsage.mock.calls.map((call: any[]) => call[0].replyId);
    return { service, adminApi, person, reply, askedWith, reportedWith };
}

describe("AIService: a reply holds its place while it is being made", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.generateStream.mockReset().mockImplementation(plainAnswer);
    });
    afterEach(() => vi.resetModules());

    it("names a direct message's reply by its own message, in the question and in the usage", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        await h.reply("dm");
        expect(h.askedWith()).toEqual(["$event-1"]);
        expect(h.reportedWith()).toEqual(["$event-1"]);
        // Its report takes the place over: nothing is given back
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("gives each reply on the map an id of its own, and a reply written again keeps it without asking", async () => {
        const h = await harness();
        await h.reply("world");
        await h.reply("world", true);
        await h.reply("world");
        const [first, second] = h.askedWith();
        expect(h.askedWith()).toHaveLength(2);
        expect(first).toBeTruthy();
        expect(second).not.toBe(first);
        expect(h.reportedWith()).toEqual([first, first, second]);
    });

    it("gives the place back when a turn ends without reporting usage", async () => {
        const h = await harness({ person: { dmEventId: "$event-2" } });
        // A way out of the turn that reports nothing
        (h.service as any).trackUsage = vi.fn(async () => true);
        await h.reply("dm");
        expect(h.adminApi.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$event-2" }] }]]);
    });

    it("holds nothing for a reply that was turned down", async () => {
        const h = await harness({ allowance: { allowed: false, limit: "universe-ai", resetsAt: "2027-01-01T00:00:00Z", who: "member" }, person: { dmEventId: "$event-3" } });
        await h.reply("dm");
        expect(h.adminApi.trackAIUsage).not.toHaveBeenCalled();
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("leaves a greeting, and a greeting written again, without an id", async () => {
        const h = await harness({ person: { dmEventId: "$event-4" } });
        await h.reply("dm");
        for await (const _chunk of h.service.generateGreetingStream("bot-1", 42, "Say hello.", "You are a bot.", "test-provider", "space-1", "", undefined, undefined)) { /* drain */ }
        await h.reply("world", true);
        expect(h.askedWith()).toEqual(["$event-4"]);
        expect(h.reportedWith()).toEqual(["$event-4", undefined, undefined]);
    });
});
