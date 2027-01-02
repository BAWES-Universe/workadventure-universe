/**
 * The check of a message sent mid-reply costs a small call on the bot's key. It is in usage with that cost, and it is never one of
 * anyone's replies. What the model is asked is unchanged (his classifier, game #315).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
        callback({ end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) })
    ),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
}));
vi.mock("@sentry/core", () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock("../ai/PostHogClient", () => ({
    captureAiGeneration: vi.fn(),
    captureAiTrace: vi.fn(),
    flushPostHog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../ai/encryption", () => ({ decryptApiKey: vi.fn(() => "decrypted-key") }));
const mockGenerateStream = vi.fn();
const mockGetOrCreateProvider = vi.fn();
const mockSupportsVision = vi.fn(() => false);
vi.mock("../ai/AIProviderRegistry", () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
        getOrCreateProvider: mockGetOrCreateProvider,
        supportsVision: mockSupportsVision,
    })),
}));
vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));

const provider = (over: Record<string, unknown> = {}) => ({
    providerId: "deepseek-flash",
    name: "DeepSeek V4 Flash",
    type: "openai",
    enabled: true,
    endpoint: "https://api.deepseek.com",
    apiKeyEncrypted: "iv:tag:data",
    model: "deepseek-v4-flash",
    temperature: 0.7,
    maxTokens: 512,
    supportsStreaming: true,
    supportsVision: null,
    visionModel: null,
    defaultVision: false,
    settings: {},
    ...over,
});

function buildMocks() {
    const admin: any = {
        getAIProviderCredentials: vi.fn().mockResolvedValue(provider()),
        getBotAiCredentials: vi.fn(),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
    };
    const memory: any = { getMemory: vi.fn(() => ({ userUuid: "test-uuid" })), appendVisionDescription: vi.fn(), getPendingMediaNotice: vi.fn(() => "") };
    return { admin, memory };
}

describe("the check of a message sent mid-reply (quickClassify)", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGetOrCreateProvider.mockReset();
        AIService = (await import("../ai/AIService")).AIService;
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.resetModules();
    });

    const setUp = (generate: (...args: any[]) => Promise<unknown>) => {
        const { admin, memory } = buildMocks();
        mockGetOrCreateProvider.mockReturnValue({ generate });
        return { admin, service: new AIService(memory, admin, "http://admin.local") };
    };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const said = { content: '{"action":"update","message":"Sure."}', tokensUsed: 90, usage: { promptTokens: 80, completionTokens: 10 }, latency: 30 };

    it("is one usage row with what it cost, for who sent it, and never a reply (marked a greeting, which no limit counts)", async () => {
        const generate = vi.fn().mockResolvedValue(said);
        const { admin, service } = setUp(generate);
        expect(await service.quickClassify("deepseek-flash", "plan dinner for 4", "make it 6", "bot-1", "test-uuid", { playerId: 42, channel: "world" })).toEqual({
            action: "update",
            message: "Sure.",
        });
        await settle();
        expect(generate).toHaveBeenCalledTimes(1);
        expect(admin.trackAIUsage).toHaveBeenCalledTimes(1);
        expect(admin.trackAIUsage.mock.calls[0][0]).toMatchObject({
            botId: "bot-1",
            providerId: "deepseek-flash",
            channel: "nearby",
            userId: "test-uuid",
            greeting: true,
            midReplyCheck: true,
            tokensUsed: 90,
            promptTokens: 80,
            completionTokens: 10,
            error: false,
        });
    });

    it("changes nothing about what the model is asked: the task and the new message only, one call", async () => {
        const generate = vi.fn().mockResolvedValue(said);
        const { service } = setUp(generate);
        await service.quickClassify("deepseek-flash", "plan dinner for 4", "make it 6", "bot-1", "test-uuid", { playerId: 42, channel: "world" });
        const [system, prompt, , tools] = generate.mock.calls[0];
        expect(system).toBe("Classify the following message. Return JSON with action and message.");
        expect(prompt).toContain('Current task: "plan dinner for 4"');
        expect(prompt).toContain('New message: "make it 6"');
        expect(tools).toBeUndefined();
    });

    it("that fails is recorded as failed, and the message waits", async () => {
        const { admin, service } = setUp(vi.fn().mockRejectedValue(new Error("down")));
        expect(await service.quickClassify("deepseek-flash", "task", "new", "bot-1")).toEqual({ action: "queue", message: "" });
        await settle();
        expect(admin.trackAIUsage.mock.calls[0][0]).toMatchObject({ error: true, greeting: true, midReplyCheck: true });
    });

    it("cut off at its deadline is still recorded, estimated from what was sent", async () => {
        vi.useFakeTimers();
        const generate = vi.fn(
            (_system: string, _prompt: string, _config: unknown, _tools: unknown, signal: AbortSignal) =>
                new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
        );
        const { admin, service } = setUp(generate);
        const result = service.quickClassify("deepseek-flash", "task", "new", "bot-1");
        await vi.advanceTimersByTimeAsync(3_100);
        expect(await result).toEqual({ action: "queue", message: "" });
        expect(admin.trackAIUsage).toHaveBeenCalledTimes(1);
        const row = admin.trackAIUsage.mock.calls[0][0];
        expect(row).toMatchObject({ error: true, midReplyCheck: true, greeting: true });
        expect(row.price.inputTokens).toBeGreaterThan(0);
    });

    it("that never reached a model (no key) is not recorded", async () => {
        const { admin, service } = setUp(vi.fn());
        admin.getAIProviderCredentials.mockRejectedValue(new Error("no key"));
        expect(await service.quickClassify("deepseek-flash", "task", "new", "bot-1")).toEqual({ action: "queue", message: "" });
        await settle();
        expect(admin.trackAIUsage).not.toHaveBeenCalled();
    });
});
