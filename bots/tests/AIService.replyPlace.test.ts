/**
 * A reply is asked about and reported under one id, so Orbit holds its place in the person's limits while it is being made
 * and counts it once. Orbit and the model are stand-ins.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const hoisted = vi.hoisted(() => ({
    span: { end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: "s", traceId: "t" })) },
    generateStream: vi.fn(),
    axios: { get: vi.fn(), post: vi.fn(), put: vi.fn(), isAxiosError: (e: any) => !!e?.isAxiosError },
}));

vi.mock("@sentry/node", () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) => callback(hoisted.span)),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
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
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));
vi.mock("axios", () => ({ default: hoisted.axios, ...hoisted.axios }));

async function* plainAnswer() {
    yield { content: "Hello there.", done: false };
    yield { content: "", done: true, metadata: { tokensUsed: 33, promptTokens: 30, completionTokens: 3, latency: 10, error: false, truncated: false } };
}

function adminApiMock() {
    return {
        getAIProviderCredentials: vi.fn().mockResolvedValue({
            providerId: "test-provider", name: "TestBot", type: "lmstudio", enabled: true, endpoint: "http://localhost:1234",
            apiKeyEncrypted: null, model: "llama3", temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {},
        }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isBotPrivate: vi.fn(async () => false),
    } as any;
}

async function harness(over: { allowance?: unknown; person?: Record<string, unknown> } = {}) {
    const { AIService } = await import("../ai/AIService");
    const adminApi = {
        ...adminApiMock(),
        checkReplyAllowance: vi.fn(async () => over.allowance ?? { allowed: true }),
        replyPlaces: vi.fn(async () => undefined),
    };
    const person: any = { userUuid: "wa-uuid-sara", isGuest: false, ...over.person };
    const memory: any = { getMemory: vi.fn(() => person), getPendingMediaNotice: vi.fn(() => "") };
    const service = new AIService(memory, adminApi, "http://admin.local");
    const reply = async (channel: "world" | "dm", isRetry = false, signal?: AbortSignal) => {
        const stream = service.generateBotResponseStream("bot-1", 42, "hi", "You are a bot.", "test-provider", "space-1", "", undefined, undefined, signal, undefined, channel, undefined, undefined, undefined, isRetry);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        return chunks;
    };
    const askedWith = () => adminApi.checkReplyAllowance.mock.calls.map((call: any[]) => call[1].replyId);
    const reportedWith = () => adminApi.trackAIUsage.mock.calls.map((call: any[]) => call[0].replyId);
    return { service, adminApi, person, reply, askedWith, reportedWith };
}

describe("AIService: a reply holds its place while it is being made", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.generateStream.mockReset().mockImplementation(plainAnswer);
    });
    afterEach(() => vi.resetModules());

    it("names a direct message's reply by its own message, in the question and in the usage", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        await h.reply("dm");
        expect(h.askedWith()).toEqual(["$event-1"]);
        expect(h.reportedWith()).toEqual(["$event-1"]);
        // Its report takes the place over: nothing is given back
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("gives each reply on the map an id of its own, and a reply written again keeps it without asking", async () => {
        const h = await harness();
        await h.reply("world");
        await h.reply("world", true);
        await h.reply("world");
        const [first, second] = h.askedWith();
        expect(h.askedWith()).toHaveLength(2);
        expect(first).toBeTruthy();
        expect(second).not.toBe(first);
        expect(h.reportedWith()).toEqual([first, first, second]);
    });

    it("gives the place back when a turn ends without reporting usage", async () => {
        const h = await harness({ person: { dmEventId: "$event-2" } });
        // A way out of the turn that reports nothing
        (h.service as any).trackUsage = vi.fn(async () => true);
        await h.reply("dm");
        expect(h.adminApi.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$event-2" }] }]]);
    });

    it("keeps the place of a try that is reported as failed until the turn ends", async () => {
        const h = await harness({ person: { dmEventId: "$event-8" } });
        hoisted.generateStream.mockReset().mockImplementation(async function* () {
            yield { content: "", done: true, metadata: { tokensUsed: 0, latency: 10, error: true } };
        });
        await h.reply("dm");
        expect(h.reportedWith()).toEqual(["$event-8"]);
        expect(h.adminApi.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$event-8" }] }]]);
    });

    it("keeps each turn's id its own when a newer message arrives while an older one is still waiting", async () => {
        const h = await harness();
        const service = h.service as any;
        // Turns that report nothing, so each one has its place to give back
        service.trackUsage = vi.fn(async () => true);
        service.othersReading = () => undefined;
        let letOlderGoOn!: () => void;
        const waiting = new Promise<void>((resolve) => (letOlderGoOn = resolve));
        service.whileCardWaits = vi.fn().mockImplementationOnce(async () => {
            await waiting;
            return false;
        }).mockResolvedValue(false);
        const botClient: any = { getBotId: () => "bot-1", getRoomUrl: () => undefined, releaseSpeech: vi.fn(), replyStarts: vi.fn(), saidOutLoud: () => false, isInSpace: () => true };
        const said = async () => {
            const stream = h.service.generateBotResponseStream("bot-1", 42, "hi", "You are a bot.", "test-provider", "space-1", "", botClient, undefined, undefined, undefined, "world", undefined, undefined, undefined, false, true);
            for await (const _chunk of stream) { /* drain */ }
        };
        const older = said();
        await said();
        letOlderGoOn();
        await older;
        const ended = h.adminApi.replyPlaces.mock.calls.flatMap((call: any[]) => call[0].ended ?? []).map((one: any) => one.replyId);
        expect(h.askedWith()).toHaveLength(2);
        expect(ended.sort()).toEqual(h.askedWith().sort());
    });

    it("holds nothing for a reply that was turned down", async () => {
        const h = await harness({ allowance: { allowed: false, limit: "universe-ai", resetsAt: "2027-01-01T00:00:00Z", who: "member" }, person: { dmEventId: "$event-3" } });
        await h.reply("dm");
        expect(h.adminApi.trackAIUsage).not.toHaveBeenCalled();
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("leaves a greeting, and a greeting written again, without an id", async () => {
        const h = await harness({ person: { dmEventId: "$event-4" } });
        await h.reply("dm");
        for await (const _chunk of h.service.generateGreetingStream("bot-1", 42, "Say hello.", "You are a bot.", "test-provider", "space-1", "", undefined, undefined)) { /* drain */ }
        await h.reply("world", true);
        expect(h.askedWith()).toEqual(["$event-4"]);
        expect(h.reportedWith()).toEqual(["$event-4", undefined, undefined]);
    });

    const WAIT = { allowed: false, limit: "universe-ai", resetsAt: "2027-01-01T00:00:00Z", who: "member", waiting: true };

    it("asks again while only replies being made are in the way, and answers when one ends", async () => {
        const h = await harness({ person: { dmEventId: "$event-5" } });
        h.adminApi.checkReplyAllowance.mockResolvedValueOnce(WAIT).mockResolvedValueOnce(WAIT);
        vi.useFakeTimers();
        const answered = h.reply("dm");
        await vi.advanceTimersByTimeAsync(10_000);
        const chunks = await answered;
        vi.useRealTimers();
        expect(h.askedWith()).toEqual(["$event-5", "$event-5", "$event-5"]);
        expect(chunks.some((chunk) => chunk.replyLimit)).toBe(false);
        expect(h.reportedWith()).toEqual(["$event-5"]);
    });

    it("shows the card once it has waited as long as the bot waits for its AI", async () => {
        const h = await harness({ allowance: WAIT, person: { dmEventId: "$event-6" } });
        vi.useFakeTimers();
        const answered = h.reply("dm");
        await vi.advanceTimersByTimeAsync(70_000);
        const chunks = await answered;
        vi.useRealTimers();
        expect(chunks).toHaveLength(1);
        expect(chunks[0].replyLimit).toEqual({ limit: "universe-ai", resetsAt: "2027-01-01T00:00:00Z", who: "member" });
        expect(h.askedWith().length).toBeGreaterThan(15);
        expect(h.adminApi.trackAIUsage).not.toHaveBeenCalled();
    });

    it("starts no question after its wait is over, and asks a last time as it ends", async () => {
        const h = await harness({ person: { dmEventId: "$event-10" } });
        vi.useFakeTimers();
        const from = Date.now();
        const askedAt: number[] = [];
        h.adminApi.checkReplyAllowance.mockImplementation(async () => {
            askedAt.push(Date.now() - from);
            await new Promise((resolve) => setTimeout(resolve, 1_500));
            return WAIT;
        });
        const answered = h.reply("dm");
        await vi.advanceTimersByTimeAsync(80_000);
        const chunks = await answered;
        vi.useRealTimers();
        expect(chunks[0].replyLimit).toBeTruthy();
        // The first answer came after 1.5 seconds: the wait is the 60 seconds from there
        expect(askedAt.at(-1)).toBe(61_500);
    });

    it("shows the card at once for something said aloud nearby, signed in or not, and waits for the same line typed", async () => {
        const h = await harness({ allowance: WAIT });
        const service = h.service as any;
        service.othersReading = () => undefined;
        // The mark that a line was spoken is used up where a waiting card is looked for, as for any signed-in person
        let spoken = true;
        service.whileCardWaits = vi.fn(async () => {
            spoken = false;
            return false;
        });
        const botClient: any = { getBotId: () => "bot-1", getRoomUrl: () => undefined, releaseSpeech: vi.fn(), replyStarts: vi.fn(), saidOutLoud: () => spoken, isInSpace: () => true };
        const said = async () => {
            const stream = h.service.generateBotResponseStream("bot-1", 42, "hi", "You are a bot.", "test-provider", "space-1", "", botClient, undefined, undefined, undefined, "world", undefined, undefined, undefined, false, true);
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            return chunks;
        };
        const aloud = await said();
        expect(h.askedWith()).toHaveLength(1);
        expect(aloud.some((chunk) => chunk.replyLimit)).toBe(true);
        vi.useFakeTimers();
        const typed = said();
        await vi.advanceTimersByTimeAsync(70_000);
        await typed;
        vi.useRealTimers();
        expect(h.askedWith().length).toBeGreaterThan(15);
    });

    it("leaves the place of a voice note whose reply was asked for, and gives up one no reply was asked for", async () => {
        const h = await harness({ person: { dmEventId: "$note-1" } });
        await h.reply("dm");
        const spoken = await h.service.talkOnly({ botId: "bot-1", providerId: "test-provider", instructions: "Talk.", words: "hi", userId: "wa-uuid-sara", signal: new AbortController().signal, stillOn: async () => true, replyId: "dev:turn-1" });
        expect(spoken).toMatchObject({ text: "Hello there." });
        expect(h.askedWith()).toEqual(["$note-1", "dev:turn-1"]);

        h.service.noReplyFor("bot-1", "$note-1");
        h.service.noReplyFor("bot-1", "dev:turn-1");
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
        h.service.noReplyFor("bot-1", "$unheard");
        expect(h.adminApi.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$unheard" }] }]]);
    });

    it("shows the card at once for a voice note that has already waited before it could be heard", async () => {
        const h = await harness({ allowance: WAIT, person: { dmEventId: "$note-2", dmCardAtOnce: true } });
        const chunks = await h.reply("dm");
        expect(chunks[0].replyLimit).toEqual({ limit: "universe-ai", resetsAt: "2027-01-01T00:00:00Z", who: "member" });
        expect(h.askedWith()).toHaveLength(1);
    });

    it.each([
        ["the first time", []],
        ["again after a wait", [WAIT]],
    ])("makes nothing, and gives the place back, when stopped while it is being asked %s", async (_when, before) => {
        const stopped = new AbortController();
        const h = await harness({ person: { dmEventId: "$event-9" } });
        for (const answer of before) h.adminApi.checkReplyAllowance.mockResolvedValueOnce(answer);
        h.adminApi.checkReplyAllowance.mockImplementationOnce(async () => {
            stopped.abort();
            return { allowed: true };
        });
        vi.useFakeTimers();
        const answered = h.reply("dm", false, stopped.signal);
        await vi.advanceTimersByTimeAsync(10_000);
        const chunks = await answered;
        vi.useRealTimers();
        expect(chunks).toEqual([]);
        expect(hoisted.generateStream).not.toHaveBeenCalled();
        expect(h.adminApi.trackAIUsage).not.toHaveBeenCalled();
        expect(h.adminApi.replyPlaces.mock.calls).toEqual([[{ ended: [{ botId: "bot-1", replyId: "$event-9" }] }]]);
    });

    it("sits out no pause when stopped while it is first asked and told to wait", async () => {
        const stopped = new AbortController();
        const h = await harness({ person: { dmEventId: "$event-11" } });
        h.adminApi.checkReplyAllowance.mockImplementationOnce(async () => {
            stopped.abort();
            return WAIT;
        });
        vi.useFakeTimers();
        let chunks: unknown[] | undefined;
        const answered = h.reply("dm", false, stopped.signal).then((made) => (chunks = made));
        await vi.advanceTimersByTimeAsync(100);
        expect(chunks).toEqual([]);
        await answered;
        vi.useRealTimers();
        expect(h.askedWith()).toHaveLength(1);
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("stops waiting when the person stops it", async () => {
        const stopped = new AbortController();
        const h = await harness({ allowance: WAIT, person: { dmEventId: "$event-7" } });
        vi.useFakeTimers();
        const answered = h.reply("dm", false, stopped.signal);
        await vi.advanceTimersByTimeAsync(4_000);
        stopped.abort();
        const chunks = await answered;
        vi.useRealTimers();
        expect(chunks).toEqual([]);
        expect(h.askedWith()).toHaveLength(2);
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });
});

describe("AIService: a usage report is sent until Orbit has it", () => {
    let errors: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.generateStream.mockReset().mockImplementation(plainAnswer);
        errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.useRealTimers();
        errors.mockRestore();
        vi.resetModules();
    });

    const renewed = (h: Awaited<ReturnType<typeof harness>>) => h.adminApi.replyPlaces.mock.calls.filter((call: any[]) => call[0].renew);
    const ended = (h: Awaited<ReturnType<typeof harness>>) => h.adminApi.replyPlaces.mock.calls.filter((call: any[]) => call[0].ended);
    const gaveUp = () => errors.mock.calls.filter((call) => String(call[0]).includes("could not be delivered"));
    const talk = (h: Awaited<ReturnType<typeof harness>>, over: Record<string, unknown> = {}) =>
        h.service.talkOnly({ botId: "bot-1", providerId: "test-provider", instructions: "Talk.", words: "hi", userId: "wa-uuid-sara", signal: new AbortController().signal, stillOn: async () => true, replyId: "dev:turn-1", ...over });

    it("sends the very same report again while Orbit is away, and asks the model once", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        const sent: string[] = [];
        h.adminApi.trackAIUsage.mockImplementation(async (report: unknown) => {
            sent.push(JSON.stringify(report));
            return sent.length > 2;
        });
        vi.useFakeTimers();
        await h.reply("dm");
        await vi.advanceTimersByTimeAsync(500);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(sent).toHaveLength(3);
        expect(new Set(sent).size).toBe(1);
        expect(JSON.parse(sent[0])).toMatchObject({ replyId: "$event-1", reportId: expect.stringMatching(/^[0-9a-f-]{36}$/), timestamp: expect.any(String) });
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(sent).toHaveLength(3);
        expect(hoisted.generateStream).toHaveBeenCalledTimes(1);
    });

    it("gives each report an id of its own", async () => {
        const h = await harness();
        await h.reply("world");
        await h.reply("world");
        const ids = h.adminApi.trackAIUsage.mock.calls.map((call: any[]) => call[0].reportId);
        expect(ids).toHaveLength(2);
        expect(new Set(ids).size).toBe(2);
    });

    it("keeps the place renewed, and not given back, until Orbit has the report", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        h.adminApi.trackAIUsage.mockResolvedValue(false);
        vi.useFakeTimers();
        await h.reply("dm");
        await vi.advanceTimersByTimeAsync(30_000);
        expect(renewed(h)).toEqual([[{ renew: [{ botId: "bot-1", replyId: "$event-1" }] }]]);
        h.adminApi.trackAIUsage.mockResolvedValue(true);
        await vi.advanceTimersByTimeAsync(2_500);
        h.adminApi.replyPlaces.mockClear();
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("stops after the last try with one line in the log, and lets the place lapse without calling it ended", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        h.adminApi.trackAIUsage.mockResolvedValue(false);
        vi.useFakeTimers();
        await h.reply("dm");
        await vi.advanceTimersByTimeAsync(500 + 2_000 + 30_000 + 120_000 + 600_000);
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(6);
        expect(gaveUp()).toEqual([["[AIService] A usage report could not be delivered"]]);
        h.adminApi.replyPlaces.mockClear();
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(6);
    });

    it("still sends a report it gave up on when the server stops, and not again once Orbit has it", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        h.adminApi.trackAIUsage.mockResolvedValue(false);
        vi.useFakeTimers();
        await h.reply("dm");
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(6);
        h.adminApi.trackAIUsage.mockResolvedValue(true);
        await h.service.sendUnconfirmedUsage();
        await h.service.sendUnconfirmedUsage();
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(7);
        expect(gaveUp()).toHaveLength(1);
    });

    it("sends a report once when Orbit's answer can't change, and lets the place go", async () => {
        const h = await harness({ person: { dmEventId: "$event-1" } });
        h.adminApi.trackAIUsage.mockResolvedValue("refused");
        vi.useFakeTimers();
        await h.reply("dm");
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(1);
        expect(gaveUp()).toEqual([["[AIService] A usage report could not be delivered"]]);
        expect(h.adminApi.replyPlaces).not.toHaveBeenCalled();
    });

    it("answers a device while its report still hangs", async () => {
        const h = await harness();
        h.adminApi.trackAIUsage.mockImplementation(() => new Promise(() => undefined));
        await expect(talk(h)).resolves.toEqual({ text: "Hello there." });
        expect(ended(h)).toHaveLength(0);
    });

    it("gives the place back once, with no report, when stopped before the model is asked", async () => {
        const h = await harness();
        await expect(talk(h, { stillOn: async () => false })).resolves.toMatchObject({ unasked: true });
        expect(h.adminApi.trackAIUsage).not.toHaveBeenCalled();
        expect(ended(h)).toEqual([[{ ended: [{ botId: "bot-1", replyId: "dev:turn-1" }] }]]);
    });

    it("reports once, and gives nothing back, when stopped after the model began", async () => {
        const h = await harness();
        const stop = new AbortController();
        hoisted.generateStream.mockImplementation(async function* () {
            yield { content: "Hel", done: false };
            stop.abort();
            yield { content: "lo", done: false };
        });
        await expect(talk(h, { signal: stop.signal })).resolves.toMatchObject({ failed: true });
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(1);
        expect(ended(h)).toHaveLength(0);
    });

    it("sends what Orbit has not confirmed once more when the server stops", async () => {
        const h = await harness();
        h.adminApi.trackAIUsage.mockResolvedValueOnce(false).mockResolvedValue(true);
        vi.useFakeTimers();
        await h.reply("world");
        await h.service.sendUnconfirmedUsage();
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(2);
        expect(h.adminApi.trackAIUsage.mock.calls[1][0]).toEqual(h.adminApi.trackAIUsage.mock.calls[0][0]);
        await h.service.sendUnconfirmedUsage();
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(h.adminApi.trackAIUsage).toHaveBeenCalledTimes(2);
    });
});
