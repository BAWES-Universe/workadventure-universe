/**
 * No words in PostHog or Sentry. An AI event carries the model, tokens, cost, latency, an error's status and tool names
 * and counts; never what a person typed or said, what a tool was given or gave back, what was remembered, or what a
 * provider or tool server wrote in an error.
 *
 * The real PostHog client runs here, with only the SDK's capture mocked, so what is checked is what would be sent.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { openToolGate } from "./helpers/openToolGate";

const CANARY = {
    typed: "CANARY-TYPED-pistachio-7731",
    toolArgs: "CANARY-ARGS-hyacinth-4410",
    toolResult: "canary-result-4821@example.com",
    toolError: "CANARY-TOOLERR-marigold-9902",
    memory: "CANARY-MEMORY-walnut-3318",
    provider: "CANARY-PROVIDER-quince-5507",
};

const hoisted = vi.hoisted(() => ({
    posthogCapture: vi.fn(),
    sentryCalls: [] as unknown[][],
    consoleLines: [] as string[],
}));

vi.mock("posthog-node", () => ({ PostHog: vi.fn(() => ({ capture: hoisted.posthogCapture, flush: vi.fn().mockResolvedValue(undefined) })) }));

vi.mock("@sentry/node", () => {
    const span = {
        end: vi.fn(),
        setAttribute: (...args: unknown[]) => hoisted.sentryCalls.push(["setAttribute", ...args]),
        setStatus: (...args: unknown[]) => hoisted.sentryCalls.push(["setStatus", ...args]),
        spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })),
    };
    return {
        // The options a span is opened with are recorded too: they reach Sentry as much as what is set on the span later
        startSpanManual: vi.fn((opts: unknown, callback: (span: any) => any) => {
            hoisted.sentryCalls.push(["startSpanManual", opts]);
            return callback(span);
        }),
        startInactiveSpan: vi.fn(),
        getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
        getActiveSpan: vi.fn(() => null),
        setConversationId: vi.fn(),
        captureMessage: (...args: unknown[]) => hoisted.sentryCalls.push(["captureMessage", ...args]),
        captureException: (...args: unknown[]) => hoisted.sentryCalls.push(["captureException", ...args.map((a) => (a instanceof Error ? { message: a.message, stack: a.stack } : a))]),
    };
});
vi.mock("@sentry/core", () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock("../ai/encryption", () => ({ decryptApiKey: vi.fn(() => "decrypted-key") }));

const mockGenerateStream = vi.fn();
vi.mock("../ai/AIProviderRegistry", () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
        getOrCreateProvider: vi.fn(),
        supportsVision: vi.fn(() => false),
    })),
}));
vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));
const mockExecuteToolCall = vi.fn();
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn(async () => ({
            tools: [{ type: "function", function: { name: "read_mail", description: "Reads mail", parameters: {} } }],
            toolServerMap: new Map([["read_mail", { serverId: "s1", serverUrl: "https://mail.test/mcp", authType: "none", title: "Read mail" }]]),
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
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ""),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

const usage = { tokensUsed: 120, promptTokens: 100, completionTokens: 20, latency: 10, error: false };

function callsTool(name: string, args: Record<string, unknown>) {
    return async function* () {
        yield { content: "", done: false, toolCalls: [{ id: `call-${name}`, name, arguments: JSON.stringify(args) }] };
        yield { content: "", done: true, metadata: usage };
    };
}
function says(text: string) {
    return async function* () {
        yield { content: text, done: false };
        yield { content: "", done: true, metadata: usage };
    };
}
async function* providerFails() {
    yield {
        content: "",
        done: true,
        metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, errorText: `This request was refused: ${CANARY.provider}` },
    };
}

async function drain(generator: AsyncGenerator<any>): Promise<void> {
    for await (const _chunk of generator) void _chunk;
}

/** Everything the turn handed to PostHog and Sentry, and every warning or error line (which Sentry Logs keeps). */
const everythingSent = () => JSON.stringify([hoisted.posthogCapture.mock.calls, hoisted.sentryCalls, hoisted.consoleLines]);

