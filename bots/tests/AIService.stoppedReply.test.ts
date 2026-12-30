/**
 * A stopped reply uses one reply and its cost is recorded: the provider's figure where it gave one, an estimate marked as one
 * where the call was cut off first. A reply that failed through no doing of the person counts nothing (approved 23 Dec).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { countTokens } from "gpt-tokenizer";

const hoisted = vi.hoisted(() => ({
    span: { end: vi.fn(), setAttribute: vi.fn(), setStatus: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) },
    generateStream: vi.fn(),
    axios: { get: vi.fn(), post: vi.fn(), put: vi.fn(), isAxiosError: (e: any) => !!e?.isAxiosError },
}));

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) => callback(hoisted.span)),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
    captureMessage: vi.fn(),
    captureException: vi.fn(),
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
        discoverToolsWithMapping: vi.fn().mockResolvedValue({
            tools: [{ type: "function", function: { name: "lookup", description: "Looks something up", parameters: {} } }],
            toolServerMap: new Map([["lookup", { serverId: "s1", serverUrl: "https://tools.example.test/mcp", authType: "none", title: "Lookup" }]]),
        }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "found" }] }),
        clearCache: vi.fn(),
    },
    toolTimeoutMs: vi.fn(() => 60_000),
    signInRefusalOf: vi.fn(() => undefined),
}));
vi.mock("axios", () => ({ default: hoisted.axios, ...hoisted.axios }));

const done = (extra: object = {}) => ({
    content: "",
    done: true,
    metadata: { tokensUsed: 1100, promptTokens: 1000, completionTokens: 100, latency: 10, error: false, truncated: false, ...extra },
});
const cancelled = { content: "", done: true, metadata: { tokensUsed: 0, latency: 1, error: false, cancelled: true } };
const callsTool = { content: "", done: false, toolCalls: [{ id: "c1", name: "lookup", arguments: "{}" }] };

function adminApiMock(settings: object = { costPerToken: 0.000002 }, type = "openai", model = "unlisted-model") {
    return {
        adminApiToken: "service-token",
        getAIProviderCredentials: vi.fn().mockResolvedValue({
            providerId: "test-provider", name: "TestBot", type, enabled: true, endpoint: "https://api.example.test/v1",
            apiKeyEncrypted: "x", model, temperature: 0.7, maxTokens: 512, supportsStreaming: true,
            settings,
        }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isBotPrivate: vi.fn(async () => false),
        reportAiHealth: vi.fn(async () => {}),
    } as any;
}

async function reply(stop?: { controller: AbortController; after: string }, settings?: object, type?: string, model?: string) {
    const { AIService } = await import("../ai/AIService");
    const adminApi = adminApiMock(settings, type, model);
    const memory: any = { getMemory: vi.fn(() => null), getPendingMediaNotice: vi.fn(() => "") };
    const service = new AIService(memory, adminApi, "http://admin.local");
    const stream = service.generateBotResponseStream("bot-1", 42, "hi", "You are a bot.", "test-provider", "space-1", "", undefined, undefined, stop?.controller.signal);
    let said = "";
    for await (const chunk of stream) {
        said += chunk.content ?? "";
        if (stop && said.includes(stop.after)) stop.controller.abort();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    return adminApi.trackAIUsage.mock.calls.map((call: any[]) => call[0]);
}

describe("AIService: a stopped or failed reply", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.generateStream.mockReset();
    });
    afterEach(() => vi.resetModules());

    it("records an estimate, marked as one, for a reply stopped before the provider said what it used", async () => {
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: "A long answer that the person stops", done: false };
            yield { content: " and never reads.", done: false };
            yield cancelled;
        });
        const rows = await reply({ controller: new AbortController(), after: "stops" });

        expect(rows).toHaveLength(1);
        expect(rows[0].error).toBe(false);
        expect(rows[0].price.costBasis).toBe("estimated");
        expect(rows[0].price.costMicros).toBeGreaterThan(0);
        expect(rows[0].price.inputTokens).toBeGreaterThan(0);
        expect(rows[0].price.outputTokens).toBeGreaterThan(0);
    });

    it("adds the estimate to what the finished calls cost when the stop comes after a tool ran", async () => {
        const controller = new AbortController();
        let call = 0;
        hoisted.generateStream.mockImplementation(async function* () {
            call += 1;
            if (call === 1) {
                yield callsTool;
                yield done();
                return;
            }
            yield { content: "Here is what I found", done: false };
            yield { content: " and more.", done: false };
            yield cancelled;
        });
        const rows = await reply({ controller, after: "found" });

        expect(rows).toHaveLength(1);
        expect(rows[0].error).toBe(false);
        expect(rows[0].price.costBasis).toBe("estimated");
        // The finished first call (1100 tokens) and something for the one cut off
        expect(rows[0].price.costMicros).toBeGreaterThan(2200);
        expect(hoisted.generateStream).toHaveBeenCalledTimes(2);
    });

    it("keeps the provider's figure when the call had finished before the stop", async () => {
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: "All of it.", done: false };
            yield done();
        });
        const rows = await reply();

        expect(rows).toHaveLength(1);
        expect(rows[0].price).toMatchObject({ costBasis: "override", costMicros: 2200 });
    });

    it("counts nothing when the call after a tool fails", async () => {
        let call = 0;
        hoisted.generateStream.mockImplementation(async function* () {
            call += 1;
            if (call === 1) {
                yield callsTool;
                yield done();
                return;
            }
            yield done({ tokensUsed: 0, promptTokens: 0, completionTokens: 0, error: true, errorStatus: 500 });
        });
        const rows = await reply();

        expect(rows).toHaveLength(1);
        expect(hoisted.generateStream.mock.calls.length).toBeGreaterThan(1);
        expect(rows[0].error).toBe(true);
        expect(rows[0]).toHaveProperty("errorReason", "busy");
        expect(rows[0].price.costMicros).toBe(2200);
    });

    it("counts nothing when the reply breaks part-way", async () => {
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: "Hel", done: false };
            throw new Error("boom");
        });
        const rows = await reply();

        expect(rows.length).toBeGreaterThan(0);
        expect(rows.filter((row: any) => !row.error)).toHaveLength(0);
        // Every failed row says why
        expect(rows.every((row: any) => row.errorReason === "busy")).toBe(true);
    });

    it("still counts a reply whose answer was given, when only the call to finish it failed", async () => {
        let call = 0;
        hoisted.generateStream.mockImplementation(async function* () {
            call += 1;
            if (call === 1) {
                yield { content: "A long answer that hit the length limit", done: false };
                yield done({ truncated: true });
                return;
            }
            yield done({ tokensUsed: 0, promptTokens: 0, completionTokens: 0, error: true, errorStatus: 429 });
        });
        const rows = await reply(undefined, undefined, undefined, "llama3");

        expect(hoisted.generateStream).toHaveBeenCalledTimes(2);
        expect(rows).toHaveLength(1);
        expect(rows[0].error).toBe(false);
        // Counted, and still says why the call to finish it failed
        expect(rows[0]).toMatchObject({ errorReason: "busy", model: "llama3" });
        expect(rows[0].price.costMicros).toBe(2200);
    });

    it("says nothing about a failed call that a retry made up for", async () => {
        let call = 0;
        hoisted.generateStream.mockImplementation(async function* () {
            call += 1;
            if (call === 1) {
                yield callsTool;
                yield done();
                return;
            }
            if (call === 2) {
                yield done({ tokensUsed: 0, promptTokens: 0, completionTokens: 0, error: true, errorStatus: 429 });
                return;
            }
            yield { content: "Here is what I found", done: false };
            yield done();
        });
        const rows = await reply(undefined, undefined, undefined, "llama3");

        expect(hoisted.generateStream).toHaveBeenCalledTimes(3);
        expect(rows).toHaveLength(1);
        expect(rows[0].error).toBe(false);
        expect(rows[0]).not.toHaveProperty("errorReason");
    });

    it("keeps what the finished calls cost when the cut-off one has no price to estimate with", async () => {
        const controller = new AbortController();
        let call = 0;
        hoisted.generateStream.mockImplementation(async function* () {
            call += 1;
            if (call === 1) {
                yield callsTool;
                yield done({ costUsd: 0.001 });
                return;
            }
            yield { content: "Here is what I found", done: false };
            yield cancelled;
        });
        const rows = await reply({ controller, after: "found" }, {});

        expect(rows).toHaveLength(1);
        // The known part, shown as an estimate because a call is missing from it
        expect(rows[0].price).toMatchObject({ costBasis: "estimated", costMicros: 1000 });
        // The cut-off call's tokens are still counted
        expect(rows[0].price.inputTokens).toBeGreaterThan(1000);
        expect(rows[0].price.outputTokens).toBe(100 + countTokens("Here is what I found"));
        expect(rows[0].tokensUsed).toBe(rows[0].price.inputTokens + rows[0].price.outputTokens);
    });

    it.each([
        ["a model on someone's own computer", "lmstudio", "own_computer", 0],
        ["a model with no known price", "openai", "unknown", null],
    ])("counts the tokens of a stopped reply on %s, and leaves its cost as it is", async (_name, type, costBasis, costMicros) => {
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: "A long answer that the person stops", done: false };
            yield cancelled;
        });
        const rows = await reply({ controller: new AbortController(), after: "stops" }, {}, type);

        expect(rows[0].price).toMatchObject({ costBasis, costMicros });
        expect(rows[0].completionTokens).toBe(countTokens("A long answer that the person stops"));
        expect(rows[0].promptTokens).toBeGreaterThan(0);
        expect(rows[0].tokensUsed).toBe(rows[0].promptTokens + rows[0].completionTokens);
    });

    it("prices the input the provider had already reported, cache reads apart, and counts the estimate's tokens", async () => {
        const pending = '{"page":"' + "hello world ".repeat(30);
        hoisted.generateStream.mockImplementation(async function* (_id: string, _system: string, _message: string, config: any) {
            config.onUsageSoFar({ promptTokens: 5000, cachedPromptTokens: 4000, cacheWriteTokens: 0 });
            config.onUsageSoFar({ pendingText: pending });
            yield { content: "Writing", done: false };
            yield cancelled;
        });
        const rows = await reply({ controller: new AbortController(), after: "Writing" });

        const written = countTokens("Writing" + pending);
        expect(rows[0].price).toMatchObject({ costBasis: "estimated", inputTokens: 1000, cachedTokens: 4000, outputTokens: written });
        expect(rows[0].tokensUsed).toBe(5000 + written);
    });

    it("counts Arabic by its tokens, not as four characters to one, and takes a typed special token as text", async () => {
        const said = "تُعَدُّ اللُّغَةُ العَرَبِيَّةُ مِنْ أَقْدَمِ اللُّغَاتِ السَّامِيَّةِ <|endoftext|>";
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: said, done: false };
            yield cancelled;
        });
        const rows = await reply({ controller: new AbortController(), after: "<|endoftext|>" });

        expect(rows[0].price.costBasis).toBe("estimated");
        expect(rows[0].price.outputTokens).toBeGreaterThan(Math.ceil(said.length / 4) * 1.5);
    });
});
