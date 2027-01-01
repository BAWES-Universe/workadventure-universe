/**
 * A PDF's page pictures on the way to the model: kept off a model that refuses them, shown for a page open_file is asked
 * for, and read out page by page by a describing model.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { markedAsPage, pictureNote } from "../services/filereading/pageStore";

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

async function* answer() {
    yield { content: "Hi!", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}
async function* failed(errorStatus?: number) {
    yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus } };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

const ownKey = (over: Record<string, unknown> = {}) => ({
    ...provider({ providerId: "key-abc", type: "openai", endpoint: "https://api.deepseek.com", model: "text-only" }),
    source: "own-key",
    keyOwnerId: "maker",
    keyAddressTyped: false,
    ...over,
});
const visionProvider = provider({ providerId: "vision-default", model: "vision-model", defaultVision: true, supportsVision: true });
const page = (n: number) => `data:image/jpeg;base64,${markedAsPage(Buffer.from(`??page ${n}`)).toString("base64")}`;
const photo = "https://cdn.example.com/cat.png";

describe("a PDF's page pictures in a reply", () => {
    let AIService: any;
    let FileParser: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        mockGetOrCreateProvider.mockReset();
        mockSupportsVision.mockReset();
        mockSupportsVision.mockReturnValue(true);
        AIService = (await import("../ai/AIService")).AIService;
        FileParser = (await import("../services/FileParser")).FileParser;
    });
    afterEach(() => {
        vi.resetModules();
    });

    const setUp = (credentials: unknown = ownKey({ model: "sees" })) => {
        const { admin, memory } = buildMocks();
        admin.getBotAiCredentials.mockResolvedValue(credentials);
        admin.getAvailableAIProviders.mockResolvedValue([visionProvider]);
        admin.getAIProviderCredentials.mockResolvedValue(visionProvider);
        return { admin, memory, service: new AIService(memory, admin, "http://admin.local") };
    };
    const reply = (service: any, images?: string[]) =>
        drain(service.generateBotResponseStream("bot-1", 42, "look at this", "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, images, "dm"));
    const sentImages = () => mockGenerateStream.mock.calls.map((call: any[]) => call[6]);

    it("asks again with the words and the photos when the model refuses the request with the pages", async () => {
        const { service } = setUp();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        mockGenerateStream.mockImplementationOnce(() => failed(400)).mockImplementation(answer);

        const chunks = await reply(service, [photo, page(1), page(2)]);

        expect(sentImages()).toEqual([[photo, page(1), page(2)], [photo]]);
        expect(mockGenerateStream.mock.calls[1][2]).toContain("you could read the words but not see the pages");
        expect(chunks.map((chunk) => chunk.content).join("")).toContain("Hi!");
    });

    it("does not ask twice for any other failure, or for a refused photo with no pages", async () => {
        const { service } = setUp();
        vi.spyOn(console, "error").mockImplementation(() => {});
        mockGenerateStream.mockImplementation(() => failed(401));
        await reply(service, [page(1)]);
        expect(sentImages().every((images) => images?.includes(page(1)))).toBe(true);
        mockGenerateStream.mockClear();
        mockGenerateStream.mockImplementation(() => failed(400));
        await reply(service, [photo]);
        expect(sentImages().every((images) => images?.[0] === photo)).toBe(true);
    });

    it("shows a model that sees the page open_file is asked for, on its next step", async () => {
        const { admin, memory, service } = setUp();
        admin.isConfigured = vi.fn(() => true);
        service.orbitKeepsFiles = true;
        memory.getMemory.mockReturnValue({ userUuid: "test-uuid", dmRoomId: "!dm:example.com" });
        const file = { ref: "f3", name: "plan.pdf", kind: "document", mimeType: "application/pdf", source: "person", line: null, pages: 40, lengthSeconds: null, mine: false, inThisChat: true, text: { state: "kept", chars: 5 }, createdAt: "2026-12-31T10:00:00Z", sizeBytes: 10, made: null, store: { url: "https://x/plan.pdf" } };
        admin.readBotFile = vi.fn().mockResolvedValue({ file, text: "words", at: 0, end: 5, next: null, hidden: false });
        const draw = vi.spyOn(FileParser, "drawPdfPages").mockResolvedValue({ pages: [{ page: 37, data: "UEFHRQ==" }], total: 40 });
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "open_file", arguments: JSON.stringify({ id: "f3", page: 37 }) }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementation(answer);

        await reply(service);

        expect(draw).toHaveBeenCalledWith("https://x/plan.pdf", { max: 1, named: [37], heading: "f3 page" }, expect.anything());
        expect(sentImages()[0]).toBeUndefined();
        expect(sentImages()[1]).toEqual(["data:image/jpeg;base64,UEFHRQ=="]);
    });

    it("answers from the words when the model refuses a page open_file added, on the step after it", async () => {
        const { admin, memory, service } = setUp();
        admin.isConfigured = vi.fn(() => true);
        service.orbitKeepsFiles = true;
        memory.getMemory.mockReturnValue({ userUuid: "test-uuid", dmRoomId: "!dm:example.com" });
        const file = { ref: "f3", name: "plan.pdf", kind: "document", mimeType: "application/pdf", source: "person", line: null, pages: 40, lengthSeconds: null, mine: false, inThisChat: true, text: { state: "kept", chars: 5 }, createdAt: "2026-12-31T10:00:00Z", sizeBytes: 10, made: null, store: { url: "https://x/plan.pdf" } };
        admin.readBotFile = vi.fn().mockResolvedValue({ file, text: "words", at: 0, end: 5, next: null, hidden: false });
        vi.spyOn(FileParser, "drawPdfPages").mockResolvedValue({ pages: [{ page: 37, data: page(37).split(",")[1] }], total: 40 });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "open_file", arguments: JSON.stringify({ id: "f3", page: 37 }) }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(() => failed(413))
            .mockImplementation(answer);

        const chunks = await reply(service);

        expect(sentImages()).toEqual([undefined, [page(37)], undefined]);
        expect(mockGenerateStream.mock.calls[2][2]).toContain("you could read the words but not see the pages");
        expect(chunks.map((chunk) => chunk.content).join("")).toContain("Hi!");
    });

    it("says nothing is attached once the pages are dropped, and still counts what the refused call used", async () => {
        const { service } = setUp();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: true, metadata: { tokensUsed: 120, promptTokens: 120, latency: 10, error: true, errorStatus: 400 } };
            })
            .mockImplementation(answer);
        const words = `look\n${pictureNote([1], 1, "PDF page")}`;

        const chunks = await drain(service.generateBotResponseStream("bot-1", 42, words, "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, [page(1)], "dm"));

        expect(mockGenerateStream.mock.calls[0][2]).toContain("also attached as pictures");
        expect(mockGenerateStream.mock.calls[1][2]).not.toContain("also attached as pictures");
        expect(mockGenerateStream.mock.calls[1][2]).toContain("you could read the words but not see the pages");
        expect(chunks.filter((chunk) => chunk.done).at(-1)!.metadata).toMatchObject({ tokensUsed: 125, promptTokens: 120, error: false });
    });

    it("takes back a note's promise when the message's pages are no longer there", async () => {
        const { service } = setUp();
        mockGenerateStream.mockImplementation(answer);
        const words = `look\n${pictureNote([1], 1, "PDF page")}`;

        await drain(service.generateBotResponseStream("bot-1", 42, words, "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, [], "dm"));

        expect(mockGenerateStream.mock.calls[0][2]).not.toContain("also attached as pictures");
        expect(mockGenerateStream.mock.calls[0][2]).toContain("you could read the words but not see the pages");
    });

    it("has a describing model read the pages one by one, without their data as words", async () => {
        const describer = { supportsVision: () => true, generate: vi.fn().mockResolvedValue({ content: "Page 1: a login screen.", tokensUsed: 30, latency: 4 }) };
        mockSupportsVision.mockReturnValue(false);
        const { service } = setUp(ownKey({ vision: { choice: "universe-ai" } }));
        mockGetOrCreateProvider.mockReturnValue(describer);
        mockGenerateStream.mockImplementation(answer);

        await reply(service, [page(1), page(2)]);

        const asked = JSON.stringify(describer.generate.mock.calls[0].filter((arg: unknown) => typeof arg === "string"));
        expect(asked).toContain("Describe each page on its own");
        expect(asked).not.toContain(page(1).split(",")[1]);
        expect(mockGenerateStream.mock.calls[0][2]).toContain("Page 1: a login screen.");
        expect(sentImages()[0]).toBeUndefined();
    });
});