describe("AIService: no words reach PostHog or Sentry", () => {
    let AIService: any;
    const consoleSpies: Array<{ mockRestore: () => void }> = [];

    beforeEach(async () => {
        vi.clearAllMocks();
        hoisted.sentryCalls.length = 0;
        hoisted.consoleLines.length = 0;
        mockGenerateStream.mockReset();
        mockExecuteToolCall.mockReset();
        vi.stubEnv("POSTHOG_API_KEY", "phc_test");
        for (const level of ["warn", "error", "log"] as const) {
            const spy = vi.spyOn(console, level);
            spy.mockImplementation((...args: unknown[]) => void hoisted.consoleLines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")));
            consoleSpies.push(spy);
        }
        AIService = (await import("../ai/AIService")).AIService;
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        // Not restoreAllMocks: it would also empty the PostHog constructor mock above
        for (const spy of consoleSpies.splice(0)) spy.mockRestore();
        vi.resetModules();
    });

    const reply = (service: any, message = `Please read my mail ${CANARY.typed}`) =>
        drain(service.generateBotResponseStream("bot-1", 42, message, `You are a bot. You remember: ${CANARY.memory}`, "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm"));

    it("keeps typed words, tool arguments, tool results and memory out of a tool turn, and still sends the figures", async () => {
        const { admin, memory } = buildMocks();
        mockExecuteToolCall.mockResolvedValueOnce({ content: [{ type: "text", text: `From ${CANARY.toolResult}` }] });
        mockGenerateStream
            .mockImplementationOnce(callsTool("read_mail", { query: CANARY.toolArgs }))
            .mockImplementationOnce(says(`Your mail is from ${CANARY.toolResult}`));
        await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        const events = hoisted.posthogCapture.mock.calls.map((call) => call[0]);
        expect(events.map((e) => e.event).sort()).toEqual(["$ai_generation", "$ai_generation", "$ai_trace"]);
        const sent = everythingSent();
        for (const canary of Object.values(CANARY)) expect(sent).not.toContain(canary);
        expect(sent).not.toContain("example.com");
        for (const { properties } of events) {
            expect(properties).not.toHaveProperty("$ai_input");
            expect(properties).not.toHaveProperty("$ai_output");
            expect(properties).not.toHaveProperty("$ai_output_choices");
            // The cost and token dashboards read these
            expect(properties).toMatchObject({ $ai_model: "deepseek-v4-flash", $ai_provider: expect.any(String), bot_id: "bot-1" });
            expect(properties.$ai_input_tokens).toEqual(expect.any(Number));
            expect(properties.$ai_output_tokens).toEqual(expect.any(Number));
            expect(properties).toHaveProperty("$ai_latency");
        }
        // The count is kept; the name of a tool that comes from an App or another tool server is the server's to choose, so it is "other"
        const initial = events.find((e) => e.event === "$ai_generation" && e.properties.tool_names);
        expect(initial.properties).toMatchObject({ tool_names: ["other"], tool_call_count: 1 });
        const trace = events.find((e) => e.event === "$ai_trace");
        expect(trace.properties).toMatchObject({ tool_names: ["other"], tool_call_count: 1 });
        expect(sent).not.toContain("read_mail");
    });

    it("names the bot's own tools and nothing else", async () => {
        const { telemetryToolNames } = await import("../ai/AIService");
        expect(telemetryToolNames(["get_people_on_map", "medical_report.pdf", "", "get_people_on_map"], new Set(["get_people_on_map"]))).toEqual(["get_people_on_map", "other", "get_people_on_map"]);
    });

    it("sends 'other' for a tool name the model made up, even when it is a valid identifier", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(callsTool("medical_report.pdf", {}))
            .mockImplementationOnce(says("Done."));
        await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        expect(everythingSent()).not.toContain("medical_report");
        const events = hoisted.posthogCapture.mock.calls.map((call) => call[0]);
        expect(events.find((e) => e.event === "$ai_trace").properties).toMatchObject({ tool_names: ["other"], tool_call_count: 1 });
    });

    it("keeps typed words and the memory out of a plain turn (a typed message or a call alike)", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(says(`You said ${CANARY.typed}`));
        await reply(openToolGate(new AIService(memory, admin, "http://admin.local")), `Hello ${CANARY.typed}`);

        expect(hoisted.posthogCapture).toHaveBeenCalled();
        const sent = everythingSent();
        expect(sent).not.toContain(CANARY.typed);
        expect(sent).not.toContain(CANARY.memory);
    });

    it("keeps only the status of a provider error", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(providerFails);
        await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        const events = hoisted.posthogCapture.mock.calls.map((call) => call[0]);
        expect(events.length).toBeGreaterThan(0);
        for (const { properties } of events) {
            expect(properties).toMatchObject({ $ai_is_error: true, $ai_error: "provider_failed", error_status: 400 });
        }
        expect(everythingSent()).not.toContain(CANARY.provider);
    });

    it("says why a refusal happened in fixed words, and never copies what the provider wrote into its sentence, its param or its code (8 Dec)", async () => {
        const { admin, memory } = buildMocks();
        const echoes = [
            `OpenAI API error: 400 {"error":{"message":"Unsupported parameter: 'max_tokens'. ${CANARY.provider} ${CANARY.typed}","param":"${CANARY.provider}","code":"${CANARY.provider}"}}`,
            `OpenAI API error: 400 plain text refusal "param": "${CANARY.provider}", "code": "${CANARY.typed}" unsupported parameter`,
            `OpenAI API error: 400 {"error":{"message":"Unsupported parameter","param":"tools.${CANARY.provider}","code":"${CANARY.typed}`,
        ];
        for (const errorText of echoes) {
            hoisted.consoleLines.length = 0;
            hoisted.sentryCalls.length = 0;
            mockGenerateStream.mockImplementationOnce(async function* () {
                yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, errorText } };
            });
            await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
            const sent = everythingSent();
            expect(sent).toContain("a request field is refused");
            expect(sent).not.toContain(CANARY.provider);
            expect(sent).not.toContain(CANARY.typed);
        }
    });

    it("the alert for a key that keeps failing carries none of what the provider wrote in its sentence, param or code, nor what the person typed (CodeRabbit, 8 Dec)", async () => {
        const { admin, memory } = buildMocks();
        admin.getBotAiCredentials.mockResolvedValue({ ...provider, providerId: "key-abc", source: "own-key", keyOwnerId: "maker", keyAddressTyped: false });
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        const echoes = [
            `OpenAI API error: 400 {"error":{"message":"Unsupported parameter: 'max_tokens'. ${CANARY.provider} ${CANARY.typed}","param":"${CANARY.provider}","code":"${CANARY.provider}"}}`,
            `OpenAI API error: 400 plain text refusal "param": "${CANARY.provider}", "code": "${CANARY.typed}" unsupported parameter`,
            `OpenAI API error: 400 {"error":{"message":"Unsupported parameter","param":"tools.${CANARY.provider}","code":"${CANARY.typed}`,
        ];
        // Three failed replies in a row on the same key, through the same service: the third sends the alert
        for (const errorText of echoes) {
            mockGenerateStream.mockImplementationOnce(async function* () {
                yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, errorText } };
            });
            await drain(service.generateBotResponseStream("bot-1", 42, `Please read my mail ${CANARY.typed}`, `You are a bot. You remember: ${CANARY.memory}`, "key-abc", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm"));
        }
        const alerts = hoisted.sentryCalls.filter((call) => call[0] === "captureMessage");
        expect(alerts).toHaveLength(1);
        const sentAlert = JSON.stringify(alerts);
        expect(sentAlert).toContain("keep failing");
        for (const canary of Object.values(CANARY)) expect(sentAlert).not.toContain(canary);
        for (const canary of Object.values(CANARY)) expect(everythingSent()).not.toContain(canary);
    });

    it("keeps the words of a tool's error out of Sentry and the logs", async () => {
        const { admin, memory } = buildMocks();
        mockExecuteToolCall.mockRejectedValueOnce(new Error(`bad request for ${CANARY.toolResult}: ${CANARY.toolError}`));
        mockGenerateStream.mockImplementationOnce(callsTool("read_mail", { query: CANARY.toolArgs })).mockImplementationOnce(says("I could not read it."));
        await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        expect(hoisted.sentryCalls.some((call) => call[0] === "captureException")).toBe(true);
        const sent = everythingSent();
        expect(sent).not.toContain(CANARY.toolError);
        expect(sent).not.toContain("example.com");
        expect(sent).not.toContain(CANARY.toolArgs);
    });
});
