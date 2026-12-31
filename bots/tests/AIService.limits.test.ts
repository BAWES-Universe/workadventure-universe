/**
 * A bot's limits (Orbit #666) as the bot server follows them: they come with the bot's credentials from Orbit, and
 * "Say when nothing was saved" catches a reply that claims an artifact nobody saved.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { openToolGate } from "./helpers/openToolGate";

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
vi.mock("../matrix/uploadAttachment", () => ({
    uploadAttachmentWithLink: vi.fn(async () => ({ location: "https://files.example/bot-gens/plan.md" })),
    uploadAttachment: vi.fn(),
}));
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
vi.mock("../mcp/MCPConnector", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../mcp/MCPConnector")>()),
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));


const LIMITS = {
    replyTokens: 16000,
    steps: 2,
    continuations: 1,
    messages: 8,
    readChars: 10000,
    waitSeconds: 120,
    artifactBytes: 1048576,
    artifactVersions: 0,
    artifactSaveSeconds: 60,
    guard: true,
};

const provider = (over: Record<string, unknown> = {}) => ({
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
    limits: LIMITS,
    ...over,
});

function buildMocks(limits: Record<string, unknown> = LIMITS) {
    const admin: any = {
        isConfigured: () => true,
        getAIProviderCredentials: vi.fn(),
        getBotAiCredentials: vi.fn().mockResolvedValue(provider({ limits })),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        makeArtifact: vi.fn(async () => ({ artifact: { id: "art-1", title: "Board", kind: "app", makerName: "Scout" }, version: { number: 1, summary: null }, hidden: false })),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ""),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

function says(text: string) {
    return async function* () {
        yield { content: text, done: false };
        yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
    };
}

async function* toolCall() {
    yield { content: "", done: false, toolCalls: [{ id: `call_${Math.random()}`, name: "get_bot_position", arguments: "{}" }] };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}

async function* makesArtifact() {
    yield { content: "", done: false, toolCalls: [{ id: "call_make", name: "make_artifact", arguments: JSON.stringify({ title: "Board", kind: "app", content: "<h1>x</h1>" }) }] };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

describe("AIService – a bot's limits from Orbit", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        vi.stubEnv("BOT_ARTIFACTS_ENABLED", "true");
        mockGenerateStream.mockReset();
        const mod = await import("../ai/AIService");
        AIService = mod.AIService;
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    const reply = (service: any, message = "hello") =>
        drain(service.generateBotResponseStream("bot-1", 42, message, "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm"));
    const said = (chunks: any[]) => chunks.map((chunk) => chunk.content).join("");

    it("calls the AI with the bot's longest reply and waits as long as its limit says", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementation(says("Hi!"));
        await reply(new AIService(memory, admin, "http://admin.local"));
        const config = mockGenerateStream.mock.calls[0][3];
        expect(config.maxTokens).toBe(16000);
        expect(config.settings.timeout).toBe(120_000);
        expect(config.limits).toMatchObject({ steps: 2, continuations: 1 });
        expect(memory.setHistoryWindow).toHaveBeenCalledWith("bot-1", 8);
    });

    it("uses no more tool steps in one reply than its limit", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementation(toolCall);
        await reply(new AIService(memory, admin, "http://admin.local"));
        // The first call, two steps, then one answer from what it found
        expect(mockGenerateStream).toHaveBeenCalledTimes(4);
    });

    it("says when a reply claims an artifact that was never saved, and tries once more", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(says("Rebuilt it, v2 has the charts.")).mockImplementationOnce(says("Sorry, I could not save it."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"), "add charts");
        const reset = chunks.findIndex((chunk) => chunk.reset);
        expect(said(chunks.slice(0, reset))).toBe("Rebuilt it, v2 has the charts.\n\nNo new version was saved.");
        expect(said(chunks.slice(reset))).toBe("Sorry, I could not save it.");
        expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
        expect(chunks[chunks.length - 1].done).toBe(true);
        expect(mockGenerateStream).toHaveBeenCalledTimes(2);
        expect(mockGenerateStream.mock.calls[1][2]).toContain("No new version was saved.");
        expect(mockGenerateStream.mock.calls[1][2]).toContain("add charts");
    });

    it("says nothing when the switch is off", async () => {
        const { admin, memory } = buildMocks({ ...LIMITS, guard: false });
        mockGenerateStream.mockImplementation(says("Rebuilt it, v2 has the charts."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).toBe("Rebuilt it, v2 has the charts.");
        expect(mockGenerateStream).toHaveBeenCalledTimes(1);
    });

    it("says nothing when the artifact really was saved in that turn", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(makesArtifact).mockImplementationOnce(says("Made the board, v1 is in the chat."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        expect(admin.makeArtifact.mock.calls[0][2]).toBe(60_000);
        expect(said(chunks)).not.toContain("No new version was saved.");
        expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    });

    it("does not write the answer again when the turn sent a file, whatever it calls it (31 Dec, a file answered twice)", async () => {
        vi.stubEnv("UPLOADER_URL", "http://uploader.test");
        vi.stubEnv("BOT_SERVICE_TOKEN", "token");
        const { admin, memory } = buildMocks();
        const remembered = { userUuid: "test-uuid", dmRoomId: "!dm:matrix.test", pendingMedia: [] as unknown[] };
        memory.getMemory = vi.fn(() => remembered);
        mockGenerateStream.mockImplementationOnce(async function* () {
            yield { content: "", done: false, toolCalls: [{ id: "call_file", name: "make_file", arguments: JSON.stringify({ name: "Plan", format: "md", content: "# Plan" }) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        }).mockImplementationOnce(says("I've made the dashboard notes as a file."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"), "send it as a file");
        expect(remembered.pendingMedia).toHaveLength(1);
        expect(said(chunks)).toBe("I've made the dashboard notes as a file.");
        expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    });

    it("does not count a tool server's own make_file as a file sent in the chat", async () => {
        const { MCPConnector } = await import("../mcp/MCPConnector");
        const theirs = { type: "function", function: { name: "make_file", description: "Writes on the server", parameters: { type: "object", properties: {} } } };
        vi.mocked(MCPConnector.discoverToolsWithMapping).mockResolvedValueOnce({ tools: [theirs], toolServerMap: new Map([["make_file", { serverId: "notes", serverUrl: "http://tools.test", serverName: "Notes", authType: "none" }]]) } as never);
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_theirs", name: "make_file", arguments: "{}" }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(says("I've rebuilt the dashboard."))
            .mockImplementationOnce(says("Sorry, I could not save it."));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, admin, undefined, undefined, "dm"));
        expect(MCPConnector.executeToolCall).toHaveBeenCalled();
        expect(chunks.find((chunk) => chunk.toolStepResults)?.toolStepResults[0].ok).toBe(true);
        expect(said(chunks)).toContain("No new version was saved.");
    });

    it("says nothing on a reply written again: the first one may have saved it (Sentry on #1486)", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementation(says("Here's the updated dashboard, v2 is in the chat."));
        const service = new AIService(memory, admin, "http://admin.local");
        const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, true));
        expect(said(chunks)).not.toContain("No new version was saved.");
        expect(mockGenerateStream).toHaveBeenCalledTimes(1);
    });

    it("says nothing for a reply about something else", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementation(says("Hi! What should we build?"));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).toBe("Hi! What should we build?");
        expect(mockGenerateStream).toHaveBeenCalledTimes(1);
    });
    describe("what a voice bot may say (#1665)", () => {
        // The bot is told when a reply is not checked yet, and when it is, in the order the chunks go out
        const heardBot = () => {
            const log: string[] = [];
            return {
                log,
                botClient: {
                    isInSpace: vi.fn(() => true),
                    getRoomUrl: vi.fn(() => "http://play.test/_/global/maps.test/m.tmj"),
                    getFullConfig: vi.fn(() => undefined),
                    getPersonForArtifacts: vi.fn(() => ({ signedIn: true, identifier: "uuid-1", name: "Khalid" })),
                    sendChatMessage: vi.fn(),
                    holdSpeech: vi.fn(() => log.push("hold")),
                    releaseSpeech: vi.fn(() => log.push("release")),
                    // Alone with the bot (#1993)
                    othersWith: vi.fn(() => []),
                },
            };
        };
        const replyInSpace = async (service: any, botClient: unknown, log: string[], admin: unknown, message = "add charts") => {
            for await (const chunk of service.generateBotResponseStream("bot-1", 42, message, "You are a bot.", "universe-ai", "space-1", "", botClient, admin)) {
                if (chunk.reset) log.push("reset");
                if (chunk.done) log.push("done");
            }
        };

        it("releases a plain reply just before it is done, and holds nothing", async () => {
            const { admin, memory } = buildMocks();
            const { botClient, log } = heardBot();
            mockGenerateStream.mockImplementation(says("Hi!"));
            await replyInSpace(new AIService(memory, admin, "http://admin.local"), botClient, log, admin);
            expect(botClient.holdSpeech).not.toHaveBeenCalled();
            // Released when the turn starts, and again before the done goes out
            expect(log.filter((entry) => entry === "release")).toHaveLength(2);
            expect(log.indexOf("done")).toBeGreaterThan(log.lastIndexOf("release"));
        });

        it("holds from the moment a reply is found false until the second try is done", async () => {
            const { admin, memory } = buildMocks();
            const { botClient, log } = heardBot();
            mockGenerateStream.mockImplementationOnce(says("Rebuilt it, v2 has the charts.")).mockImplementationOnce(says("Sorry, I could not save it."));
            await replyInSpace(new AIService(memory, admin, "http://admin.local"), botClient, log, admin);
            const hold = log.indexOf("hold");
            const reset = log.indexOf("reset");
            expect(hold).toBeGreaterThanOrEqual(0);
            expect(hold).toBeLessThan(reset);
            // Nothing is released after the false claim until the second try is done: once, just before its done
            const after = log.slice(hold);
            expect(after.filter((entry) => entry === "release")).toHaveLength(1);
            expect(after.indexOf("release")).toBeGreaterThan(after.indexOf("reset"));
            expect(after.indexOf("done")).toBe(after.indexOf("release") + 1);
        });

        it("holds while tools run, because what is said ahead of the work is not checked", async () => {
            const { admin, memory } = buildMocks();
            const { botClient, log } = heardBot();
            mockGenerateStream.mockImplementationOnce(toolCall).mockImplementation(says("Found it."));
            await replyInSpace(new AIService(memory, admin, "http://admin.local"), botClient, log, admin);
            expect(botClient.holdSpeech).toHaveBeenCalledWith("space-1", 42);
            expect(log.indexOf("hold")).toBeLessThan(log.indexOf("done"));
            expect(log.lastIndexOf("release")).toBeGreaterThan(log.indexOf("hold"));
        });
    });
});
