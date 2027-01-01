import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
const mockCaptureMessage = vi.fn();
vi.mock("@sentry/node", () => ({
    captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
        callback({ end: vi.fn(), setAttribute: vi.fn(), setStatus: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) })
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

const done = { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
const call = (name: string, id: string) =>
    async function* () {
        yield { content: "", done: false, toolCalls: [{ id, name, arguments: "{}" }] };
        yield done;
    };
const words = async function* () {
    yield { content: "All good.", done: false };
    yield done;
};
const tool = (name: string) => ({ type: "function", function: { name, description: name, parameters: { type: "object", properties: {} } } });

/** What one model call was given: the text sent as the person's turn and the names of the tools offered. */
const sent = () => mockGenerateStream.mock.calls.map((args: any[]) => JSON.stringify(args));

describe("AIService – the last step of a goal or task", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        AIService = (await import("../ai/AIService")).AIService;
    });
    afterEach(() => vi.resetModules());

    async function run(replies: Array<() => AsyncGenerator<any>>, runTool: (name: string, args: unknown, last?: boolean) => Promise<string>, maxSteps = 3, skipped?: () => void, plain = false) {
        const { admin, memory } = buildMocks();
        const service = new AIService(memory, admin, "http://admin.local");
        for (const reply of replies) mockGenerateStream.mockImplementationOnce(reply);
        const ran = vi.fn(runTool);
        const ended = await service.runBrickTask({
            botId: "bot-1",
            providerId: "deepseek-flash",
            system: "You are a bot.",
            user: "Do this check now.",
            tools: [tool("read_web_page"), tool("finish_check")],
            maxSteps,
            permit: async () => true,
            runTool: ran,
            final: "finish_check",
            endRules: plain ? undefined : { skipped: skipped ?? (() => {}) },
            usage: { runId: "run-1", attempt: 1 },
        });
        return { ended, ran };
    }

    // The tools are the one list of function definitions among a request's arguments (the history names tools too)
    const offered = (at: number) =>
        mockGenerateStream.mock.calls[at]
            .find((arg: unknown) => Array.isArray(arg) && arg[0]?.type === "function")
            .map((one: any) => one.function.name);
    const ok = async () => JSON.stringify({ ok: true });

    it("offers only the ending on the last step and tells the model to report what it found", async () => {
        const { ended } = await run([call("read_web_page", "a"), call("read_web_page", "b"), call("finish_check", "c")], ok);
        expect(ended).toEqual({ ended: "final" });
        const requests = sent();
        expect(requests).toHaveLength(3);
        expect(offered(0)).toEqual(["read_web_page", "finish_check"]);
        expect(requests[1]).not.toContain("This is the last step");
        expect(offered(2)).toEqual(["finish_check"]);
        expect(requests[2]).toContain("This is the last step of this check");
    });

    it("runs nothing but the ending on the last step", async () => {
        const skipped = vi.fn();
        const { ended, ran } = await run([call("read_web_page", "a"), call("read_web_page", "b")], ok, 2, skipped);
        expect(ended).toEqual({ ended: "steps" });
        expect(ran).toHaveBeenCalledTimes(1);
        // The run is told, so its answer never counts as complete
        expect(skipped).toHaveBeenCalledTimes(1);
    });

    it("tells the ending when no step comes after it, so nothing more is asked of it", async () => {
        const told: unknown[] = [];
        await run([call("read_web_page", "a"), call("finish_check", "b")], async (name, _args, last) => {
            told.push([name, last]);
            return ok();
        }, 2);
        expect(told).toEqual([["read_web_page", false], ["finish_check", true]]);
    });

    const calls = (...names: string[]) =>
        async function* () {
            yield { content: "", done: false, toolCalls: names.map((name, at) => ({ id: `${name}-${at}`, name, arguments: "{}" })) };
            yield done;
        };

    it("takes no ending written after a read it has not seen", async () => {
        const { ended, ran } = await run([calls("read_web_page", "finish_check"), call("finish_check", "c")], ok);
        // The ending beside the read is not run: the model ends it after it has the answer
        expect(ran.mock.calls.map(([name]) => name)).toEqual(["read_web_page", "finish_check"]);
        expect(sent()).toHaveLength(2);
        expect(ended).toEqual({ ended: "final" });
    });

    it("holds back an ending written before a read in the same step too", async () => {
        const { ended, ran } = await run([calls("finish_check", "read_web_page"), call("finish_check", "b")], ok);
        expect(ran.mock.calls.map(([name]) => name)).toEqual(["read_web_page", "finish_check"]);
        expect(sent()).toHaveLength(2);
        expect(ended).toEqual({ ended: "final" });
    });

    it("notes a read that never happened when the ending comes before it on the last step", async () => {
        const skipped = vi.fn();
        const { ended, ran } = await run([calls("finish_check", "read_web_page")], ok, 1, skipped);
        expect(ended).toEqual({ ended: "final" });
        expect(ran.mock.calls.map(([name]) => name)).toEqual(["finish_check"]);
        expect(skipped).toHaveBeenCalledTimes(1);
    });

    it("keeps none of this for a run that gives no rules for its ending, as a work card's job", async () => {
        const { ended, ran } = await run([calls("read_web_page", "finish_check")], ok, 1, undefined, true);
        expect(offered(0)).toEqual(["read_web_page", "finish_check"]);
        expect(sent()[0]).not.toContain("This is the last step");
        expect(ran.mock.calls.map(([name]) => name)).toEqual(["read_web_page", "finish_check"]);
        expect(ended).toEqual({ ended: "final" });
    });

    it("still asks once for a tool call when the model answered in words before the last step", async () => {
        const { ended } = await run([words, call("finish_check", "a")], ok);
        expect(ended).toEqual({ ended: "final" });
    });
});
