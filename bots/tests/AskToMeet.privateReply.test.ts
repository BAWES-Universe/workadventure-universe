/**
 * What a people lookup told the model is the asker's own (who they asked, who asked them), so the reply that holds it is marked:
 * the chat then checks, right before the words go, that nobody joined.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FIND_PERSON_TOOL } from "../ai/PeopleTools";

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

async function* plainAnswer() {
    yield { content: "Lina is a lighting designer.", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 3, promptTokens: 2, completionTokens: 1, latency: 5, error: false, truncated: false } };
}

async function* lookUpFirst() {
    yield { content: "", done: false, toolCalls: [{ id: "call_1", name: FIND_PERSON_TOOL, arguments: '{"name":"Lina"}' }] };
    yield { content: "", done: true, metadata: { tokensUsed: 10, latency: 20, error: false, truncated: false } };
}

describe("AIService: a reply made from a people lookup", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
    });
    afterEach(() => {
        vi.resetModules();
    });

    // The Brick's owner, and someone else who was let in: each asks as themselves in their own chat
    it.each(["user-adam", "user-mishari"])("says so to the chat (Brick held by %s)", async (ownerId) => {
        const { AIService } = await import("../ai/AIService");
        const findPeople = vi.fn().mockResolvedValue({ people: [], more: false });
        const admin: any = {
            getAIProviderCredentials: vi.fn().mockResolvedValue({
                providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234",
                apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
            }),
            trackAIUsage: vi.fn().mockResolvedValue(undefined),
            getAvailableAIProviders: vi.fn().mockResolvedValue([]),
            isConfigured: () => true,
            brickOffersFor: vi.fn().mockResolvedValue(null),
            appsOfferableFor: vi.fn().mockResolvedValue(null),
            brickItemSettings: vi.fn().mockResolvedValue(null),
            computerIsOn: vi.fn().mockResolvedValue(false),
            findPeople,
        };
        const memory: any = { getMemory: vi.fn(() => ({ userUuid: "uuid-adam", dmRoomId: "!dm:matrix.test", isGuest: false })), getPendingMediaNotice: vi.fn(() => "") };
        mockGenerateStream.mockImplementationOnce(lookUpFirst).mockImplementationOnce(plainAnswer);
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: true, ownerId });
        (service as any).approvals = { settings: async () => ({}) };
        const chunks: any[] = [];
        for await (const chunk of service.generateBotResponseStream(
            "bot-1", -1, "who is Lina?", "You are a Brick.", "test-provider", "matrix-dm", "", undefined, admin, undefined, undefined, "dm"
        )) chunks.push(chunk);
        expect(findPeople).toHaveBeenCalledTimes(1);
        const marked = chunks.findIndex((chunk) => chunk.usedPeople);
        const words = chunks.findIndex((chunk) => chunk.content?.includes("Lina"));
        // Before the words that may repeat it
        expect(marked).toBeGreaterThanOrEqual(0);
        expect(marked).toBeLessThan(words);
    });

    it('puts no job or task of theirs in front of the model once someone else is in the chat', async () => {
        const { AIService } = await import("../ai/AIService");
        const memory: any = { getMemory: vi.fn(() => ({ userUuid: "uuid-adam", dmRoomId: "!dm:matrix.test", isGuest: false })), getPendingMediaNotice: vi.fn(() => "") };
        const admin: any = {
            getAIProviderCredentials: vi.fn().mockResolvedValue({
                providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234",
                apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
            }),
            trackAIUsage: vi.fn().mockResolvedValue(undefined),
            getAvailableAIProviders: vi.fn().mockResolvedValue([]),
            computerIsOn: vi.fn().mockResolvedValue(false),
        };
        const service = new AIService(memory, admin, "http://admin.local") as any;
        const jobs = vi.spyOn(service, "computerJobsNoteFor").mockReturnValue("");
        const tasks = vi.spyOn(service, "taskSettingsOf").mockResolvedValue(null);
        const run = async (othersInChat: boolean) => {
            mockGenerateStream.mockImplementationOnce(plainAnswer);
            for await (const chunk of service.streamBotResponse(
                "bot-1", -1, "hello", "You are a Brick.", "test-provider", "matrix-dm", "", undefined, admin, undefined, undefined, "dm", undefined, undefined, undefined, false, false, false, othersInChat
            )) void chunk;
        };
        await run(false);
        expect(jobs).toHaveBeenCalledTimes(1);
        expect(tasks).toHaveBeenCalledTimes(1);
        await run(true);
        expect(jobs).toHaveBeenCalledTimes(1);
        expect(tasks).toHaveBeenCalledTimes(1);
    });

    it('offers no tool that names their jobs once someone else is in the chat, and keeps a reply made with job titles as theirs', async () => {
        const { AIService } = await import("../ai/AIService");
        const memory: any = { userUuid: "uuid-adam", dmRoomId: "!dm:matrix.test", isGuest: false, conversationHistory: [] };
        const store: any = { getMemory: vi.fn(() => memory), getPendingMediaNotice: vi.fn(() => "") };
        const admin: any = {
            getAIProviderCredentials: vi.fn().mockResolvedValue({
                providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234",
                apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
            }),
            trackAIUsage: vi.fn().mockResolvedValue(undefined),
            getAvailableAIProviders: vi.fn().mockResolvedValue([]),
            computerIsOn: vi.fn().mockResolvedValue(false),
        };
        const service = new AIService(store, admin, "http://admin.local") as any;
        service.noteBrick("bot-1", { isDefault: true, ownerId: "user-adam" });
        vi.spyOn(service, "computerOnFor").mockResolvedValue(true);
        vi.spyOn(service, "computerJobsNoteFor").mockReturnValue("");
        vi.spyOn(service, "tryAgainNoteFor").mockResolvedValue("");
        service.computerOnCache.set("bot-1|uuid-adam", { on: true, read: true, at: Date.now(), retry: null, jobs: { live: [{ id: "job-1", title: "Message Lina", state: "working" }], ended: [] } });
        const run = async (othersInChat: boolean) => {
            mockGenerateStream.mockClear();
            mockGenerateStream.mockImplementationOnce(plainAnswer);
            memory.computerRetry = { id: "job-0", title: "An older job" };
            const chunks: any[] = [];
            for await (const chunk of service.streamBotResponse(
                "bot-1", -1, "hello", "You are a Brick.", "test-provider", "matrix-dm", "", undefined, admin, undefined, undefined, "dm", undefined, undefined, undefined, false, false, false, othersInChat
            )) chunks.push(chunk);
            return { kept: chunks.some((chunk) => chunk.usedPeople), asked: JSON.stringify(mockGenerateStream.mock.calls) };
        };
        const alone = await run(false);
        expect(alone.asked).toContain('"computer_jobs"');
        expect(alone.kept).toBe(true);
        const shared = await run(true);
        expect(shared.asked).not.toContain('"computer_jobs"');
        expect(shared.kept).toBe(false);
        expect(memory.computerRetry).toBeUndefined();
    });
});
