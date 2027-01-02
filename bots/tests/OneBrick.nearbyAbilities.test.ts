/** Alone with your own Brick on the map, it does what it does in private chat, one ability at a time (abilities.ts). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";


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

async function* plainStream() {
    yield { content: "Hi.", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 3, promptTokens: 2, completionTokens: 1, latency: 1, error: false, truncated: false } };
}

const BRICK = "0b7c1d2e-1111-4222-8333-944455556666";

describe("one Brick everywhere: what it may do when you are alone with it on the map", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        AIService = (await import("../ai/AIService")).AIService;
    });

    afterEach(() => {
        vi.resetModules();
    });

    /** One reply on the map to what Sara wrote, or to the Brick's own greeting prompt; returns what the model was offered and told. */
    async function reply({ others = [] as string[] | null, said = true, brick = true, owner = true } = {}) {
        const admin: any = {
            isConfigured: () => true,
            brickItemSettings: vi.fn(async () =>
                owner ? { ok: true, timeZone: "Asia/Kuwait", workdays: [0, 1, 2, 3, 4], limits: { itemsPerPerson: 20, snooze: 60 } } : { ok: false, status: 404, error: "Brick not found" }
            ),
            getAIProviderCredentials: vi.fn().mockResolvedValue({
                providerId: "p", name: "B", type: "openai", enabled: true, endpoint: "https://api.deepseek.com/v1", apiKeyEncrypted: null,
                model: "deepseek-v4-flash", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
            }),
            trackAIUsage: vi.fn().mockResolvedValue(undefined),
            getRoomMetadata: vi.fn().mockResolvedValue(null),
            getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        };
        mockGenerateStream.mockImplementationOnce(plainStream);
        const botClient: any = {
            getRoomUrl: () => "http://play/_/r/m.json",
            holdSpeech: () => undefined,
            releaseSpeech: () => undefined,
            othersWith: () => others ?? undefined,
            getFullConfig: () => ({ name: "Brick", ...(brick ? { brick: { isDefault: false, ownerId: "owner-id" } } : {}) }),
        };
        const memory = {
            getMemory: vi.fn(() => ({ userUuid: "sara-uuid" })),
            getPendingMediaNotice: vi.fn(() => ""),
            getConversationContext: vi.fn(() => ""),
            leavesOut: vi.fn(() => false),
            forgetThings: vi.fn(),
        };
        const svc = new AIService(memory, admin, "http://admin.local");
        for await (const _ of svc.generateBotResponseStream(BRICK, 42, "remind me to call Mum at 9", "You are Brick.", "p", "space-1", "", botClient, admin, undefined, undefined, "world", undefined, undefined, undefined, false, said)) {
            /* drain */
        }
        const [, messages, , , tools] = mockGenerateStream.mock.calls[0];
        return { names: (tools ?? []).map((tool: any) => tool.function.name), told: JSON.stringify(mockGenerateStream.mock.calls[0]), messages };
    }

    it("sets reminders and says what it remembers, and says where the reminder will arrive", async () => {
        const { names, told } = await reply();
        expect(names).toEqual(expect.arrayContaining(["set_reminder", "my_tasks", "what_i_remember", "forget_memory"]));
        expect(told).toContain("in their private chat with you");
    });

    it.each([
        ["someone else is there", { others: ["omar-uuid"] }],
        ["it cannot tell who is there", { others: null }],
        ["it is the Brick greeting, not the person asking", { said: false }],
    ])("offers none of the person's own when %s", async (_why, when) => {
        const { names } = await reply(when);
        expect(names).not.toContain("set_reminder");
        expect(names).not.toContain("what_i_remember");
    });

    it("keeps no reminders for a room bot, or for anyone Orbit says is not the owner", async () => {
        expect((await reply({ brick: false })).names).not.toContain("set_reminder");
        expect((await reply({ owner: false })).names).not.toContain("set_reminder");
    });
});
