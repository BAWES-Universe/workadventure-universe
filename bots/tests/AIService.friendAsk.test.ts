/**
 * Asking a friend's Brick: the tool is in a turn only when its own person's message was checked, and its call
 * only keeps the question. Nothing runs, and no second model call is made.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { openToolGate } from './helpers/openToolGate';

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
        callback({ end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) })
    ),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
    captureException: vi.fn(),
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
const mockExecuteToolCall = vi.fn();
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn(async () => ({
            tools: [{ type: "function", function: { name: "generate_music", description: "Makes a song", parameters: {} } }],
            toolServerMap: new Map([["generate_music", { serverId: "s1", serverUrl: "https://music.test/mcp", authType: "none", title: "Make a song" }]]),
        })),
        executeToolCall: (...args: unknown[]) => mockExecuteToolCall(...args),
        clearCache: vi.fn(),
    },
    toolTimeoutMs: vi.fn(() => 60_000),
    signInRefusalOf: vi.fn(() => undefined),
}));


const provider = {
    providerId: "deepseek-flash",
    name: "DeepSeek V4 Flash",
    type: "openai",
    enabled: true,
    endpoint: "https://api.deepseek.com",
    apiKeyEncrypted: "iv:tag:data",
    model: "deepseek-v4-flash",
    temperature: 0.7,
    maxTokens: 16000,
    supportsStreaming: true,
    supportsVision: null,
    visionModel: null,
    defaultVision: false,
    settings: {},
    source: "universe-ai",
};

function buildMocks() {
    const admin: any = {
        isConfigured: () => true,
        getAIProviderCredentials: vi.fn(),
        getBotAiCredentials: vi.fn().mockResolvedValue(provider),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        computerState: vi.fn().mockResolvedValue({ on: false }),
        brickItemSettings: vi.fn().mockResolvedValue(undefined),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ""),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

function calls(...list: Array<{ id: string; name: string; args: Record<string, unknown> }>) {
    return async function* () {
        yield { content: "", done: false, toolCalls: list.map(({ id, name, args }) => ({ id, name, arguments: JSON.stringify(args) })) };
        yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
    };
}

function says(text: string) {
    return async function* () {
        yield { content: text, done: false };
        yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
    };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

describe("the tool that asks a friend's Brick", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        AIService = (await import("../ai/AIService")).AIService;
    });
    afterEach(() => vi.resetModules());

    const checked = { botId: "bot-1", ownerUuid: "test-uuid", matrixUserId: "@noor:matrix.test", roomId: "!dm:matrix.test", eventId: "$typed" };
    const turn = async (memoryFields: object, skills: { name: string; title: string; description: string }[] = []) => {
        const { admin, memory } = buildMocks();
        const turnMemory = { userUuid: "test-uuid", dmRoomId: "!dm:matrix.test", ...memoryFields };
        memory.getMemory = vi.fn(() => turnMemory);
        const offered: string[][] = [];
        mockGenerateStream.mockImplementation((...args: unknown[]) => {
            offered.push((JSON.stringify(args).match(/"name":"[a-z_]+"/g) ?? []).map((name) => name.slice(8, -1)));
            return calls({ id: "f1", name: "ask_friends_brick", args: { friend_name: "Dana", question: "Are you free on Thursday?" } })();
        });
        // Whatever else a Brick's chat reads from Orbit answers with nothing
        const orbit = new Proxy(admin, {
            get: (target, key) => (key in target || typeof key !== "string" || key === "then" ? target[key as string] : (target[key] = vi.fn().mockResolvedValue(undefined))),
        });
        const service = openToolGate(new AIService(memory, orbit, "http://admin.local"));
        service.noteBrick("bot-1", { isDefault: false, ownerId: "owner-1", ownerUuid: "test-uuid", skills }, "Echo");
        const chunks = await drain(
            service.generateBotResponseStream("bot-1", 42, "ask Dana whether Thursday works", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm")
        );
        return { offered, chunks, turnMemory: turnMemory as any };
    };

    it("is offered in a checked turn, and its call only keeps the question", async () => {
        const { offered, chunks, turnMemory } = await turn({ dmEventId: "$typed", friendAsk: { ...checked } });
        expect(offered).toHaveLength(1);
        expect(offered[0]).toContain("ask_friends_brick");
        expect(turnMemory.friendAsk.asked).toEqual({ friendName: "Dana", question: "Are you free on Thursday?" });
        expect(mockExecuteToolCall).not.toHaveBeenCalled();
        expect(chunks.some((chunk) => chunk.toolSteps)).toBe(false);
    });

    it("keeps the Brick’s skills and the friend question together in the owner’s chat", async () => {
        const { offered, turnMemory } = await turn({ dmEventId: "$typed", friendAsk: { ...checked } }, [
            { name: "menu", title: "Menu", description: "Plan a meal." },
        ]);
        expect(offered[0]).toEqual(expect.arrayContaining(["read_skill", "ask_friends_brick"]));
        expect(turnMemory.friendAsk.asked).toEqual({ friendName: "Dana", question: "Are you free on Thursday?" });
        expect(mockExecuteToolCall).not.toHaveBeenCalled();
    });

    it("is not offered without that check, or for another message or person", async () => {
        for (const fields of [
            { dmEventId: "$typed" },
            { dmEventId: "$other", friendAsk: { ...checked } },
            { dmEventId: "$typed", friendAsk: { ...checked, ownerUuid: "someone" } },
        ]) {
            mockGenerateStream.mockReset();
            const { offered, turnMemory } = await turn(fields);
            expect(offered[0]).not.toContain("ask_friends_brick");
            expect(turnMemory.friendAsk?.asked).toBeUndefined();
        }
    });
});
