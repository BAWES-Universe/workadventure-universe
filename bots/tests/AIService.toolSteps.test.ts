/**
 * The steps line of a direct message (#1545): which calls a reset names, in what words, and how each one ended.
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

describe("AIService – the steps a reply shows (#1545)", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        mockExecuteToolCall.mockReset();
        const mod = await import("../ai/AIService");
        AIService = mod.AIService;
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    const reply = (service: any) =>
        drain(service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm"));

    it("names each tool server call in plain words before it runs, then says how each ended", async () => {
        const { admin, memory } = buildMocks();
        mockExecuteToolCall.mockResolvedValueOnce({ content: [{ type: "text", text: "ok" }] }).mockRejectedValueOnce(new Error("daily limit reached"));
        mockGenerateStream
            .mockImplementationOnce(
                calls(
                    { id: "c1", name: "generate_music", args: { prompt: "upbeat 8-bit funk", api_key: "secret" } },
                    { id: "c2", name: "generate_music", args: { prompt: "same, meaner bass" } },
                    { id: "c3", name: "get_bot_position", args: {} }
                )
            )
            .mockImplementationOnce(says("Here it is."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        const reset = chunks.find((chunk) => chunk.toolSteps && chunk.reset);
        expect(reset.reset).toBe(true);
        // Moving around the map is not a step anyone waits for
        expect(reset.toolSteps).toEqual([
            { id: "c1", doing: "Using Make a song", done: "Used Make a song", detail: "upbeat 8-bit funk", group: "tool:generate_music", kind: "write" },
            { id: "c2", doing: "Using Make a song", done: "Used Make a song", detail: "same, meaner bass", group: "tool:generate_music", kind: "write" },
        ]);
        const ended = chunks.find((chunk) => chunk.toolStepResults);
        expect(ended).toMatchObject({ content: "", done: false });
        // A direct message also carries what each step sent, so a step can open to show it (#2061)
        expect(ended.toolStepResults).toEqual([
            { id: "c1", ok: true, at: expect.any(Number), shows: [{ label: "Prompt", text: "upbeat 8-bit funk" }] },
            { id: "c2", ok: false, note: "daily limit reached", at: expect.any(Number), shows: [{ label: "Prompt", text: "same, meaner bass" }] },
        ]);
        expect(chunks.indexOf(ended)).toBeGreaterThan(chunks.indexOf(reset));
        expect(chunks.map((chunk) => chunk.content).join("")).toBe("Here it is.");
    });

    it("passes on what a call says about its own step while it is still out", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(calls({ id: "c1", name: "generate_music", args: { prompt: "funk" } })).mockImplementationOnce(says("Here it is."));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        let land: () => void = () => undefined;
        // The call is still out when it says so: the update must arrive before it lands
        vi.spyOn(service, "executeToolCalls").mockImplementation((async (...args: any[]) => {
            args[args.length - 1]({ id: "c1", doing: "Checking whether it ran" });
            await new Promise<void>((resolve) => (land = resolve));
            return [{ id: "c1", name: "generate_music", result: { content: [{ type: "text", text: "ok" }] } }];
        }) as never);
        const chunks: any[] = [];
        for await (const chunk of service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm")) {
            chunks.push(chunk);
            if (chunk.toolStepUpdates) land();
        }
        const said = chunks.find((chunk) => chunk.toolStepUpdates);
        expect(said).toEqual({ content: "", done: false, toolStepUpdates: [{ id: "c1", doing: "Checking whether it ran" }] });
        expect(chunks.indexOf(said)).toBeLessThan(chunks.indexOf(chunks.find((chunk) => chunk.toolStepResults)));
    });

    it("shows reading a page, one of our own tools, in its own words", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "r1", name: "read_web_page", args: { url: "notaurl" } }))
            .mockImplementationOnce(says("Done."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        expect(chunks.find((chunk) => chunk.toolSteps && chunk.reset).toolSteps).toEqual([
            { id: "r1", doing: "Reading a page", done: "Read a page", detail: "notaurl", group: "page", kind: "read" },
        ]);
    });

    it("ends the Reading step of a Universe share address, which ran as read_artifact, with how the read went", async () => {
        vi.stubEnv("BOT_ARTIFACTS_ENABLED", "true");
        const { admin, memory } = buildMocks();
        admin.orbitUrls = () => ["https://orbit.example"];
        // Orbit refuses it: the step must end as not done, never be left for the line to call done
        admin.readArtifact = vi.fn(async () => { throw Object.assign(new Error("No such artifact."), { status: 404 }); });
        const id = "0b7c1d2e-1111-4222-8333-944455556666";
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "r1", name: "read_web_page", args: { url: `https://orbit.example/a/${id}` } }))
            .mockImplementationOnce(says("I couldn't open it."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        expect(chunks.find((chunk) => chunk.toolSteps && chunk.reset).toolSteps).toEqual([expect.objectContaining({ id: "r1", group: "page" })]);
        expect(chunks.find((chunk) => chunk.toolStepResults).toolStepResults).toEqual([expect.objectContaining({ id: "r1", ok: false })]);
    });

    it("ends calls the bot announced but never ran, once it reached its step limit, as not done", async () => {
        const { admin, memory } = buildMocks();
        admin.getBotAiCredentials.mockResolvedValue({ ...provider, limits: { steps: 1 } });
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "c1", name: "generate_music", args: { prompt: "funk" } }))
            .mockImplementationOnce(calls({ id: "c2", name: "generate_music", args: { prompt: "disco" } }))
            .mockImplementation(says("Here is the first one."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));

        const announced = chunks.filter((chunk) => chunk.toolSteps && chunk.reset).flatMap((chunk) => chunk.toolSteps.map((step: any) => step.id));
        expect(announced).toEqual(["c1", "c2"]);
        const results = chunks.filter((chunk) => chunk.toolStepResults).flatMap((chunk) => chunk.toolStepResults);
        expect(results).toMatchObject([
            { id: "c1", ok: true },
            { id: "c2", ok: false, note: "Not run: the Brick reached its step limit" },
        ]);
        expect(mockExecuteToolCall).toHaveBeenCalledTimes(1);
    });

    it("never says a retry's round asked GitHub when it ran other tools only, or when the step limit dropped its calls", async () => {
        for (const isRetry of [true, false]) {
            const { admin, memory } = buildMocks();
            admin.getBotAiCredentials.mockResolvedValue({ ...provider, limits: { steps: 1 } });
            mockExecuteToolCall.mockReset();
            mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
            mockGenerateStream.mockReset();
            mockGenerateStream
                .mockImplementationOnce(calls({ id: "c1", name: "generate_music", args: { prompt: "funk" } }))
                .mockImplementationOnce(calls({ id: "c2", name: "generate_music", args: { prompt: "disco" } }))
                .mockImplementation(says("Here is the first one."));
            const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
            const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, isRetry));
            // Two resets (c1 ran, c2 was dropped by the step limit), and neither round asked GitHub
            expect(chunks.filter((chunk) => chunk.reset && chunk.toolSteps).length).toBe(2);
            expect(mockExecuteToolCall).toHaveBeenCalledTimes(1);
            // No word that a round ran at all: only a round that asked GitHub may clear an older card (Opus L1 on 7925c33f)
            expect(chunks.filter((chunk) => chunk.gitHubRan || chunk.toolsRan)).toEqual([]);
        }
    });

    it("says a retry's round that asked GitHub ran, after it ran, and never outside a retry", async () => {
        const { MCPConnector } = await import("../mcp/MCPConnector");
        for (const isRetry of [true, false]) {
            const { admin, memory } = buildMocks();
            (MCPConnector.discoverToolsWithMapping as any).mockResolvedValueOnce({
                tools: [{ type: "function", function: { name: "github_list_files", description: "Lists files", parameters: {} } }],
                toolServerMap: new Map([["github_list_files", { serverId: "s1", serverUrl: "https://orbit.test/mcp", authType: "none", title: "GitHub" }]]),
            });
            mockExecuteToolCall.mockReset();
            mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "README.md" }] });
            mockGenerateStream.mockReset();
            mockGenerateStream
                .mockImplementationOnce(calls({ id: "g1", name: "github_list_files", args: { repo: "acme/tools" } }))
                .mockImplementation(says("It has a readme."));
            const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
            const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "what is in it", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, isRetry));
            const ran = chunks.filter((chunk) => chunk.gitHubRan);
            expect(mockExecuteToolCall).toHaveBeenCalledTimes(1);
            expect(ran.length).toBe(isRetry ? 1 : 0);
            if (isRetry) {
                expect(ran[0]).toEqual({ content: "", done: false, gitHubRan: true });
                const reset = chunks.find((chunk) => chunk.reset && chunk.toolSteps);
                expect(chunks.indexOf(ran[0])).toBeGreaterThan(chunks.indexOf(reset));
            }
        }
    });

    it("never says a retry's round ran GitHub when the gate refused its GitHub call or the call waits for an OK", async () => {
        const { MCPConnector } = await import("../mcp/MCPConnector");
        for (const how of ["refused", "waits"] as const) {
            const { admin, memory } = buildMocks();
            (MCPConnector.discoverToolsWithMapping as any).mockResolvedValueOnce({
                tools: [{ type: "function", function: { name: "github_create_issue", description: "Opens an issue", parameters: {} } }],
                toolServerMap: new Map([["github_create_issue", { serverId: "s1", serverUrl: "https://orbit.test/mcp", authType: "none", title: "GitHub" }]]),
            });
            mockExecuteToolCall.mockReset();
            mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "opened" }] });
            mockGenerateStream.mockReset();
            mockGenerateStream
                .mockImplementationOnce(calls({ id: "g1", name: "github_create_issue", args: { repo: "acme/tools", title: "Bug" } }))
                .mockImplementation(says("I asked for your OK."));
            const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
            (service as any).toolGate.decide = async () =>
                how === "refused" ? { kind: "refuse", why: "off", line: "That is off for this Brick." } : { kind: "ask", heading: "makesNew" };
            // The card that asks for the OK is shown; the call waits there and is not sent in this reply
            (service as any).askForOk = async () => ({ kind: "result", result: { summary: "Waiting for the person's OK on a card." } });
            const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "open an issue", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, true));
            expect(mockExecuteToolCall).not.toHaveBeenCalled();
            // No GitHub call went out, so GitHub's earlier "no" (and its card) still stands (CodeRabbit on db226c08)
            expect(chunks.filter((chunk) => chunk.gitHubRan || chunk.toolsRan)).toEqual([]);
        }
    });

    it("says a retry's App batch ran GitHub only when its GitHub action was sent, not when only another action ran", async () => {
        const { MCPConnector } = await import("../mcp/MCPConnector");
        for (const gitHub of ["refused", "waits", "runs"] as const) {
            const { admin, memory } = buildMocks();
            (MCPConnector.discoverToolsWithMapping as any).mockResolvedValueOnce({
                tools: [{ type: "function", function: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", description: "Runs App actions", parameters: {} } }],
                toolServerMap: new Map([["COMPOSIO_MULTI_EXECUTE_TOOL", { serverId: "s1", serverUrl: "https://apps.test/mcp", authType: "none", title: "Apps", readyMade: true, orbitUrl: "https://orbit.test" }]]),
            });
            mockExecuteToolCall.mockReset();
            mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
            mockGenerateStream.mockReset();
            mockGenerateStream
                .mockImplementationOnce(
                    calls({
                        id: "b1",
                        name: "COMPOSIO_MULTI_EXECUTE_TOOL",
                        args: { tools: [{ tool_slug: "GITHUB_CREATE_AN_ISSUE", arguments: { title: "Bug" } }, { tool_slug: "SLACK_SEND_MESSAGE", arguments: { text: "hi" } }] },
                    })
                )
                .mockImplementation(says("Done."));
            const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
            const decisionOf = (slug: string) =>
                slug.startsWith("GITHUB_")
                    ? gitHub === "refused"
                        ? { kind: "refuse", why: "off", line: "That is off for this Brick." }
                        : gitHub === "waits"
                          ? { kind: "ask", heading: "makesNew" }
                          : { kind: "run", heading: "makesNew" }
                    : { kind: "run", heading: "deletesOrSends" };
            (service as any).toolGate.split = async (call: { args: { tools: Array<{ tool_slug: string; arguments: Record<string, unknown> }> } }) => ({
                kind: "parts",
                policyRevision: 1,
                parts: call.args.tools.map((item, index) => ({
                    slug: item.tool_slug,
                    args: item.arguments,
                    index,
                    raw: item,
                    title: item.tool_slug,
                    heading: decisionOf(item.tool_slug).heading ?? "deletesOrSends",
                    decision: decisionOf(item.tool_slug),
                })),
            });
            (service as any).askForOk = async () => ({ kind: "result", result: { summary: "Waiting for the person's OK on a card." } });
            (service as any).checkHowMany = async () => ({ kind: "run" });
            (service as any).toolGate.appPolicy = async () => null;
            const chunks = await drain(service.generateBotResponseStream("bot-1", 42, "file it and tell the team", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, true));
            // The Slack action ran in every case; GitHub's only when it was let through
            expect(mockExecuteToolCall).toHaveBeenCalled();
            const sent = mockExecuteToolCall.mock.calls.map((call) => JSON.stringify(call));
            expect(sent.some((call) => call.includes("SLACK_SEND_MESSAGE"))).toBe(true);
            expect(sent.some((call) => call.includes("GITHUB_CREATE_AN_ISSUE"))).toBe(gitHub === "runs");
            expect(chunks.filter((chunk) => chunk.gitHubRan).length).toBe(gitHub === "runs" ? 1 : 0);
        }
    });

    it("announces a call the moment its name is known, while its arguments are still coming in", async () => {
        const { admin, memory } = buildMocks();
        const events: string[] = [];
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "Let me make that.", done: false };
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "generate_music", arguments: "" }] };
                events.push("the arguments keep coming");
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "", arguments: '{"prompt":"upbeat' }] };
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "", arguments: ' funk"}' }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(says("Here it is."));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        const chunks: any[] = [];
        for await (const chunk of service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm")) {
            if (chunk.toolSteps) events.push(chunk.reset ? "reset" : "begun");
            chunks.push(chunk);
        }
        // The line starts before the rest of the call has arrived; the reset that follows has the complete call
        expect(events).toEqual(["begun", "the arguments keep coming", "reset"]);
        const begun = chunks.find((chunk) => chunk.toolSteps && !chunk.reset);
        expect(begun).toMatchObject({ content: "", done: false });
        expect(begun.toolSteps).toEqual([{ id: "c1", doing: "Using Make a song", done: "Used Make a song", group: "tool:generate_music", kind: "write" }]);
        const reset = chunks.find((chunk) => chunk.toolSteps && chunk.reset);
        expect(reset.toolSteps[0]).toMatchObject({ id: "c1", detail: "upbeat funk" });
    });

    it("starts the line when a provider says a call began (Claude's block start), then runs the complete call once, announced once", async () => {
        const { admin, memory } = buildMocks();
        const events: string[] = [];
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "generate_music", arguments: "", began: true }] };
                events.push("the page is being written");
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "generate_music", arguments: '{"prompt":"upbeat funk"}' }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(says("Here it is."));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        const chunks: any[] = [];
        for await (const chunk of service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm")) {
            if (chunk.toolSteps) events.push(chunk.reset ? "reset" : "begun");
            chunks.push(chunk);
        }
        // Announced once, before the complete call; the reset that starts the run carries the complete call
        expect(events).toEqual(["begun", "the page is being written", "reset"]);
        expect(chunks.find((chunk) => chunk.toolSteps && !chunk.reset).toolSteps).toEqual([
            { id: "c1", doing: "Using Make a song", done: "Used Make a song", group: "tool:generate_music", kind: "write" },
        ]);
        expect(chunks.find((chunk) => chunk.toolSteps && chunk.reset).toolSteps[0]).toMatchObject({ id: "c1", detail: "upbeat funk" });
        expect(mockExecuteToolCall).toHaveBeenCalledTimes(1);
        expect(mockExecuteToolCall.mock.calls[0].flat().some((value) => JSON.stringify(value).includes("upbeat funk"))).toBe(true);
    });

    it("runs nothing for a call that only began: a stream that broke before the call was complete leaves no call behind", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "c1", name: "generate_music", arguments: "", began: true }] };
                yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 500 } };
            })
            .mockImplementation(says("Sorry."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        expect(mockExecuteToolCall).not.toHaveBeenCalled();
        // Its step does not end as done: it is told it did not run
        expect(chunks.filter((chunk) => chunk.toolStepResults).flatMap((chunk) => chunk.toolStepResults)).toEqual([
            { id: "c1", ok: false, note: "Not run: the reply was cut off before it was ready" },
        ]);
    });

    it("starts the line for a later round's call that began", async () => {
        const { admin, memory } = buildMocks();
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "c1", name: "generate_music", args: { prompt: "funk" } }))
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "c2", name: "generate_music", arguments: "", began: true }] };
                yield { content: "", done: false, toolCalls: [{ id: "c2", name: "generate_music", arguments: '{"prompt":"disco"}' }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementation(says("Both made."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        const begun = chunks.filter((chunk) => chunk.toolSteps && !chunk.reset).flatMap((chunk) => chunk.toolSteps.map((step: any) => step.id));
        expect(begun).toEqual(["c1", "c2"]);
        expect(mockExecuteToolCall).toHaveBeenCalledTimes(2);
    });

    it("shows looking for an artifact from earlier in the chat as a step (game #2173)", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "l1", name: "list_artifacts", args: {} }))
            .mockImplementationOnce(says("Done."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        expect(chunks.find((chunk) => chunk.toolSteps && chunk.reset).toolSteps).toEqual([
            { id: "l1", doing: "Looking for an artifact", done: "Looked for an artifact", group: "list_artifacts", kind: "search" },
        ]);
    });

    it("starts the line for an OpenAI-style call at its first piece (id and name), though later pieces carry no id", async () => {
        const { admin, memory } = buildMocks();
        const events: string[] = [];
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                // What OpenAIProvider yields: the first delta names the call, the next ones only add arguments (the id is undefined)
                yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "generate_music", arguments: "" }] };
                events.push("the arguments keep coming");
                yield { content: "", done: false, toolCalls: [{ id: undefined, name: "", arguments: '{"prompt":"upbeat' }] };
                yield { content: "", done: false, toolCalls: [{ id: undefined, name: "", arguments: ' funk"}' }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(says("Here it is."));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        for await (const chunk of service.generateBotResponseStream("bot-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm")) {
            if (chunk.toolSteps) events.push(chunk.reset ? "reset" : "begun");
        }
        expect(events).toEqual(["begun", "the arguments keep coming", "reset"]);
    });

    it("announces nothing for a call without a name, or one the line does not show", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "n1", name: "", arguments: "{}" }] };
                yield { content: "", done: false, toolCalls: [{ id: "p1", name: "get_bot_position", arguments: "{}" }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementationOnce(says("Done."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        expect(chunks.filter((chunk) => chunk.toolSteps && !chunk.reset)).toEqual([]);
    });

    it("announces the calls of a later round when they begin too", async () => {
        const { admin, memory } = buildMocks();
        mockExecuteToolCall.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
        mockGenerateStream
            .mockImplementationOnce(calls({ id: "c1", name: "generate_music", args: { prompt: "funk" } }))
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "c2", name: "generate_music", arguments: "" }] };
                yield { content: "", done: false, toolCalls: [{ id: "c2", name: "", arguments: '{"prompt":"disco"}' }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            })
            .mockImplementation(says("Both made."));
        const chunks = await reply(openToolGate(new AIService(memory, admin, "http://admin.local")));
        const begun = chunks.filter((chunk) => chunk.toolSteps && !chunk.reset).flatMap((chunk) => chunk.toolSteps.map((step: any) => step.id));
        expect(begun).toEqual(["c1", "c2"]);
    });
});
