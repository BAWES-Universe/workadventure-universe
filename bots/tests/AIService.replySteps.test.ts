/**
 * A reply keeps its own steps (#1508): step three still sees what step one found, the steps stay within "Room for tool
 * results in one reply", and a model that turns them down for length is asked again with them smaller.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@sentry/node', () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (span: any) => any) =>
        callback({ end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: 's', traceId: 't' })) })
    ),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
}));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({
    captureAiGeneration: vi.fn(),
    captureAiTrace: vi.fn(),
    flushPostHog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../ai/encryption', () => ({ decryptApiKey: vi.fn(() => 'decrypted-key') }));
const mockGenerateStream = vi.fn();
vi.mock('../ai/AIProviderRegistry', () => ({
    AIProviderRegistry: vi.fn().mockImplementation(() => ({
        generateStream: mockGenerateStream,
        getOrCreateProvider: vi.fn(),
        supportsVision: vi.fn(() => false),
    })),
}));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));

const LIMITS = {
    replyTokens: 16000,
    steps: 5,
    continuations: 1,
    messages: 8,
    readChars: 10000,
    waitSeconds: 120,
    artifactBytes: 1048576,
    artifactVersions: 0,
    artifactSaveSeconds: 60,
    guard: true,
    roomChars: 80000,
};

function buildMocks(limits: Record<string, unknown> = LIMITS, source = 'universe-ai') {
    const admin: any = {
        isConfigured: () => true,
        getAIProviderCredentials: vi.fn(),
        getBotAiCredentials: vi.fn().mockResolvedValue({
            providerId: 'deepseek-flash',
            name: 'DeepSeek V4 Flash',
            type: 'openai',
            enabled: true,
            endpoint: 'https://api.deepseek.com',
            apiKeyEncrypted: 'iv:tag:data',
            model: 'deepseek-v4-flash',
            temperature: 0.7,
            maxTokens: 16000,
            supportsStreaming: true,
            settings: {},
            source,
            limits,
        }),
        reportAiHealth: vi.fn().mockResolvedValue(undefined),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
    };
    const memory: any = {
        getMemory: vi.fn(() => ({ userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test' })),
        appendVisionDescription: vi.fn(),
        getPendingMediaNotice: vi.fn(() => ''),
        setHistoryWindow: vi.fn(),
    };
    return { admin, memory };
}

function says(text: string) {
    return async function* () {
        yield { content: text, done: false };
        yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
    };
}

function calls(id: string, said = '', reasoning?: string) {
    return async function* () {
        if (said) yield { content: said, done: false };
        yield { content: '', done: false, toolCalls: [{ id, name: 'get_bot_position', arguments: '{}' }] };
        yield { content: '', done: true, ...(reasoning ? { reasoning } : {}), metadata: { tokensUsed: 5, latency: 10, error: false } };
    };
}

async function* tooLong() {
    yield { content: '', done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, tooLong: true } };
}

async function drain(generator: AsyncGenerator<any>): Promise<any[]> {
    const chunks: any[] = [];
    for await (const chunk of generator) chunks.push(chunk);
    return chunks;
}

describe('AIService – a reply keeps its own steps', () => {
    let AIService: any;
    /** The steps each call was given, as they were at that call (the list grows as the reply goes on). */
    let seen: any[];

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGenerateStream.mockReset();
        seen = [];
        AIService = (await import('../ai/AIService')).AIService;
    });
    afterEach(() => {
        vi.resetModules();
    });

    function answersWith(...rounds: Array<() => AsyncGenerator<any>>) {
        for (const round of rounds) {
            mockGenerateStream.mockImplementationOnce((...args: any[]) => {
                seen.push(args[7] === undefined ? undefined : structuredClone(args[7]));
                return round();
            });
        }
    }

    /** A service whose tool results are long, as a web page is: room can be made by cutting them. */
    const withLongResults = (service: any) => {
        vi.spyOn(service, 'formatToolResult').mockImplementation((r: any) => `${r.name}: ${'x'.repeat(4000)}`);
        return service;
    };

    const reply = (service: any, message = 'where are you?') =>
        drain(service.generateBotResponseStream('bot-1', 42, message, 'You are a bot.', 'universe-ai', '!dm:matrix.test', '', undefined, undefined, undefined, undefined, 'dm'));
    const said = (chunks: any[]) => chunks.map((chunk) => chunk.content).join('');

    it.each(['Where are we?', 'وين وصلنا؟'])('keeps %s read-only through multiple tool rounds, including streamed progress', async message => {
        const { admin, memory } = buildMocks();
        const now = Date.now();
        memory.getMemory.mockReturnValue({
            userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test',
            conversationHistory: [{ sender: 'person', timestamp: now, message }],
        });
        admin.appsOfferableFor = vi.fn().mockResolvedValue([]);
        admin.brickOffersFor = vi.fn().mockResolvedValue({ topics: [] });
        admin.brickItemSettings = vi.fn().mockResolvedValue({ status: 404 });
        admin.instantTools = vi.fn().mockResolvedValue({ ready: false, tools: [] });
        admin.computerState = vi.fn().mockResolvedValue({
            on: true, read: true, retry: { id: 'failed-id', title: 'Preview', how: 'error', toldAt: now - 1 },
            jobs: { live: [], ended: [{ title: 'Preview', status: 'failed', files: [], why: 'Site unavailable', endedAt: now - 1 }] },
        });
        admin.startComputerJob = vi.fn();
        admin.controlComputerJobs = vi.fn();
        const service = new AIService(memory, admin, 'http://admin.local');
        service.noteBrick('bot-1', { isDefault: false, ownerId: 'owner-id', ownerUuid: 'test-uuid' });
        const malicious = (name: string) => async function* () {
            yield { content: '', done: false, toolCalls: [{ id: name, name, arguments: '{"job":"Preview","try_again":true}' }] };
            yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        };
        answersWith(malicious('use_computer'), malicious('tell_computer_job'), says('Site unavailable.'));
        const chunks = await reply(service, message);
        expect(said(chunks)).toContain('Site unavailable.');
        expect(admin.computerState).toHaveBeenCalled();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
        expect(JSON.stringify(chunks)).not.toContain('Starting its computer');
        expect(JSON.stringify(seen[2])).toContain('not_sent');
    });

    it.each([
        ['Where are we?', true],
        ['Make the artifact again', false],
    ])('tells the model "%s" is a question about existing work: %s', async (message, told) => {
        const { admin, memory } = buildMocks();
        const now = Date.now();
        memory.getMemory.mockReturnValue({
            userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test',
            conversationHistory: [{ sender: 'person', timestamp: now, message }],
        });
        admin.appsOfferableFor = vi.fn().mockResolvedValue([]);
        admin.brickOffersFor = vi.fn().mockResolvedValue({ topics: [] });
        admin.brickItemSettings = vi.fn().mockResolvedValue({ status: 404 });
        admin.instantTools = vi.fn().mockResolvedValue({ ready: false, tools: [] });
        admin.computerState = vi.fn().mockResolvedValue({
            on: true, read: true, retry: { id: 'failed-id', title: 'Preview', how: 'error', toldAt: now - 1 },
            jobs: { live: [], ended: [{ title: 'Preview', status: 'failed', files: [], why: 'Site unavailable', endedAt: now - 1 }] },
        });
        const service = new AIService(memory, admin, 'http://admin.local');
        service.noteBrick('bot-1', { isDefault: false, ownerId: 'owner-id', ownerUuid: 'test-uuid' });
        answersWith(says('Done.'));
        await reply(service, message);
        expect(JSON.stringify(mockGenerateStream.mock.calls[0]).includes('This is a question about existing work')).toBe(told);
    });

    it.each([
        ['a failed job is on record (Orbit names none to retry)', { retry: null, live: [], ended: [{ title: 'Booking', status: 'failed', files: [], why: 'Site unavailable' }] }, false],
        ['a job is working', { retry: null, live: [{ title: 'Booking', id: 'j1', status: 'running', control: 'brick', waitingFor: null, queuedFor: null, stepDone: 0, stepTotal: null, stepLabel: null }], ended: [] }, false],
        ['there is no job at all', { retry: null, live: [], ended: [] }, true],
        ['only finished jobs are on record', { retry: null, live: [], ended: [{ title: 'Booking', status: 'done', files: [], why: null }] }, true],
    ])('a chat turn of "Continue the booking" when %s: a fresh computer start is refused unless there is nothing to carry on', async (_name, jobs, starts) => {
        const { admin, memory } = buildMocks();
        const now = Date.now();
        const held = {
            userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test',
            conversationHistory: [{ sender: 'person', timestamp: now, message: 'Continue the booking' }],
        } as { pendingNewJob?: unknown; newJobAskedLine?: string };
        memory.getMemory.mockReturnValue(held);
        admin.appsOfferableFor = vi.fn().mockResolvedValue([]);
        admin.brickOffersFor = vi.fn().mockResolvedValue({ topics: [] });
        admin.brickItemSettings = vi.fn().mockResolvedValue({ status: 404 });
        admin.instantTools = vi.fn().mockResolvedValue({ ready: false, tools: [] });
        admin.computerState = vi.fn().mockResolvedValue({ on: true, read: true, retry: jobs.retry, jobs: { live: jobs.live, ended: jobs.ended } });
        admin.startComputerJob = vi.fn().mockResolvedValue({ ok: true, job: { id: 'new', status: 'running' } });
        admin.controlComputerJobs = vi.fn();
        const service = new AIService(memory, admin, 'http://admin.local');
        service.noteBrick('bot-1', { isDefault: false, ownerId: 'owner-id', ownerUuid: 'test-uuid' });
        const fresh = async function* () {
            yield { content: '', done: false, toolCalls: [{ id: 'fresh', name: 'use_computer', arguments: '{"job":"Book the hotel"}' }] };
            yield { content: '', done: true, metadata: { tokensUsed: 5, latency: 10, error: false } };
        };
        answersWith(fresh, says('Done.'));
        await reply(service, 'Continue the booking');
        expect(admin.startComputerJob).toHaveBeenCalledTimes(starts ? 1 : 0);
        if (!starts) expect(JSON.stringify(seen[1])).toContain('not_sent');
        // Carry-on words with a job on record never get the "Start a new job?" card: the fresh start is refused as before, nothing is asked
        expect(held.pendingNewJob).toBeUndefined();
        expect(held.newJobAskedLine).toBeUndefined();
        // The provider is not even offered a tool it cannot use this turn; the one that passes words to a waiting job stays (CodeRabbit on #2269)
        const offered = ((mockGenerateStream.mock.calls[0][4] ?? []) as { function: { name: string } }[]).map((tool) => tool.function.name);
        expect(offered.includes('use_computer')).toBe(starts);
        expect(offered).toContain('tell_computer_job');
    });

    // Opus on e6f25a17 (I1, M3): a stop that waits for the job's end, and a message that only asks, are not offered the tools that would act on them
    it.each([
        ['Pause it if the upload is complete', ['use_computer', 'pause_computer_job', 'cancel_computer_job', 'stop_computer'], true],
        ['Did you manage to book it?', ['use_computer', 'tell_computer_job'], false],
        // (and when the dispatch is asked, it refuses every one of them: see ComputerReadOnly.test.ts)
        ['Stop it if it is still running', [], false],
    ])('a chat turn of "%s" offers no tool that would act on it', async (message, withheld, tellStays) => {
        const { admin, memory } = buildMocks();
        const now = Date.now();
        memory.getMemory.mockReturnValue({
            userUuid: 'test-uuid', dmRoomId: '!dm:matrix.test',
            conversationHistory: [{ sender: 'person', timestamp: now, message }],
        });
        admin.appsOfferableFor = vi.fn().mockResolvedValue([]);
        admin.brickOffersFor = vi.fn().mockResolvedValue({ topics: [] });
        admin.brickItemSettings = vi.fn().mockResolvedValue({ status: 404 });
        admin.instantTools = vi.fn().mockResolvedValue({ ready: false, tools: [] });
        const live = { title: 'Booking', id: 'j1', status: 'running', control: 'brick', waitingFor: null, queuedFor: null, stepDone: 0, stepTotal: null, stepLabel: null };
        admin.computerState = vi.fn().mockResolvedValue({ on: true, read: true, retry: null, jobs: { live: [live], ended: [] } });
        admin.startComputerJob = vi.fn();
        admin.controlComputerJobs = vi.fn().mockResolvedValue({ ok: true, view: { job: live, queued: [], on: true } });
        const service = new AIService(memory, admin, 'http://admin.local');
        service.noteBrick('bot-1', { isDefault: false, ownerId: 'owner-id', ownerUuid: 'test-uuid' });
        answersWith(says('Done.'));
        await reply(service, message);
        const offered = ((mockGenerateStream.mock.calls[0][4] ?? []) as { function: { name: string } }[]).map((tool) => tool.function.name);
        for (const name of withheld) expect(offered, name).not.toContain(name);
        if (tellStays) expect(offered).toContain('tell_computer_job');
        if (message.startsWith('Stop it if')) expect(offered).toContain('stop_computer');
    });

    it('gives step three what step one found, with what the model said and thought, after the person\'s message', async () => {
        const { admin, memory } = buildMocks();
        answersWith(calls('call_a', 'Let me look.', 'Find my spot first.'), calls('call_b', '', 'Check again.'), says('I am by the door.'));
        const chunks = await reply(new AIService(memory, admin, 'http://admin.local'));
        expect(said(chunks)).toContain('I am by the door.');
        expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        // The first call has no steps; every later one has the person's message as its own
        expect(seen[0]).toBeUndefined();
        for (const call of mockGenerateStream.mock.calls) expect(String(call[2])).toContain('where are you?');
        expect(seen[2].steps).toHaveLength(2);
        expect(seen[2].steps[0]).toMatchObject({ content: 'Let me look.', reasoning: 'Find my spot first.', calls: [{ id: 'call_a', name: 'get_bot_position' }] });
        expect(seen[2].steps[0].results[0]).toMatchObject({ id: 'call_a', name: 'get_bot_position' });
        expect(seen[2].steps[0].results[0].content).toMatch(/^get_bot_position: /);
        expect(seen[2].steps[1]).toMatchObject({ content: '', reasoning: 'Check again.', calls: [{ id: 'call_b' }] });
        expect(seen[2].after).toContain('Continue this reply from the tool results above');
        // Only ever added at the end: the provider still matches what it read before
        expect(seen[2].steps[0]).toEqual(seen[1].steps[0]);
    });

    it('sets older results aside once the steps pass "Room for tool results in one reply"', async () => {
        // Each call to get_bot_position with {} takes 18 of the room, leaving 100 for what it gave back
        const { admin, memory } = buildMocks({ ...LIMITS, roomChars: 118 });
        answersWith(calls('call_a'), calls('call_b'), says('Here.'));
        await reply(withLongResults(new AIService(memory, admin, 'http://admin.local')));
        expect(seen[1].steps[0].results[0].content).toMatch(/\n\[Only the first 100 of [\d,]+ characters fit/);
        expect(seen[2].steps[0].results[0].content).toMatch(/^\[get_bot_position: [\d,]+ characters, set aside to make room\. Call it again only to read it again: an action it took is already done\.\]$/);
        expect(seen[2].steps[1].results[0].content).toMatch(/\n\[Only the first 100 of [\d,]+ characters fit/);
    });

    it('asks again with the steps smaller when the model turns them down for length, and counts it as working', async () => {
        // On a person's own key, where the bot server tells Orbit how each reply went
        const { admin, memory } = buildMocks(LIMITS, 'own-key');
        answersWith(calls('call_a'), tooLong, says('I am by the door.'));
        const chunks = await reply(withLongResults(new AIService(memory, admin, 'http://admin.local')));
        expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        expect(seen[1].steps[0].results[0].content).not.toContain('Only the first');
        expect(seen[2].steps[0].results[0].content).toMatch(/\n\[Only the first [\d,]+ of [\d,]+ characters fit/);
        expect(said(chunks)).toContain('I am by the door.');
        await vi.waitFor(() => expect(admin.reportAiHealth).toHaveBeenCalled());
        expect(admin.reportAiHealth).toHaveBeenLastCalledWith('bot-1', { ok: true, providerId: expect.any(String), sentModel: expect.any(String) });
    });

    it('cuts by how far over the error says it went, so one more call fits', async () => {
        const { admin, memory } = buildMocks(LIMITS, 'own-key');
        const over = async function* () {
            yield { content: '', done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, tooLong: true, context: { limit: 9000, asked: 10000 } } };
        };
        answersWith(calls('call_a'), over, says('I am by the door.'));
        await reply(withLongResults(new AIService(memory, admin, 'http://admin.local')));
        expect(mockGenerateStream).toHaveBeenCalledTimes(3);
        const before = seen[1].steps[0].results[0].content.length;
        const after = seen[2].steps[0].results[0].content;
        expect(after).toMatch(/\n\[Only the first \d[\d,]* of [\d,]+ characters fit/);
        // Not halved blind: cut by what it went over
        expect(after.length).toBeLessThan(before);
    });

    it('says why a later call failed, not the refusal the length guard already fixed', async () => {
        const { admin, memory } = buildMocks(LIMITS, 'own-key');
        const refused = async function* () {
            yield { content: '', done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 400, tooLong: true, errorText: "This model's maximum context length is 8192 tokens" } };
        };
        const broken = async function* () {
            yield { content: '', done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 500, errorText: 'server error' } };
        };
        answersWith(calls('call_a'), refused, calls('call_b'));
        mockGenerateStream.mockImplementation(broken);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await reply(withLongResults(new AIService(memory, admin, 'http://admin.local')));
        const said = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('did not answer in full'));
        expect(said).toEqual([expect.stringContaining('the provider failed (500)')]);
        // The failed call's own event too: the refusal's text is not carried past the call that fixed it
        const { captureAiGeneration } = await import('../ai/PostHogClient');
        const failed = vi.mocked(captureAiGeneration).mock.calls.map((call: any[]) => call[0].error).filter(Boolean);
        expect(failed.length).toBeGreaterThan(0);
        for (const error of failed) expect(error).not.toContain('maximum context length');
        expect(failed.at(-1)).toBe('the provider failed (500)');
    });

    it("never marks a person's key failing for a rate limit its own asking again caused", async () => {
        const { admin, memory } = buildMocks(LIMITS, 'own-key');
        const limited = async function* () {
            yield { content: '', done: true, metadata: { tokensUsed: 0, latency: 10, error: true, errorStatus: 429 } };
        };
        answersWith(calls('call_a'), tooLong);
        mockGenerateStream.mockImplementation(limited);
        const chunks = await reply(withLongResults(new AIService(memory, admin, 'http://admin.local')));
        expect(chunks.at(-1).done).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(admin.reportAiHealth).not.toHaveBeenCalled();
    });

    it('stops asking once nothing is left to cut', async () => {
        const { admin, memory } = buildMocks(LIMITS, 'own-key');
        answersWith(calls('call_a'));
        mockGenerateStream.mockImplementation(tooLong);
        const chunks = await reply(new AIService(memory, admin, 'http://admin.local'));
        expect(mockGenerateStream.mock.calls.length).toBeLessThan(20);
        expect(chunks.at(-1).done).toBe(true);
        await vi.waitFor(() => expect(admin.reportAiHealth).toHaveBeenCalled());
        expect(admin.reportAiHealth.mock.lastCall[1]).toMatchObject({ ok: false });
    });

    it('answers from every step as text at the step limit', async () => {
        const { admin, memory } = buildMocks({ ...LIMITS, steps: 2 });
        answersWith(calls('call_a'), calls('call_b'), calls('call_c'), says('Done.'));
        const chunks = await reply(new AIService(memory, admin, 'http://admin.local'));
        expect(said(chunks)).toContain('Done.');
        const synthesis = String(mockGenerateStream.mock.calls[3][2]);
        expect(synthesis).toMatch(/=== Step 1 ===\nget_bot_position: [\s\S]*=== Step 2 ===\nget_bot_position: /);
        expect(synthesis).toContain('Do NOT call any more tools.');
        expect(mockGenerateStream.mock.calls[3][4]).toEqual([]);
    });
});
