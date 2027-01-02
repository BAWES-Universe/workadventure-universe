/**
 * A make_artifact cut off at the reply's length limit (8 Dec, the Autonode page): the provider's own word that it was cut off, not the reply's
 * wording, decides. The words that end such a turn are held back; with nothing saved they are dropped, the Brick builds in parts once, and
 * a fixed line says so if that saves nothing either.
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
const uploadAttachmentWithLink = vi.hoisted(() => vi.fn());
vi.mock("../matrix/uploadAttachment", () => ({ uploadAttachmentWithLink, uploadAttachment: vi.fn() }));
vi.mock("../mcp/MCPConnector", () => ({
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
        listArtifactsInChat: vi.fn(async () => ({ artifacts: [], hidden: false })),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ""),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

const PAGE = JSON.stringify({ title: "Autonode", kind: "app", content: "<h1>half a page" });
const SMALL = JSON.stringify({ title: "Autonode", kind: "app", content: "<h1>first version</h1>" });

/** A round that ends in a make_artifact call, cut off at the longest reply (the file's text is half there). */
async function* makesCutOff() {
    yield { content: "", done: false, toolCalls: [{ id: "call_cut", name: "make_artifact", arguments: PAGE }] };
    yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 9000, latency: 10, error: false, truncated: true, finishReason: "length" } };
}
async function* makesSmall() {
    yield { content: "", done: false, toolCalls: [{ id: "call_small", name: "make_artifact", arguments: SMALL }] };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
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

const LIE = "The Autonode page is in this chat. Open the card and it runs full-screen.";

describe("AIService – a make cut off at the length limit is never reported as made (8 Dec)", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        vi.stubEnv("BOT_ARTIFACTS_ENABLED", "true");
        vi.stubEnv("UPLOADER_URL", "http://uploader.test");
        vi.stubEnv("BOT_SERVICE_TOKEN", "token");
        uploadAttachmentWithLink.mockReset().mockResolvedValue({ location: "https://files.example/chat-file/x.md?sig=1" });
        mockGenerateStream.mockReset();
        const mod = await import("../ai/AIService");
        AIService = mod.AIService;
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    const reply = (service: any, message = "make an Autonode page") =>
        drain(service.generateBotResponseStream("bot-1", 42, message, "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm"));
    const said = (chunks: any[]) => chunks.map((chunk) => chunk.content).join("");

    it("drops the words that would end the turn, tries once more in parts, and says nothing more when that saves", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(makesCutOff)
            .mockImplementationOnce(says(LIE))
            .mockImplementationOnce(makesSmall)
            .mockImplementationOnce(says("Here it is, built in two parts."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).not.toContain("is in this chat");
        expect(said(chunks)).toContain("Here it is, built in two parts.");
        expect(said(chunks)).not.toContain("No new version was saved.");
        expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        // The cut-off call is never saved: only the second try's small first version is
        expect(admin.makeArtifact.mock.calls[0][1]?.content ?? JSON.stringify(admin.makeArtifact.mock.calls[0])).toContain("first version");
        expect(mockGenerateStream).toHaveBeenCalledTimes(4);
        // The second try is asked in parts, and told nothing was said to them yet
        const asked = mockGenerateStream.mock.calls[2][2];
        expect(asked).toContain("make an Autonode page");
        expect(asked).toContain("cut off at the length limit");
        expect(asked).toContain("nothing has been said to them yet");
        expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
        expect(chunks[chunks.length - 1].done).toBe(true);
    });

    it("ends with the fixed line when the second try saves nothing either, and never shows the success story", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(makesCutOff)
            .mockImplementationOnce(says(LIE))
            .mockImplementationOnce(says("I couldn't make the Autonode page: it was too long to finish."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).not.toContain("is in this chat");
        // The second try's own words are held until it saves: with nothing saved only the fixed sentence and line are read
        expect(said(chunks)).not.toContain("too long to finish");
        expect(said(chunks)).toBe("I couldn't finish it: it was too long for one reply, even in parts.\n\nNo new version was saved.");
        expect(admin.makeArtifact).not.toHaveBeenCalled();
        expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
    });

    it("never shows the second try's words when it is cut off too: one fixed sentence and the fixed line", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(makesCutOff)
            .mockImplementationOnce(says(LIE))
            .mockImplementationOnce(makesCutOff)
            .mockImplementationOnce(says("Here is your Autonode page, open the card."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).not.toContain("is in this chat");
        expect(said(chunks)).not.toContain("Here is your Autonode page");
        expect(said(chunks)).toBe("I couldn't finish it: it was too long for one reply, even in parts.\n\nNo new version was saved.");
        expect(admin.makeArtifact).not.toHaveBeenCalled();
        expect(mockGenerateStream).toHaveBeenCalledTimes(4);
        expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
        expect(chunks[chunks.length - 1].done).toBe(true);
    });

    it("goes on when the cut-off arguments are beyond repair, instead of failing the reply (#2346)", async () => {
        const { admin, memory } = buildMocks();
        // jsonrepair throws on this one: a quote opened and never closed inside the page's own markup
        const broken = '{"title":"Tap","kind":"app","content":"<div class=\\"a\\">x</';
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_cut", name: "make_artifact", arguments: broken }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, latency: 10, error: false, truncated: true, finishReason: "length" } };
            })
            .mockImplementationOnce(says(LIE))
            .mockImplementationOnce(makesSmall)
            .mockImplementationOnce(says("Here it is."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(chunks[chunks.length - 1].metadata?.error).toBeFalsy();
        expect(said(chunks)).toContain("Here it is.");
        expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
    });

    it("saves nothing from a call whose reply broke off, however whole its arguments look (#1509)", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream
            .mockImplementationOnce(async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_broke", name: "make_artifact", arguments: SMALL }] };
                yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true } };
            })
            .mockImplementation(says("The page could not be saved."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(admin.makeArtifact).not.toHaveBeenCalled();
        const notes = chunks.flatMap((chunk) => chunk.toolStepResults ?? []).map((step: any) => step.note);
        expect(notes).toContain("The reply broke off. Nothing was saved");
    });

    describe("only a reply the provider finished, with arguments that came whole, writes anything (#2346)", () => {
        const round = (args: string, metadata: Record<string, unknown>) =>
            async function* () {
                yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "make_artifact", arguments: args }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false, truncated: false, ...metadata } };
            };

        it.each([
            ["the provider ends it with an error", SMALL, { finishReason: "error", whole: false }],
            ["the provider gives a reason it doesn't know", SMALL, { finishReason: "other", whole: false }],
            ["the stream ends with no reason at all", SMALL, { whole: false }],
            ["the arguments only close by repair", '{"title":"Autonode","kind":"app","content":"<style>a{b:c}', { finishReason: "tool_calls", whole: true }],
        ])("writes nothing when %s, makes no second call to write it, and says it broke off", async (_why, args, metadata) => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(round(args, metadata)).mockImplementation(says("The page is ready."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).not.toHaveBeenCalled();
            expect(mockGenerateStream).toHaveBeenCalledTimes(2);
            expect(said(chunks)).toBe("The reply broke off before it was finished. No new version was saved.");
        });

        it("saves from a provider that never says why it ended, when the stream closed and the arguments read as they came", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(round(SMALL, { whole: false, noReason: true })).mockImplementation(says("Done."));
            await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["are cut short", '{"title":"Autonode","kind":"app","content":"<h1>half'],
            ["would need any repair", '{"title":"Autonode","kind":"app","content":"<h1>one\ntwo</h1>"}'],
        ])("writes nothing from that provider when the arguments %s", async (_why, args) => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(round(args, { whole: false, noReason: true })).mockImplementation(says("Done."));
            await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).not.toHaveBeenCalled();
        });

        it("says so in Arabic to an Arabic message", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(round(SMALL, { whole: false })).mockImplementation(says("تم."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"), "اصنع لي صفحة");
            expect(said(chunks)).toBe("انقطع الرد قبل أن يكتمل. لم يُحفظ إصدار جديد.");
        });

        it("saves a whole file whose raw new lines a repair mends", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream
                .mockImplementationOnce(round('{"title":"Autonode","kind":"app","content":"<h1>one\ntwo</h1>"}', { finishReason: "tool_calls", whole: true }))
                .mockImplementation(says("Done."));
            await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        });
    });

    it("logs every write with what the call cost, never the file", async () => {
        const { admin, memory } = buildMocks();
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        mockGenerateStream.mockImplementationOnce(makesSmall).mockImplementationOnce(says("Here it is."));
        await reply(new AIService(memory, admin, "http://admin.local"));
        const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("make_artifact on"));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/saved; .* output tokens, .* on thinking, \d+s, finish /);
        expect(lines[0]).not.toContain("first version");
        log.mockRestore();
    });

    describe("a file written in parts (#2346)", () => {
        const LONG = { ...LIMITS, steps: 10 };
        const calls = (name: string, args: unknown) => async function* () {
            yield { content: "", done: false, toolCalls: [{ id: `call_${Math.random()}`, name, arguments: JSON.stringify(args) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        };
        const start = calls("make_artifact", { title: "Tap", kind: "app", content: "<h1>Tap</h1>\n<!-- [[PART: a]] -->\n<!-- [[PART: b]] -->" });
        /** The id the draft was given, read from what the model was told. */
        const draftId = () => /id (draft-[a-z0-9-]+)/.exec(JSON.stringify(mockGenerateStream.mock.calls.at(-1)))![1];
        const writes = (part: string, cut = false) => async function* () {
            yield { content: "", done: false, toolCalls: [{ id: `call_${part}`, name: "change_artifact", arguments: JSON.stringify({ id: draftId(), part, content: `<p>${part}</p>` }) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false, truncated: cut } };
        };

        it("saves it once when every part is written, and reports how far it got on the way", async () => {
            const { admin, memory } = buildMocks(LONG);
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(writes("a")).mockImplementationOnce(writes("b")).mockImplementationOnce(says("Here is your tap game."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
            expect(chunks.flatMap((chunk) => (chunk.build ? [[chunk.build.state, chunk.build.done, chunk.build.total]] : []))).toEqual([["building", 0, 2], ["building", 1, 2], ["done", 0, 0]]);
            expect(said(chunks)).toContain("Here is your tap game.");
            const steps = chunks.flatMap((chunk) => chunk.toolStepResults ?? []).map((step: any) => step.done);
            expect(steps).toContain("Planned 2 parts");
            expect(steps).toContain("Wrote part 1 of 2");
        });

        it("also says a file cut off in the same turn was not sent", async () => {
            const { admin, memory } = buildMocks(LONG);
            const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
            async function* fileCut() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(fileCut).mockImplementationOnce(says("Both are ready."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toContain("I couldn't finish Tap.");
            expect(said(chunks)).toContain("No file was sent.");
            expect(said(chunks)).not.toContain("Both are ready.");
        });

        const heardIn = (others: () => string[]) => ({
            isInSpace: vi.fn(() => true),
            getRoomUrl: vi.fn(() => "http://play.test/_/global/maps.test/m.tmj"),
            getFullConfig: vi.fn(() => undefined),
            getPersonForArtifacts: vi.fn(() => ({ signedIn: true, identifier: "uuid-1", name: "Khalid" })),
            sendChatMessage: vi.fn(),
            holdSpeech: vi.fn(),
            releaseSpeech: vi.fn(),
            othersWith: vi.fn(others),
        });

        it("names no unfinished file to someone who walked up while it was being written", async () => {
            const { admin, memory } = buildMocks(LONG);
            memory.getConversationContext = vi.fn(() => "");
            let others = ["uuid-sara"];
            const cut = writes("a", true);
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(async function* () {
                others = ["uuid-sara", "uuid-dan"];
                yield* cut();
            }).mockImplementationOnce(says("All done!"));
            const chunks: any[] = [];
            for await (const chunk of new AIService(memory, admin, "http://admin.local").generateBotResponseStream("bot-1", 42, "make Tap", "You are a bot.", "universe-ai", "space-1", "", heardIn(() => others), admin)) chunks.push(chunk);
            expect(said(chunks)).not.toContain("Tap");
            expect(said(chunks)).toContain("I couldn't finish it.");
            expect(chunks.filter((chunk) => chunk.build?.state === "unfinished")).toEqual([]);
        });

        it("starts no write that was still waiting its turn when the person stopped", async () => {
            const { admin, memory } = buildMocks(LONG);
            const stop = new AbortController();
            admin.makeArtifact.mockImplementation(async () => {
                stop.abort();
                return { artifact: { id: "art-1", title: "Board", kind: "app", makerName: "Scout" }, version: { number: 1, summary: null }, hidden: false };
            });
            const both = async function* () {
                yield { content: "", done: false, toolCalls: ["One", "Two"].map((title) => ({ id: `call_${title}`, name: "make_artifact", arguments: JSON.stringify({ title, kind: "app", content: `<h1>${title}</h1>` }) })) };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            };
            mockGenerateStream.mockImplementationOnce(both).mockImplementation(says("Done."));
            await drain(new AIService(memory, admin, "http://admin.local").generateBotResponseStream("bot-1", 42, "make two", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, stop.signal, undefined, "dm"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        });

        it("ends with one plain line, never a success story, when a part is cut off", async () => {
            const { admin, memory } = buildMocks(LONG);
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(writes("a")).mockImplementationOnce(writes("b", true)).mockImplementationOnce(says("All done, open the card!"));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).not.toHaveBeenCalled();
            expect(said(chunks)).toBe("I couldn't finish Tap. The part I finished is kept.");
            expect(chunks.filter((chunk) => chunk.build).at(-1).build).toMatchObject({ state: "unfinished", done: 1, total: 2 });
            // No second try from the start: what is written is kept
            expect(mockGenerateStream).toHaveBeenCalledTimes(4);
        });

        it("says the file is unfinished on a regeneration too, whatever it claimed", async () => {
            const { admin, memory } = buildMocks(LONG);
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(says("Made your artifact."));
            const chunks = await drain(new AIService(memory, admin, "http://admin.local").generateBotResponseStream("bot-1", 42, "make Tap", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, true));
            expect(said(chunks)).toBe("I couldn't finish Tap.");
        });

        it("says so in Arabic to an Arabic message when the model stops before the end", async () => {
            const { admin, memory } = buildMocks(LONG);
            mockGenerateStream.mockImplementationOnce(start).mockImplementationOnce(says("تم."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"), "اصنع لعبة النقر من فضلك");
            expect(said(chunks)).toBe("لم أتمكن من إكمال Tap.");
        });
    });

    it("lets held words out before the step of the next call, which proves they were narration", async () => {
        const { admin, memory } = buildMocks();
        const service = new AIService(memory, admin, "http://admin.local");
        const turn = { artifactTools: true, artifactSaved: false, artifactOwed: [{ tool: "make" as const }], guard: true };
        async function* stream() {
            yield { content: "Trying again in parts.", done: false };
            yield { content: "", done: false, toolSteps: [{ id: "next", doing: "Making an artifact" }] };
            yield { content: "", done: true, metadata: { tokensUsed: 1, latency: 1, error: false } };
        }
        const out: any[] = [];
        for await (const chunk of service["heldWhenCutOff"](stream(), turn, { dropped: false })) out.push(chunk);
        const words = out.findIndex((chunk) => chunk.content === "Trying again in parts.");
        const step = out.findIndex((chunk) => chunk.toolSteps);
        expect(words).toBeGreaterThanOrEqual(0);
        expect(words).toBeLessThan(step);
    });

    it("lets the words out when the Brick builds it in parts itself in the same turn", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(makesSmall).mockImplementationOnce(says("Made the page in two parts, open the card."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).toBe("Made the page in two parts, open the card.");
        expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        expect(mockGenerateStream).toHaveBeenCalledTimes(3);
    });

    it("holds the words when a later change is cut off even though an earlier make was saved in the same turn", async () => {
        const { admin, memory } = buildMocks();
        async function* changesCutOff() {
            yield { content: "", done: false, toolCalls: [{ id: "change_cut", name: "change_artifact", arguments: JSON.stringify({ id: "art-1", content: "<h1>half" }) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
        }
        mockGenerateStream
            .mockImplementationOnce(makesSmall)
            .mockImplementationOnce(changesCutOff)
            .mockImplementationOnce(says("Added the night sky too, open the card."))
            .mockImplementationOnce(says("I could not add the night sky."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).not.toContain("Added the night sky");
        expect(said(chunks)).toBe("I couldn't finish it: it was too long for one reply, even in parts.\n\nNo new version was saved.");
    });

    it("holds the same way whatever the bot's length-guard setting says (no switch on it)", async () => {
        const { admin, memory } = buildMocks({ ...LIMITS, guard: false });
        mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(says("Sorry, I could not."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).not.toContain(LIE);
        expect(said(chunks)).toContain("No new version was saved.");
    });

    it("never holds a turn where nothing was cut off", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(makesSmall).mockImplementationOnce(says("Made it, open the card."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        expect(said(chunks)).toBe("Made it, open the card.");
        expect(mockGenerateStream).toHaveBeenCalledTimes(2);
    });

    it("marks the failed step in plain words, not with the instruction meant for the Brick", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(says("Sorry, I could not."));
        const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
        const ended = chunks.flatMap((chunk) => chunk.toolStepResults ?? []);
        expect(ended).toContainEqual(expect.objectContaining({ id: "call_cut", ok: false, done: "Couldn't finish the artifact", note: "Too long for one reply. Nothing was saved" }));
        expect(JSON.stringify(ended)).not.toMatch(/build it in parts/i);
    });

    it("logs the cut-off with the tokens, the limit and the thinking, never the file", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(says("Sorry."));
        await reply(new AIService(memory, admin, "http://admin.local"));
        const line = warn.mock.calls.map((call) => String(call[0])).find((text) => text.includes("ran out of room"));
        expect(line).toBe("[AIService] Bot bot-1 ran out of room while writing make_artifact on deepseek-v4-flash (deepseek-flash): 16000 tokens used of 16000 allowed, 9000 on thinking");
        expect(line).not.toContain("half a page");
        warn.mockRestore();
    });

    describe("a file (make_file) cut off the same way", () => {
        const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
        const SMALL_FILE = JSON.stringify({ name: "Notes", format: "md", content: "# Notes\n\nShort." });
        async function* makesFileCutOff() {
            yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
            yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
        }
        async function* makesFileSmall() {
            yield { content: "", done: false, toolCalls: [{ id: "file_small", name: "make_file", arguments: SMALL_FILE }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        }
        const FILE_LIE = "Your notes file is ready, tap the card to open it.";

        it("drops the claim, tries once more in smaller files, and says nothing more when that is sent", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream
                .mockImplementationOnce(makesFileCutOff)
                .mockImplementationOnce(says(FILE_LIE))
                .mockImplementationOnce(makesFileSmall)
                .mockImplementationOnce(says("Made it as smaller files."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"), "make me a notes file");
            expect(said(chunks)).not.toContain("is ready");
            expect(said(chunks)).toContain("Made it as smaller files.");
            expect(said(chunks)).not.toContain("No file was sent.");
            expect(uploadAttachmentWithLink).toHaveBeenCalledTimes(1);
            expect(mockGenerateStream).toHaveBeenCalledTimes(4);
            const asked = mockGenerateStream.mock.calls[2][2];
            expect(asked).toContain("make me a notes file");
            expect(asked).toContain("nothing was sent and nothing has been said");
            expect(asked).not.toContain("make_artifact");
        });

        it("ends with one fixed sentence and \"No file was sent.\" when the second try is cut off too, never its words", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream
                .mockImplementationOnce(makesFileCutOff)
                .mockImplementationOnce(says(FILE_LIE))
                .mockImplementationOnce(makesFileCutOff)
                .mockImplementationOnce(says("Here is the file, tap the card."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toBe("I couldn't finish the file: it was too long for one reply, even in smaller files.\n\nNo file was sent.");
            expect(uploadAttachmentWithLink).not.toHaveBeenCalled();
            expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
        });

        it("ends with the fixed line alone when the second try says it plainly and sends nothing", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesFileCutOff).mockImplementationOnce(says(FILE_LIE)).mockImplementationOnce(says("I couldn't make that file."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toBe("I couldn't finish the file: it was too long for one reply, even in smaller files.\n\nNo file was sent.");
        });

        it("lets the words out when the Brick makes a smaller file itself in the same turn", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesFileCutOff).mockImplementationOnce(makesFileSmall).mockImplementationOnce(says("Made the notes file in parts."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toBe("Made the notes file in parts.");
            expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        });

        it("an artifact and a file both cut off in one turn: the second try is told about both, and both lines follow when neither is made", async () => {
            const { admin, memory } = buildMocks();
            async function* makesBothCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "call_cut", name: "make_artifact", arguments: PAGE }, { id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream
                .mockImplementationOnce(makesBothCutOff)
                .mockImplementationOnce(says("Both are ready, tap the cards."))
                .mockImplementationOnce(makesBothCutOff)
                .mockImplementationOnce(says("Here they are."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            const asked = mockGenerateStream.mock.calls[2][2];
            expect(asked).toContain("make_artifact");
            expect(asked).toContain("several smaller files");
            expect(said(chunks)).toBe("I couldn't finish them: it was too long for one reply, even in parts.\n\nNo new version was saved. No file was sent.");
            expect(said(chunks)).not.toContain("are ready");
        });

        it("an artifact and a file both cut off, the second try saves only the artifact: only the file's line follows", async () => {
            const { admin, memory } = buildMocks();
            async function* makesBothCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "call_cut", name: "make_artifact", arguments: PAGE }, { id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream
                .mockImplementationOnce(makesBothCutOff)
                .mockImplementationOnce(says("Both are ready."))
                .mockImplementationOnce(makesSmall)
                .mockImplementationOnce(says("Made the page; the file did not fit."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toBe("I couldn't finish the file: it was too long for one reply, even in smaller files.\n\nNo file was sent.");
        });

        it("holds the same way whatever the bot's length-guard setting says (no switch on it)", async () => {
            const { admin, memory } = buildMocks({ ...LIMITS, guard: false });
            mockGenerateStream.mockImplementationOnce(makesFileCutOff).mockImplementationOnce(says(FILE_LIE)).mockImplementationOnce(says("I couldn't make that file."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain(FILE_LIE);
            expect(said(chunks)).toContain("No file was sent.");
        });
    });

    describe("the second try's words and the writes it newly cuts off (CodeRabbit on #2211)", () => {
        const stable = (memory: any) => {
            const kept = { userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" };
            memory.getMemory = vi.fn(() => kept);
        };
        async function* changesCutOff() {
            yield { content: "", done: false, toolCalls: [{ id: "change_cut", name: "change_artifact", arguments: JSON.stringify({ id: "art-1", content: "<h1>half" }) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
        }

        it("never reads a success claim the second try makes without saving: only the fixed sentence and line", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(says("Made it! The page is ready, open the card."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain("Made it");
            expect(said(chunks)).toBe("I couldn't finish it: it was too long for one reply, even in parts.\n\nNo new version was saved.");
            expect(chunks.filter((chunk) => chunk.done)).toHaveLength(1);
        });

        it("a file cut off in the first try, a second try that claims it was sent and sends nothing: only the fixed sentence and line", async () => {
            const { admin, memory } = buildMocks();
            const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
            async function* fileCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream.mockImplementationOnce(fileCutOff).mockImplementationOnce(says("Done.")).mockImplementationOnce(says("Your notes file is ready, tap the card."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain("is ready");
            expect(said(chunks)).toBe("I couldn't finish the file: it was too long for one reply, even in smaller files.\n\nNo file was sent.");
        });

        it("a file that first gets cut off in the second try gets its fixed line, though the first try only cut off an artifact", async () => {
            const { admin, memory } = buildMocks();
            const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
            async function* fileCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream
                .mockImplementationOnce(makesCutOff)
                .mockImplementationOnce(says(LIE))
                .mockImplementationOnce(makesSmall)
                .mockImplementationOnce(fileCutOff)
                .mockImplementationOnce(says("Both are ready."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain("Both are ready");
            expect(said(chunks)).toBe("I couldn't finish the file: it was too long for one reply, even in smaller files.\n\nNo file was sent.");
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
        });

        it("an artifact that first gets cut off in the second try gets its fixed line, though the first try only cut off a file", async () => {
            const { admin, memory } = buildMocks();
            const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
            const SMALL_FILE = JSON.stringify({ name: "Notes", format: "md", content: "# Notes\n\nShort." });
            async function* fileCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            async function* fileSmall() {
                yield { content: "", done: false, toolCalls: [{ id: "file_small", name: "make_file", arguments: SMALL_FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            }
            mockGenerateStream
                .mockImplementationOnce(fileCutOff)
                .mockImplementationOnce(says("Done."))
                .mockImplementationOnce(fileSmall)
                .mockImplementationOnce(makesCutOff)
                .mockImplementationOnce(says("Both are ready."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain("Both are ready");
            expect(said(chunks)).toBe("I couldn't finish it: it was too long for one reply, even in parts.\n\nNo new version was saved.");
            expect(uploadAttachmentWithLink).toHaveBeenCalledTimes(1);
        });

        it("asking for an artifact that was already saved again does not make up for a change cut off after it", async () => {
            const { admin, memory } = buildMocks({ ...LIMITS, steps: 5 });
            stable(memory);
            mockGenerateStream
                .mockImplementationOnce(makesSmall)
                .mockImplementationOnce(changesCutOff)
                .mockImplementationOnce(makesSmall)
                .mockImplementationOnce(says("Added the night sky too, open the card."))
                .mockImplementationOnce(says("Sorry, I could not."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
            expect(said(chunks)).not.toContain("night sky");
            expect(said(chunks)).toContain("No new version was saved.");
        });

        it("asking for a file that was already sent again does not make up for a file cut off after it", async () => {
            const { admin, memory } = buildMocks({ ...LIMITS, steps: 5 });
            stable(memory);
            const SMALL_FILE = JSON.stringify({ name: "Notes", format: "md", content: "# Notes\n\nShort." });
            const OTHER_FILE = JSON.stringify({ name: "Other", format: "md", content: "# half a file" });
            const call = (id: string, args: string) =>
                async function* () {
                    yield { content: "", done: false, toolCalls: [{ id, name: "make_file", arguments: args }] };
                    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
                };
            async function* otherCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: OTHER_FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            mockGenerateStream
                .mockImplementationOnce(call("f1", SMALL_FILE))
                .mockImplementationOnce(otherCutOff)
                .mockImplementationOnce(call("f3", SMALL_FILE))
                .mockImplementationOnce(says("Both files are ready, tap the cards."))
                .mockImplementationOnce(says("Sorry, I could not."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(uploadAttachmentWithLink).toHaveBeenCalledTimes(1);
            expect(said(chunks)).not.toContain("Both files are ready");
            expect(said(chunks)).toContain("No file was sent.");
        });
    });

    describe("what a later save makes up for, and what a failed second try keeps (CodeRabbit's architecture notes on #2211)", () => {
        const stable = (memory: any) => {
            const kept: any = { userUuid: "test-uuid", dmRoomId: "!dm:matrix.test" };
            memory.getMemory = vi.fn(() => kept);
            return kept;
        };
        const CALC = JSON.stringify({ title: "Calculator", kind: "app", content: "<h1>calc</h1>" });
        const AUTONODE_PAGE = JSON.stringify({ title: "Autonode page", kind: "app", content: "<h1>in parts</h1>" });
        async function* makesCalculator() {
            yield { content: "", done: false, toolCalls: [{ id: "call_calc", name: "make_artifact", arguments: CALC }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        }
        async function* makesAutonodePage() {
            yield { content: "", done: false, toolCalls: [{ id: "call_page", name: "make_artifact", arguments: AUTONODE_PAGE }] };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        }
        async function* changesCutOff() {
            yield { content: "", done: false, toolCalls: [{ id: "change_cut", name: "change_artifact", arguments: JSON.stringify({ id: "art-1", content: "<h1>half" }) }] };
            yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
        }
        const failed = async function* () {
            yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 1, error: true } };
        };

        it("a save of another artifact does not make up for a make that was cut off", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(makesCalculator).mockImplementationOnce(says("The Autonode page is ready, open the card.")).mockImplementationOnce(says("Sorry."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(admin.makeArtifact).toHaveBeenCalledTimes(1);
            expect(said(chunks)).not.toContain("Autonode page is ready");
            expect(said(chunks)).toContain("No new version was saved.");
        });

        it("a make of the same page under a slightly different title does make up for it", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(makesAutonodePage).mockImplementationOnce(says("The Autonode page is ready, open the card."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).toBe("The Autonode page is ready, open the card.");
            expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        });

        it("a new make does not make up for a change that was cut off", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(changesCutOff).mockImplementationOnce(makesCalculator).mockImplementationOnce(says("Added the night sky, open the card.")).mockImplementationOnce(says("Sorry."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(said(chunks)).not.toContain("night sky");
            expect(said(chunks)).toContain("No new version was saved.");
        });

        it("a file made under another name does not make up for a file that was cut off", async () => {
            const { admin, memory } = buildMocks();
            const FILE = JSON.stringify({ name: "Notes", format: "md", content: "# half a file" });
            const OTHER = JSON.stringify({ name: "Budget", format: "md", content: "# Budget\n\nShort." });
            async function* notesCutOff() {
                yield { content: "", done: false, toolCalls: [{ id: "file_cut", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 16000, completionTokens: 16000, reasoningTokens: 100, latency: 10, error: false, truncated: true, finishReason: "length" } };
            }
            async function* makesBudget() {
                yield { content: "", done: false, toolCalls: [{ id: "file_budget", name: "make_file", arguments: OTHER }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            }
            mockGenerateStream.mockImplementationOnce(notesCutOff).mockImplementationOnce(makesBudget).mockImplementationOnce(says("Your notes file is ready, tap the card.")).mockImplementationOnce(says("Sorry."));
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(uploadAttachmentWithLink).toHaveBeenCalledTimes(1);
            expect(said(chunks)).not.toContain("notes file is ready");
            expect(said(chunks)).toContain("No file was sent.");
        });

        it("the second try's provider failing still delivers the file the first answer made, with the fixed line for the write that was cut off", async () => {
            const { admin, memory } = buildMocks();
            const kept = stable(memory);
            const FILE = JSON.stringify({ name: "Budget", format: "md", content: "# Budget\n\nShort." });
            async function* makesBudgetFile() {
                yield { content: "", done: false, toolCalls: [{ id: "file_budget", name: "make_file", arguments: FILE }] };
                yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
            }
            // The file is made in one round and waits in the reply's list of media, as it does in a direct message; a later round's page is cut off
            mockGenerateStream.mockImplementationOnce(makesBudgetFile).mockImplementationOnce(makesCutOff).mockImplementationOnce(says("All done.")).mockImplementationOnce(failed);
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(chunks.some((chunk) => chunk.metadata?.error)).toBe(false);
            expect(said(chunks)).toContain("No new version was saved.");
            expect(said(chunks)).not.toContain("All done.");
            // Not marked as failed, so the reply goes out with its file
            expect(kept.pendingMedia?.length ?? 0).toBe(1);
        });

        it("the second try's provider failing with nothing made still fails the reply, so the person can ask again", async () => {
            const { admin, memory } = buildMocks();
            mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(failed);
            const chunks = await reply(new AIService(memory, admin, "http://admin.local"));
            expect(chunks[chunks.length - 1].metadata?.error).toBe(true);
            expect(said(chunks)).not.toContain("No new version was saved.");
        });

        it("a computer job the first answer started stays in the reply that is delivered, and is confirmed only once it is", async () => {
            const { admin, memory } = buildMocks();
            const kept = stable(memory);
            const sent = vi.fn(async () => {});
            let sizeSeenBySecondTry = -1;
            mockGenerateStream
                .mockImplementationOnce(async function* () {
                    // The first answer started a job: its confirmation waits in this answer's queue
                    kept.computerConfirmations.add("job-1", sent, { state: "started", title: "Report" });
                    yield* makesCutOff();
                })
                .mockImplementationOnce(says(LIE))
                .mockImplementationOnce(async function* () {
                    sizeSeenBySecondTry = kept.computerConfirmations.size;
                    yield* says("Sorry.")();
                });
            await reply(new AIService(memory, admin, "http://admin.local"));
            expect(sizeSeenBySecondTry).toBe(1);
            expect(kept.computerConfirmations.notes()).toEqual([{ state: "started", title: "Report" }]);
            // Nothing is confirmed ahead of delivery
            expect(sent).not.toHaveBeenCalled();
            expect(kept.computerConfirmations.tell()).toHaveLength(1);
            await kept.computerConfirmations.deliver("$event");
            expect(sent).toHaveBeenCalledTimes(1);
        });
    });

    describe("what a voice bot may say", () => {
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
                    othersWith: vi.fn(() => []),
                },
            };
        };

        it("holds speech from the second try on, and says only what the second try says", async () => {
            const { admin, memory } = buildMocks();
            const { botClient, log } = heardBot();
            mockGenerateStream.mockImplementationOnce(makesCutOff).mockImplementationOnce(says(LIE)).mockImplementationOnce(says("I could not finish it."));
            const service = new AIService(memory, admin, "http://admin.local");
            const chunks: any[] = [];
            for await (const chunk of service.generateBotResponseStream("bot-1", 42, "make a page", "You are a bot.", "universe-ai", "space-1", "", botClient, admin)) {
                chunks.push(chunk);
                if (chunk.done) log.push("done");
            }
            expect(said(chunks)).not.toContain("is in this chat");
            const lastHold = log.lastIndexOf("hold");
            // Released once at the end, just before the done, and not before the second try began
            expect(log.slice(lastHold).filter((entry) => entry === "release")).toHaveLength(1);
            expect(log.indexOf("done")).toBe(log.lastIndexOf("release") + 1);
        });
    });
});
