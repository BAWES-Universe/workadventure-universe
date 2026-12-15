/**
 * Tests for the reason a Brick on its owner's own key could not answer (key-refused message, 8 Dec 2026).
 *
 * Set up like AIService.ownKeys.test.ts. (Old header follows.)
 * Tests for how AIService finds a bot's AI (#374).
 *
 * What must not change: a bot on a server provider (DeepSeek on the openai type, LM Studio on local) is served by
 * provider id exactly as before and Orbit's by-bot route is never asked. What is new: a bot on Universe AI or a
 * person's own key is resolved by Orbit for that bot, briefly cached, flagged as an own key, reported on, and rests
 * with one fixed line when its key is down and its owner chose Stop replying.
 */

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

async function* answer() {
    yield { content: "Hi!", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}
async function* failed(errorStatus?: number) {
    yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus } };
}

async function* toolCall() {
    yield { content: "", done: false, toolCalls: [{ id: "call_1", name: "get_bot_position", arguments: "{}" }] };
    yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

describe("AIService – why a reply on a person's own key failed", () => {
    let AIService: any;

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        const mod = await import("../ai/AIService");
        AIService = mod.AIService;
    });
    afterEach(() => vi.resetModules());

    const ownKey = (over: Record<string, unknown> = {}) => ({
        ...provider({ providerId: "key-abc", type: "openai", endpoint: "https://api.openai.com", model: "gpt-6.2-sol", settings: { kind: "openai" } }),
        source: "own-key",
        keyOwnerId: "maker",
        keyAddressTyped: false,
        ...over,
    });
    const status = (errorStatus?: number) => async function* () {
        yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus, errorText: "OpenAI API error: words that never leave the bot server" } };
    };
    // A 400 that says the conversation is too long (the usual context_length_exceeded)
    const tooLong400 = async function* () {
        yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, errorText: "OpenAI API error: 400 This model's maximum context length is exceeded: too many tokens" } };
    };
    // The same words, but the provider also turned the key down or blocked the text: not only a long input
    const tooLongAndBlocked400 = async function* () {
        yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, errorText: "OpenAI API error: 400 too many tokens, and this text breaks our content policy" } };
    };
    const emptyAnswer = async function* () {
        yield { content: "", done: true, metadata: { tokensUsed: 3, latency: 10, error: false } };
    };
    const ask = (service: any, ref = "key-abc", botId = "bot-1", channel: "dm" | "world" = "dm") =>
        drain(service.generateBotResponseStream(botId, 42, "hello", "You are a bot.", ref, "space-1", "", undefined, undefined, undefined, undefined, channel));

    async function setup(owner: string | null = "test-uuid", over: Record<string, unknown> = {}) {
        const { admin, memory } = buildMocks();
        admin.getBotAiCredentials.mockResolvedValue(ownKey(over));
        const service = new AIService(memory, admin, "http://admin.local");
        if (owner) service.noteBrick("bot-1", { isDefault: false, ownerId: owner });
        return { service, admin };
    }

    beforeEach(() => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it.each([
        [401, "key_turned_down"],
        [403, "key_turned_down"],
        [402, "out_of_credit"],
        [404, "model_not_found"],
        [400, "model_refused"],
        [422, "model_refused"],
        [429, "busy"],
        [503, "busy"],
        [408, "busy"],
    ])("a %s on the owner's key is given the reason %s, with the provider's name and the model", async (code, reason) => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(code));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toEqual({
            reason,
            provider: "OpenAI",
            model: "gpt-6.2-sol",
            askerIsOwner: true,
            noticeNow: false,
            noticeSent: expect.any(Function),
            noticeFailed: expect.any(Function),
            noticeHeld: expect.any(Function),
        });
    });

    it("a reply that came back with nothing says it was cut off", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(emptyAnswer);
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toMatchObject({ reason: "cut_off", askerIsOwner: true });
    });

    it("is read once", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toBeDefined();
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
    });

    it("a 413 has no reason: today's plain note stays", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(413));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
    });

    it("a 400 that says the conversation is too long has no reason and never counts as the model refusing (a model change would not shorten it)", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(tooLong400);
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
        // Three in a row owe the owner no notice; a plain 400 that says nothing about length still does
        await ask(service);
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.reason).toBe("model_refused");
    });

    it("a 400 that says too long AND names another kind still counts as the model refusing", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(tooLongAndBlocked400);
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.reason).toBe("model_refused");
    });

    it("is not the owner's card when someone else is talking, or when no owner is known", async () => {
        const stranger = await setup("someone-else");
        mockGenerateStream.mockImplementation(status(400));
        await ask(stranger.service);
        expect(stranger.service.takeKeyFailure("bot-1", 42)?.askerIsOwner).toBe(false);
        const unknown = await setup(null);
        await ask(unknown.service);
        expect(unknown.service.takeKeyFailure("bot-1", 42)?.askerIsOwner).toBe(false);
    });

    it("knows the owner by their WorkAdventure uuid when Orbit sent it, whatever Orbit's own id for them is", async () => {
        const { admin, memory } = buildMocks();
        admin.getBotAiCredentials.mockResolvedValue(ownKey());
        const service = new AIService(memory, admin, "http://admin.local");
        // Orbit's id for the owner is not the id a chat names them by: only the uuid matches the person talking
        service.noteBrick("bot-1", { isDefault: false, ownerId: "orbit-user-id", ownerUuid: "test-uuid" });
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.askerIsOwner).toBe(true);
    });

    it("without the uuid, Orbit's own id still counts when it is the one the chat names", async () => {
        const { service } = await setup("test-uuid");
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.askerIsOwner).toBe(true);
    });

    it("a stranger is never the owner, even with no uuid on either side", async () => {
        const { admin, memory } = buildMocks();
        memory.getMemory.mockReturnValue({});
        admin.getBotAiCredentials.mockResolvedValue(ownKey());
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: false, ownerId: "orbit-user-id" });
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.askerIsOwner).toBe(false);
    });

    it("keeps nothing for a failure nearby: only a direct chat can show the card, and it does not use up the notice", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        // Three refusals nearby never tell the owner (nothing could show it) and leave nothing for a later chat to pick up
        for (let i = 0; i < 3; i++) {
            await ask(service, "key-abc", "bot-1", "world");
            expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
        }
        // The first refusal in a chat is the first of the run, not the fourth
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.noticeNow).toBe(false);
    });

    it("names the provider only from the fixed list", async () => {
        const { service } = await setup("test-uuid", { settings: { kind: "my-private-gateway" } });
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)?.provider).toBe("Your AI provider");
    });

    it("tells the owner once, on the third refusal in a row, and again only after a reply worked and three more were refused", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        const told: boolean[] = [];
        for (let i = 0; i < 4; i++) {
            await ask(service);
            const failure = service.takeKeyFailure("bot-1", 42);
            told.push(failure.noticeNow);
            // The chat says so once the notice reached the owner
            if (failure.noticeNow) failure.noticeSent();
        }
        expect(told).toEqual([false, false, true, false]);
        mockGenerateStream.mockImplementation(async function* () {
            yield { content: "Hi!", done: false };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        });
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
        mockGenerateStream.mockImplementation(status(400));
        const again: boolean[] = [];
        for (let i = 0; i < 3; i++) {
            await ask(service);
            const failure = service.takeKeyFailure("bot-1", 42);
            again.push(failure.noticeNow);
            if (failure.noticeNow) failure.noticeSent();
        }
        expect(again).toEqual([false, false, true]);
    });

    it("keeps owing the notice while it was not delivered, and an emotion-only reply is a cut-off one, not a reply that worked", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        const owed: boolean[] = [];
        for (let i = 0; i < 5; i++) {
            await ask(service);
            const failure = service.takeKeyFailure("bot-1", 42);
            owed.push(failure.noticeNow);
            // The chat could not send it (or the room was no longer theirs alone): it lets the notice go, so it stays owed
            failure.noticeFailed();
        }
        // Never delivered (noticeSent not called): asked for again each time from the third
        expect(owed).toEqual([false, false, true, true, true]);
        mockGenerateStream.mockImplementation(async function* () {
            yield { content: "[EMOTION_UPDATE]{}[/EMOTION_UPDATE]", done: false };
            yield { content: "", done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        });
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42)).toMatchObject({ reason: "cut_off" });
    });

    it("counts a Brick's refusals apart from another Brick's on the same key, and only in its owner's own chats: a stranger's chat never brings the notice to the owner", async () => {
        const { admin, memory } = buildMocks();
        // Player 99 is a stranger, player 42 the owner
        memory.getMemory.mockImplementation((_bot: string, player: number) => ({ userUuid: player === 99 ? "stranger-uuid" : "test-uuid" }));
        admin.getBotAiCredentials.mockResolvedValue(ownKey());
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: false, ownerId: "test-uuid" });
        service.noteBrick("bot-2", { isDefault: false, ownerId: "test-uuid" });
        mockGenerateStream.mockImplementation(status(400));
        const as = async (botId: string, player: number) => {
            await drain(service.generateBotResponseStream(botId, player, "hello", "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, undefined, "dm"));
            return service.takeKeyFailure(botId, player);
        };
        // Brick A is refused twice in a stranger's chat: the stranger gets the plain note, and nothing is counted for anyone
        expect((await as("bot-1", 99))?.noticeNow).toBe(false);
        expect((await as("bot-1", 99))?.noticeNow).toBe(false);
        expect((await as("bot-1", 99))?.noticeNow).toBe(false);
        expect((await as("bot-1", 99))?.askerIsOwner).toBe(false);
        // Brick B's owner is refused once and twice: still not the third, whatever happened to A
        expect((await as("bot-2", 42))?.noticeNow).toBe(false);
        expect((await as("bot-2", 42))?.noticeNow).toBe(false);
        // Brick A's owner is on their own first refusal of A, not the fifth
        expect((await as("bot-1", 42))?.noticeNow).toBe(false);
        expect((await as("bot-2", 42))?.noticeNow).toBe(true);
    });

    it("a reply that worked for a visitor of the Brick does not clear the owner's run of refusals", async () => {
        const { admin, memory } = buildMocks();
        memory.getMemory.mockImplementation((_bot: string, player: number) => ({ userUuid: player === 99 ? "stranger-uuid" : "test-uuid" }));
        admin.getBotAiCredentials.mockResolvedValue(ownKey());
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: false, ownerId: "test-uuid" });
        const as = async (player: number) => {
            await drain(service.generateBotResponseStream("bot-1", player, "hello", "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, undefined, "dm"));
            return service.takeKeyFailure("bot-1", player);
        };
        mockGenerateStream.mockImplementation(status(400));
        expect((await as(42))?.noticeNow).toBe(false);
        expect((await as(42))?.noticeNow).toBe(false);
        // A visitor is answered well meanwhile: that is not the owner's chat getting through
        mockGenerateStream.mockImplementation(async function* () {
            yield { content: "hi there", done: false };
            yield { content: "", done: true, metadata: { tokensUsed: 3, latency: 10, error: false } };
        });
        expect(await as(99)).toBeUndefined();
        mockGenerateStream.mockImplementation(status(400));
        expect((await as(42))?.noticeNow).toBe(true);
    });

    it("an acknowledgement for a run that has been replaced is ignored: a reply worked and refusals began again while the notice was being sent", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        let third: any;
        for (let i = 0; i < 3; i++) {
            await ask(service);
            third = service.takeKeyFailure("bot-1", 42);
        }
        expect(third.noticeNow).toBe(true);
        // The owner's next reply works, then three more are refused: a new run, whose notice is owed
        mockGenerateStream.mockImplementation(async function* () {
            yield { content: "fine", done: false };
            yield { content: "", done: true, metadata: { tokensUsed: 3, latency: 10, error: false } };
        });
        await ask(service);
        service.takeKeyFailure("bot-1", 42);
        mockGenerateStream.mockImplementation(status(400));
        let again: any;
        for (let i = 0; i < 3; i++) {
            await ask(service);
            again = service.takeKeyFailure("bot-1", 42);
        }
        expect(again.noticeNow).toBe(true);
        // The first notice's delivery finally lands: it is not the new run's
        third.noticeSent();
        again.noticeFailed();
        await ask(service);
        expect(service.takeKeyFailure("bot-1", 42).noticeNow).toBe(true);
    });

    it("a failure that did not take the notice hold cannot free it: a guest's refused reply, and the owner's second failure while the first is being sent", async () => {
        const { admin, memory } = buildMocks();
        memory.getMemory.mockImplementation((_bot: string, player: number) => ({ userUuid: player === 99 ? "stranger-uuid" : "test-uuid" }));
        admin.getBotAiCredentials.mockResolvedValue(ownKey());
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: false, ownerId: "test-uuid" });
        const as = async (player: number) => {
            await drain(service.generateBotResponseStream("bot-1", player, "hello", "You are a bot.", "key-abc", "space-1", "", undefined, undefined, undefined, undefined, "dm"));
            return service.takeKeyFailure("bot-1", player);
        };
        mockGenerateStream.mockImplementation(status(400));
        await as(42);
        await as(42);
        // The third takes the hold, and its notice is being sent
        const holder = await as(42);
        expect(holder?.noticeNow).toBe(true);
        // A guest is refused too, and the owner's next failure comes in the same moment: neither holds anything, and both of them "let go"
        const guest = await as(99);
        const second = await as(42);
        expect(guest?.noticeNow).toBe(false);
        expect(second?.noticeNow).toBe(false);
        guest?.noticeFailed?.();
        second?.noticeFailed?.();
        // The hold is still the first send's: nobody else is asked to send the notice
        expect((await as(42))?.noticeNow).toBe(false);
        // When that send fails it lets go once, and only then is the notice asked for again (a second call of it frees nothing more)
        holder?.noticeFailed?.();
        holder?.noticeFailed?.();
        const again = await as(42);
        expect(again?.noticeNow).toBe(true);
        holder?.noticeFailed?.();
        expect((await as(42))?.noticeNow).toBe(false);
    });

    it("a failure the chat never took lets go of its hold when the next reply of the same person replaces it, and the hold is renewed by the send that has it", async () => {
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        await ask(service);
        await ask(service);
        service.takeKeyFailure("bot-1", 42);
        service.takeKeyFailure("bot-1", 42);
        // The third takes the hold, and nothing ever takes the failure
        await ask(service);
        // The next failure replaces it: the hold it had is let go, so this one is asked to send the notice
        await ask(service);
        const next = service.takeKeyFailure("bot-1", 42);
        expect(next.noticeNow).toBe(true);
        // The send that has the hold may go on; one told no may not
        expect(next.noticeHeld()).toBe(true);
        next.noticeFailed();
        expect(next.noticeHeld()).toBe(false);
    });

    it("a busy provider in between neither counts nor breaks the run", async () => {
        const { service } = await setup();
        const told: boolean[] = [];
        for (const code of [400, 400, 503, 400]) {
            mockGenerateStream.mockImplementation(status(code));
            await ask(service);
            told.push(service.takeKeyFailure("bot-1", 42).noticeNow);
        }
        expect(told).toEqual([false, false, false, true]);
    });

    it("says nothing for a bot on a server provider", async () => {
        const { admin, memory } = buildMocks();
        mockGenerateStream.mockImplementation(status(400));
        const service = new AIService(memory, admin, "http://admin.local");
        service.noteBrick("bot-1", { isDefault: false, ownerId: "test-uuid" });
        await ask(service, "deepseek-flash");
        expect(service.takeKeyFailure("bot-1", 42)).toBeUndefined();
    });

    it("puts only the reason word on the log line and the Sentry alert, never the provider's words", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const { service } = await setup();
        mockGenerateStream.mockImplementation(status(400));
        for (let i = 0; i < 3; i++) await ask(service);
        const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("did not answer in full"));
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatch(/\[model_refused\]$/);
        expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
        const options = mockCaptureMessage.mock.calls[0][1];
        expect(options.tags).toMatchObject({ reason: "model_refused" });
    });
});
