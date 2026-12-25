/**
 * A Brick's reply is always asked about by who it is for (game #2005, audit on #2023): never on what this server happens to
 * remember about where the Brick stands. Orbit says whether the asker is its owner; for anyone else the owner's apps, files and
 * computer stay out of the reply, and a Brick Orbit has nobody to serve for them (not visiting) does not answer on any key.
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
vi.mock("../ai/AIProviderRegistry", () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
        getOrCreateProvider: mockGetOrCreateProvider,
        supportsVision: vi.fn(() => false),
    })),
}));
vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));
vi.mock("../mcp/MCPConnector", () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn(async () => ({
            tools: [{ type: "function", function: { name: "generate_music", description: "Makes a song", parameters: {} } }],
            toolServerMap: new Map([["generate_music", { serverId: "s1", serverUrl: "https://music.test/mcp", authType: "none", title: "Make a song" }]]),
        })),
        executeToolCall: vi.fn(),
        clearCache: vi.fn(),
    },
    toolTimeoutMs: vi.fn(() => 60_000),
}));

const OWNER = "uuid-owner";
const OTHER = "uuid-other";

const served = (over: Record<string, unknown> = {}) => ({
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
    ...over,
});

function build(talker: string | undefined, orbit: (botId: string, asker?: { asker: string; roomUrl?: string }) => unknown) {
    const admin: any = {
        isConfigured: () => true,
        getAIProviderCredentials: vi.fn().mockResolvedValue(served()),
        getBotAiCredentials: vi.fn(async (botId: string, asker?: { asker: string; roomUrl?: string }) => orbit(botId, asker)),
        computerIsOn: vi.fn(async () => false),
        appsOfferableFor: vi.fn(async () => null),
        brickOffersFor: vi.fn(async () => null),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: talker, dmRoomId: "!dm:matrix.test" })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ""),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

async function* says() {
    yield { content: "Hi!", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}

const toolNamesSent = () => ((mockGenerateStream.mock.calls[0]?.[4] ?? []) as any[]).map((tool) => tool?.function?.name);
const promptSent = () => String(mockGenerateStream.mock.calls[0]?.[1] ?? "");

describe("a Brick's reply is asked about by who it is for, wherever this server thinks the Brick is", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        mockGenerateStream.mockImplementation(says);
        const mod = await import("../ai/AIService");
        AIService = mod.AIService;
    });
    afterEach(() => vi.resetModules());

    const reply = (service: any, channel: "dm" | "world" = "dm") =>
        drain(service.generateBotResponseStream("brick-1", 42, "make me a song", "You are a bot.", "universe-ai", "!dm:matrix.test", "", undefined, undefined, undefined, undefined, channel));

    const ownersBrick = { isDefault: false, deleted: false };

    it("a Brick off any map (never put on this server's map, or the server restarted), asked by someone who is not its owner: Orbit is asked about them, and the owner's apps, files and computer stay out", async () => {
        const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        await reply(service);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER });
        expect(toolNamesSent()).not.toContain("generate_music");
        expect(promptSent()).toContain("NOT TO THIS PERSON");
    });

    it("the same Brick asked by its owner: Orbit is asked, says nothing of others, and the owner's apps are there", async () => {
        const { admin, memory } = build(OWNER, () => served());
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        await reply(service);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OWNER });
        expect(toolNamesSent()).toContain("generate_music");
        expect(promptSent()).not.toContain("NOT TO THIS PERSON");
    });

    it("what a teammate is served sets nothing other people's replies read: their own key's limits stay theirs", async () => {
        const limits = { replyTokens: 16000, steps: 2, continuations: 1, messages: 200, readChars: 90000, waitSeconds: 120, artifactBytes: 1048576, artifactVersions: 0, artifactSaveSeconds: 60, guard: true };
        const { admin, memory } = build(OTHER, () => served({ forOthers: true, member: { part: "uses" }, limits }));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        const chat: any = { userUuid: OTHER, dmRoomId: "!dm:matrix.test" };
        memory.getMemory.mockImplementation(() => chat);
        await reply(service);
        expect(memory.setHistoryWindow).not.toHaveBeenCalled();
        // Their own replies read on what was served for them, before anyone else has set a thing; nobody else's do
        expect(service.botLimitsFor("brick-1", 42)).toMatchObject({ messages: 200, readChars: 90000 });
        expect(service.readCharsFor("brick-1")).not.toBe(90000);
        const owner = build(OWNER, () => served({ limits }));
        const theirs = openToolGate(new AIService(owner.memory, owner.admin, "http://admin.local"));
        theirs.noteBrick("brick-1", ownersBrick);
        await reply(theirs);
        expect(owner.memory.setHistoryWindow).toHaveBeenCalledWith("brick-1", 200);
    });

    it("a teammate's first reply reads the history their own limits give, and a file before it is read on them too", async () => {
        const limits = { replyTokens: 16000, steps: 2, continuations: 1, messages: 200, readChars: 90000, waitSeconds: 120, artifactBytes: 1048576, artifactVersions: 0, artifactSaveSeconds: 60, guard: true };
        const { admin, memory } = build(OTHER, () => served({ forOthers: true, member: { part: "uses" }, limits }));
        const chat: any = { userUuid: OTHER, dmRoomId: "!dm:matrix.test" };
        memory.getMemory.mockImplementation(() => chat);
        memory.windowFor = vi.fn(() => chat.replyLimits?.messages ?? 20);
        memory.getConversationContext = vi.fn(() => (chat.replyLimits ? "HISTORY-OF-200" : "HISTORY-OF-20"));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        await drain(service.generateBotResponseStream("brick-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "HISTORY-OF-20", undefined, undefined, undefined, undefined, "dm"));
        const sent = JSON.stringify(mockGenerateStream.mock.calls[0]);
        expect(sent).toContain("HISTORY-OF-200");
        expect(sent).not.toContain("HISTORY-OF-20\"");

        delete chat.replyLimits;
        await service.readyReplyLimits("brick-1", 42, "universe-ai", "dm");
        expect(service.readCharsFor("brick-1", 42)).toBe(90000);

        // Words built on other limits, as a reply asked again is handed, are built on theirs
        mockGenerateStream.mockClear();
        await drain(service.generateBotResponseStream("brick-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "HISTORY-OF-20", undefined, undefined, undefined, undefined, "dm"));
        expect(JSON.stringify(mockGenerateStream.mock.calls[0])).toContain("HISTORY-OF-200");

        // The early question failing reads no more than the Brick's own, whatever was last served for them
        const own = service.readCharsFor("brick-1");
        chat.replyLimits = { readChars: own + 1000 };
        admin.getBotAiCredentials.mockRejectedValueOnce(new Error("Orbit is away"));
        await expect(service.readyReplyLimits("brick-1", 42, "universe-ai", "dm", OTHER)).resolves.toMatchObject({ readChars: own });

        // With no chat remembered yet the limits are still asked for, about the person named, and given to the reader
        memory.getMemory.mockImplementation(() => null);
        admin.getBotAiCredentials.mockClear();
        await expect(service.readyReplyLimits("brick-1", 42, "universe-ai", "dm", OTHER)).resolves.toMatchObject({ readChars: 90000 });
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER });
    });

    it("someone no longer a teammate reads on the Brick's limits from that reply", async () => {
        const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
        const chat: any = { userUuid: OTHER, dmRoomId: "!dm:matrix.test", replyLimits: { messages: 200 } };
        memory.getMemory.mockImplementation(() => chat);
        memory.getConversationContext = vi.fn(() => (chat.replyLimits ? "HISTORY-OF-200" : "HISTORY-OF-20"));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        await drain(service.generateBotResponseStream("brick-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "HISTORY-OF-200", undefined, undefined, undefined, undefined, "dm"));
        expect(JSON.stringify(mockGenerateStream.mock.calls[0])).not.toContain("HISTORY-OF-200");
        expect(chat.replyLimits).toBeUndefined();

        // The same reply asked again is handed the words the first try was built from
        chat.hadReplyLimits = true;
        mockGenerateStream.mockClear();
        await drain(service.generateBotResponseStream("brick-1", 42, "hello", "You are a bot.", "universe-ai", "!dm:matrix.test", "HISTORY-OF-200", undefined, undefined, undefined, undefined, "dm", undefined, undefined, undefined, true));
        expect(JSON.stringify(mockGenerateStream.mock.calls[0])).not.toContain("HISTORY-OF-200");
    });

    it("a person this server cannot name is asked about as 'unknown', and is never taken for the owner", async () => {
        const { admin, memory } = build(undefined, () => served({ forOthers: true }));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        await reply(service);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: "unknown" });
        expect(toolNamesSent()).not.toContain("generate_music");
    });

    it("a Brick Orbit has nobody to serve for (it is not visiting): it does not answer, falls back to no provider by id, and calls no AI", async () => {
        const { admin, memory } = build(OTHER, () => null);
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        const chunks = await reply(service);
        expect(admin.getAIProviderCredentials).not.toHaveBeenCalled();
        expect(mockGenerateStream).not.toHaveBeenCalled();
        expect(chunks.map((chunk) => chunk.content).join("")).toContain("Ask my owner");
    });

    it("a Brick on this server's map keeps sending its room, and a flag from Orbit strips the tools even if this server thought the talker was its owner", async () => {
        const { admin, memory } = build(OWNER, () => served({ forOthers: true }));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play.test/_/a/b/c.tmj" });
        await reply(service, "world");
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OWNER, roomUrl: "https://play.test/_/a/b/c.tmj", nearby: true });
        expect(toolNamesSent()).not.toContain("generate_music");
    });

    describe("a Brick that lives in a room: who each answer is asked as, and the turn that is still under way when it is taken out (Dev desk on #2055)", () => {
        const HOME_ROOM = "https://play.test/_/a/b/c.tmj";
        const homedService = (admin: any, memory: any) => {
            const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
            service.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: HOME_ROOM });
            return service;
        };

        it("(1) someone who is not its owner is asked as themselves, with the room, and gets none of the owner's things", async () => {
            const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
            await reply(homedService(admin, memory), "world");
            expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER, roomUrl: HOME_ROOM, nearby: true });
            expect(toolNamesSent()).not.toContain("generate_music");
        });

        it("(2) its owner is asked as the owner", async () => {
            const { admin, memory } = build(OWNER, () => served());
            await reply(homedService(admin, memory), "world");
            expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OWNER, roomUrl: HOME_ROOM, nearby: true });
        });

        it("(3) a person who cannot be named is asked about as 'unknown', never as the owner", async () => {
            const { admin, memory } = build(undefined, () => served({ forOthers: true }));
            await reply(homedService(admin, memory), "world");
            expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: "unknown", roomUrl: HOME_ROOM, nearby: true });
        });

        it("(4) its own business, with nobody named, is asked as its owner", async () => {
            const { admin, memory } = build(OWNER, () => served());
            mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
            await homedService(admin, memory).quickGenerate("universe-ai", "sys", "prompt", "brick-1");
            expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OWNER });
        });

        it("taken out while it is answering someone else: the small calls the turn still makes are asked about that person, and never fall back to the owner's key", async () => {
            const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
            mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
            const service = homedService(admin, memory);
            // The room is read again and the Brick is gone from it, in the middle of the turn
            service.noteRoomBrick("brick-1", undefined);
            admin.getBotAiCredentials.mockClear();
            await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER);
            await service.quickClassify("universe-ai", "task", "message", "brick-1", OTHER);
            // (the second call may be served from what Orbit just said for that same person)
            expect(admin.getBotAiCredentials).toHaveBeenCalled();
            // The sorting of a mid-reply message is about words said nearby; with no room known, Orbit counts no lend
            expect(admin.getBotAiCredentials.mock.calls.length).toBeLessThanOrEqual(2);
            for (const [botId, who] of admin.getBotAiCredentials.mock.calls) expect([botId, (who as { asker?: string }).asker]).toEqual(["brick-1", OTHER]);
            expect(admin.getAIProviderCredentials).not.toHaveBeenCalled();
        });
    });

    it("a bot that is no Brick is asked about as it always was, with no asker", async () => {
        const { admin, memory } = build(OTHER, () => served());
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        await reply(service);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1");
        expect(toolNamesSent()).toContain("generate_music");
    });

    it("a small call that names nobody is the Brick's own business: asked as its owner, so Orbit never has to guess (the owner's tool headings)", async () => {
        const { admin, memory } = build(OWNER, (_botId, asker) => (asker?.asker === "orbit-owner-id" ? served() : null));
        mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "a heading" })) });
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("brick-1", { isDefault: false, deleted: false, ownerId: "orbit-owner-id" });
        expect(await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1")).toBe("a heading");
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: "orbit-owner-id" });
        // On the map, its owner is the one the map named
        const mapped = new AIService(memory, admin, "http://admin.local");
        mapped.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play.test/_/a/b/c.tmj" });
        await mapped.quickGenerate("universe-ai", "sys", "prompt", "brick-1");
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OWNER });
        // The greeting source check is the owner's too
        expect(await service.replySource("universe-ai", "brick-1")).toBe("universe-ai");
        // A person who is named but cannot be told from a stranger is a stranger: Orbit is asked about 'unknown'
        const stranger = new AIService(memory, admin, "http://admin.local");
        stranger.noteBrick("brick-1", ownersBrick);
        expect(await stranger.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, "unknown")).toBe("");
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: "unknown" });
    });

    it("the small calls (a quick line, a classification) name who they are for, so they never run on the owner's key for someone else", async () => {
        const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
        mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("brick-1", ownersBrick);
        await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER });
        admin.getBotAiCredentials.mockClear();
        const classifier = new AIService(memory, admin, "http://admin.local");
        classifier.noteBrick("brick-1", ownersBrick);
        await classifier.quickClassify("universe-ai", "task", "message", "brick-1", OTHER);
        // Said nearby, so Orbit judges a lent key by where the Brick stands
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER, nearby: true });
        const homed = new AIService(memory, admin, "http://admin.local");
        homed.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play.test/_/a/b/c.tmj" });
        admin.getBotAiCredentials.mockClear();
        await homed.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER, true);
        expect(admin.getBotAiCredentials).toHaveBeenCalledWith("brick-1", { asker: OTHER, roomUrl: "https://play.test/_/a/b/c.tmj", nearby: true });
        // And when Orbit has nobody to serve, they come back empty rather than reaching another provider
        admin.getBotAiCredentials.mockResolvedValue(null);
        const fresh = new AIService(memory, admin, "http://admin.local");
        fresh.noteBrick("brick-1", ownersBrick);
        expect(await fresh.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER)).toBe("");
        expect(admin.getAIProviderCredentials).not.toHaveBeenCalled();
    });

    it("its owner, when Orbit does not know the Brick (an older Orbit), is answered as before from the provider found by id; someone else is not (Sentry on #2023)", async () => {
        const { admin, memory } = build(OWNER, () => null);
        mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("brick-1", ownersBrick);
        service.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play.test/_/a/b/c.tmj" });
        expect(await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OWNER)).toBe("ok");
        expect(admin.getAIProviderCredentials).toHaveBeenCalled();
        admin.getAIProviderCredentials.mockClear();
        const other = new AIService(memory, admin, "http://admin.local");
        other.noteBrick("brick-1", ownersBrick);
        other.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play.test/_/a/b/c.tmj" });
        expect(await other.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER)).toBe("");
        expect(admin.getAIProviderCredentials).not.toHaveBeenCalled();
    });

    it("off a map, where this server knows its owner by another id than the talker's, the owner Orbit served a moment ago is still answered when Orbit then knows nothing (Sentry on #2023)", async () => {
        let orbitKnows = true;
        const { admin, memory } = build(OWNER, () => (orbitKnows ? served() : null));
        mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("brick-1", { ...ownersBrick, ownerId: "orbit-owner-id" });
        expect(await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OWNER)).toBe("ok");
        orbitKnows = false;
        vi.useFakeTimers();
        vi.advanceTimersByTime(60_000);
        expect(await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OWNER)).toBe("ok");
        expect(admin.getAIProviderCredentials).toHaveBeenCalled();
        vi.useRealTimers();
        // Someone Orbit never served as the owner is still told it cannot answer
        expect(await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER)).toBe("");
    });

    it("an answer Orbit gives after the Brick moved to another room is used for that reply only and is not kept for the next (CodeRabbit on #2023)", async () => {
        const { admin, memory } = build(OTHER, () => null);
        let release: (value: unknown) => void = () => {};
        admin.getBotAiCredentials = vi.fn()
            .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
            .mockResolvedValue(served({ forOthers: true }));
        mockGetOrCreateProvider.mockReturnValue({ generate: vi.fn(async () => ({ content: "ok" })) });
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("brick-1", ownersBrick);
        service.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play/_/room-a" });
        const late = service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER);
        // the Brick walks on to room B while room A's question is still with Orbit
        service.noteRoomBrick("brick-1", { ownerUuid: OWNER, ownerName: "Khalid", roomUrl: "https://play/_/room-b" });
        release(served({ forOthers: false }));
        await late;
        await service.quickGenerate("universe-ai", "sys", "prompt", "brick-1", undefined, OTHER);
        // the second reply asked Orbit afresh: it did not reuse room A's late answer
        expect(admin.getBotAiCredentials).toHaveBeenCalledTimes(2);
    });

    it("what Orbit said for one room is not reused in another", async () => {
        const { admin, memory } = build(OTHER, () => served({ forOthers: true }));
        const service = openToolGate(new AIService(memory, admin, "http://admin.local"));
        service.noteBrick("brick-1", ownersBrick);
        const ask = (roomUrl: string) => service["resolveProvider"]("universe-ai", "brick-1", { asker: OTHER, roomUrl });
        await ask("https://play/_/room-a");
        await ask("https://play/_/room-a");
        await ask("https://play/_/room-b");
        expect(admin.getBotAiCredentials).toHaveBeenCalledTimes(2);
        expect(admin.getBotAiCredentials).toHaveBeenLastCalledWith("brick-1", { asker: OTHER, roomUrl: "https://play/_/room-b" });
    });
});
