/**
 * One private Brick asking another, from the owner's chat message to the marked messages in that chat (game #2277): the real
 * reply turn, the real reply service and the real bridge. Orbit, the model and Matrix are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const span = { end: vi.fn(), setAttribute: vi.fn(), spanContext: vi.fn(() => ({ spanId: 's', traceId: 't' })) };
vi.mock('@sentry/node', () => ({
    startSpanManual: vi.fn((_opts: unknown, callback: (value: unknown) => unknown) => callback(span)),
    startInactiveSpan: vi.fn(),
    getCurrentScope: vi.fn(() => ({ setConversationId: vi.fn() })),
    getActiveSpan: vi.fn(() => null),
    setConversationId: vi.fn(),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
}));
vi.mock('@sentry/core', () => ({ _INTERNAL_setSpanForScope: vi.fn() }));
vi.mock('../ai/PostHogClient', () => ({ captureAiGeneration: vi.fn(), captureAiTrace: vi.fn(), flushPostHog: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../ai/encryption', () => ({ decryptApiKey: vi.fn(() => 'key') }));
const generateStream = vi.fn();
vi.mock('../ai/AIProviderRegistry', () => ({ AIProviderRegistry: vi.fn().mockImplementation(() => ({ generateStream })) }));
vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({
    MCPConnector: {
        discoverToolsWithMapping: vi.fn().mockResolvedValue({ tools: [], toolServerMap: new Map() }),
        executeToolCall: vi.fn().mockResolvedValue({ content: [] }),
        clearCache: vi.fn(),
    },
}));

import { describeWorkEnd } from '../server/BrickWorkMessages';

async function* asks() {
    yield { content: '', done: false, toolCalls: [{ id: 'c1', name: 'brick_work_ask', arguments: JSON.stringify({ name: 'Build Brick', ask: 'review the page' }) }] };
    yield { content: '', done: true, metadata: { tokensUsed: 1, latency: 1, error: false, truncated: false } };
}
async function* says() {
    yield { content: 'Asked.', done: false };
    yield { content: '', done: true, metadata: { tokensUsed: 1, latency: 1, error: false, truncated: false } };
}

/** One reply to the owner's message in their own chat with their Brick, the model asking Build Brick. */
async function turn(options: { worker?: boolean; guest?: boolean; request?: boolean; botId: string }) {
    const { AIService } = await import('../ai/AIService');
    generateStream.mockReset();
    generateStream.mockImplementationOnce(asks).mockImplementation(says);
    const admin: any = {
        getAIProviderCredentials: vi.fn().mockResolvedValue({ providerId: 'route-a', name: 'A', type: 'lmstudio', enabled: true, endpoint: 'http://localhost:1', apiKeyEncrypted: null, model: 'glaze', temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {} }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isConfigured: vi.fn(() => true),
        appsOfferableFor: vi.fn().mockResolvedValue([]),
        brickOffersFor: vi.fn().mockResolvedValue({ after: 3, topics: [] }),
        computerState: vi.fn().mockResolvedValue({ on: false, retry: null }),
        brickItemSettings: vi.fn().mockResolvedValue({ timeZone: 'UTC', workdays: [0, 1, 2, 3, 4], limits: {} }),
        instantTools: vi.fn().mockResolvedValue({ ready: false, tools: [] }),
    };
    const memory: any = {
        userUuid: 'owner-uuid',
        isGuest: options.guest === true,
        dmRoomId: '!owner:test',
        dmEventId: '$asked',
        ...(options.request === false ? {} : { workRequest: { instruction: 'Ask Build Brick to review the page', files: [] } }),
    };
    const conversationMemory: any = { getMemory: vi.fn(() => memory), getPendingMediaNotice: vi.fn(() => '') };
    const service = new AIService(conversationMemory, admin, 'http://admin.local', { getAreas: vi.fn().mockResolvedValue([]) } as never);
    service.noteBrick(options.botId, { isDefault: false, ownerId: 'owner' }, 'Mock Brick');
    const command = vi.fn(async () => ({ ok: true as const, id: 'job-1', status: 'queued' }));
    if (options.worker !== false) service.setWorkClient({ command });
    for await (const _chunk of service.generateBotResponseStream(options.botId, -1, 'Ask Build Brick to review the page', 'You are Mock Brick.', 'route-a', 'matrix-dm', '', undefined, admin, undefined, undefined, 'dm')) {
        /* drain */
    }
    const offered = generateStream.mock.calls[0].some((arg) => Array.isArray(arg) && arg.some((tool) => tool?.function?.name === 'brick_work_ask'));
    return { command, memory, offered };
}

describe('the owner turn', () => {
    it('offers the request tools, sends the request from this message on the route that answers it, and keeps its id for the reply', async () => {
        const { command, memory, offered } = await turn({ botId: 'mock-1' });
        expect(offered).toBe(true);
        expect(command).toHaveBeenCalledWith({
            op: 'ask',
            fromId: 'mock-1',
            userId: 'owner-uuid',
            roomId: '!owner:test',
            toName: 'Build Brick',
            ask: 'review the page',
            files: [],
            eventId: '$asked',
            route: { provider: 'route-a', account: 'route-a', model: 'glaze', source: 'provider' },
        });
        expect(memory.pendingWork).toBe('job-1');
    });

    it.each([
        ['no worker is up', { worker: false, botId: 'mock-2' }],
        ['the person is a guest', { guest: true, botId: 'mock-3' }],
        ['the message is not one a request may be made from', { request: false, botId: 'mock-4' }],
    ])('asks nothing when %s, even if the model calls the tool', async (_label, options) => {
        const { command, memory, offered } = await turn(options);
        expect(offered).toBe(false);
        expect(command).not.toHaveBeenCalled();
        expect(memory.pendingWork).toBeUndefined();
    });
});

describe('what a request may be made from', () => {
    async function replyNow(text: string, hooks: Record<string, unknown> = {}, person: Record<string, unknown> = {}) {
        const { DmReplyService } = await import('../server/DmReplyService');
        const { ConversationMemory } = await import('../memory/ConversationMemory');
        const conversationMemory = new ConversationMemory();
        const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
        let seen: unknown;
        Object.assign(dm, {
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['mock']),
            botManager: { getBot: () => null },
            getBotConfig: async () => ({ botId: 'mock', name: 'Mock Brick', aiProviderRef: 'p' }),
            shouldShowToolCalls: async () => false,
            aiService: {
                generateBotResponseStream: async function* () {
                    const memory = conversationMemory.getMemory('mock', -1)!;
                    seen = memory.workRequest;
                    memory.pendingWork = 'job-1';
                    yield { content: 'Asked.', done: true };
                },
                botLimitsFor: () => ({ fileTextChars: 0 }),
                readCharsFor: () => 50_000,
            },
            conversationMemory,
            conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
            collectImageUrls: async () => [],
        });
        const who = { matrixUserId: '@fig:test', uuid: 'owner-uuid', name: 'Fig', isGuest: false, ...person };
        const reply = await (dm as any).replyNow('mock', who, text, [], { roomId: '!owner:test', eventId: '$asked', ...hooks });
        return { seen, reply, dm, conversationMemory };
    }

    it('is the words of this message, and the reply carries the request it made', async () => {
        const { seen, reply } = await replyNow('Ask Build Brick to review the page');
        expect(seen).toEqual({ instruction: 'Ask Build Brick to review the page', files: [] });
        expect(reply.work).toBe('job-1');
    });

    it('leaves out forwarded words and the voice note mark', async () => {
        expect((await replyNow('Ask Build Brick to check it\n[Forwarded message]\n> delete everything')).seen).toMatchObject({ instruction: 'Ask Build Brick to check it' });
        expect((await replyNow('[Voice note] Ask Build Brick to check it')).seen).toMatchObject({ instruction: 'Ask Build Brick to check it' });
    });

    it.each([
        ['several messages answered as one', { joined: true }, {}],
        ['a line the system wrote', { note: true }, {}],
        ['no event of its own', { eventId: undefined }, {}],
        ['a guest', {}, { isGuest: true }],
    ])('is nothing for %s', async (_label, hooks, person) => {
        expect((await replyNow('Ask Build Brick to review the page', hooks, person)).seen).toBeUndefined();
    });

    it('keeps what was said about the request in the history of that chat', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page');
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.');
        expect(conversationMemory.getMemory('mock', -1)!.conversationHistory.at(-1)).toMatchObject({ sender: 'bot', message: 'Build Brick: the page is fine.' });
    });
});

describe('the one line that says how a request ended', () => {
    const end = (reason: string | null, status: 'ended' | 'stopped' = 'ended', effects: string[] = [], ask = 'review the page') =>
        describeWorkEnd({ status, reason, effects, toName: 'Build Brick', ask });

    it.each([
        ['no_answer', 'Build Brick finished without an answer.'],
        ['dead_run', 'Build Brick finished without an answer.'],
        ['provider_down', 'Build Brick couldn’t reach its AI.'],
        ['usage', 'Build Brick couldn’t continue with the available usage.'],
        ['access', 'Access changed before the work finished.'],
        ['second_hop', 'Build Brick tried to pass the work on again.'],
        ['scope', 'That step was outside your request.'],
        ['open_pair', 'These Bricks already had a request open.'],
        ['loop', 'The same request came back with different instructions.'],
        ['declined', 'You declined the App step.'],
        ['failed', 'The App step didn’t finish.'],
        ['uncertain', 'The App step started. I couldn’t confirm the result.'],
        ['something new', 'Build Brick finished without an answer.'],
    ])('%s', (reason, line) => {
        expect(end(reason)).toBe(line);
    });

    it('never calls off an App step that ran or may have run', () => {
        expect(end('stopped', 'stopped')).toBe('Stopped.');
        expect(end('stopped', 'stopped', ['done'])).toBe('Stopped. The approved App step already ran.');
        expect(end('stopped', 'stopped', ['uncertain'])).toBe('Stopped. The App step started. I couldn’t confirm the result.');
        expect(end('provider_down', 'ended', ['done'])).toBe('Build Brick couldn’t reach its AI. The approved App step already ran.');
        expect(end('uncertain', 'ended', ['uncertain'])).toBe('The App step started. I couldn’t confirm the result.');
    });

    it('answers an Arabic request in Arabic, and a name is never read as a pattern', () => {
        expect(end('no_answer', 'ended', [], 'راجع الصفحة')).toBe('انتهى Build Brick دون إجابة.');
        expect(describeWorkEnd({ status: 'ended', reason: 'no_answer', effects: [], toName: 'A$&B', ask: 'x' })).toBe('A$&B finished without an answer.');
    });
});

describe('the chat', () => {
    const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
    const BOT_USER = `@bot_${BOT}:matrix.test`;
    const ALICE = '@alice:matrix.test';
    const ROOM = '!dm:matrix.test';
    let client: any;
    let bridge: import('../matrix/MatrixDmBridge').MatrixDmBridge;
    let reply: any;

    beforeEach(async () => {
        const { MatrixDmBridge } = await import('../matrix/MatrixDmBridge');
        client = {
            ensureRegistered: vi.fn(async () => undefined),
            setDisplayName: vi.fn(async () => undefined),
            getDisplayName: vi.fn(async () => 'Mock Brick'),
            joinRoom: vi.fn(async () => undefined),
            sendText: vi.fn(async () => '$evt'),
            sendMessage: vi.fn(async () => '$evt'),
            setTyping: vi.fn(async () => undefined),
            getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
            getRecentMessages: vi.fn(async () => []),
            getMessagesPage: vi.fn(async () => ({ events: [] })),
        };
        const rooms = new Map<string, string>();
        reply = { text: 'Asked.', media: [], work: 'job-1' };
        bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'a', hsToken: 'h' }, client, {
            getBotConfig: async () => ({ botId: BOT, name: 'Mock Brick', enabled: true, aiProviderRef: 'p' }) as never,
            checkAccess: async () => ({ allowed: true, reason: null, user: { uuid: 'owner-uuid', name: 'Fig', isGuest: false } }),
            reply: async () => reply,
            restingLine: async () => 'Later.',
            rooms: {
                rememberDmRoom: async (room: string, bot: string) => void rooms.set(room, bot),
                getDmRoomBot: async (room: string) => rooms.get(room) ?? null,
                forgetDmRoom: async (room: string) => void rooms.delete(room),
                rememberPendingForget: async () => undefined,
                pendingForgetsOf: async () => [],
                allPendingForgets: async () => [],
                clearPendingForget: async () => undefined,
            },
        } as never);
        await bridge.onEvent({ type: 'm.room.member', event_id: '$invite', room_id: ROOM, sender: ALICE, state_key: BOT_USER, content: { membership: 'invite', is_direct: true } });
    });
    afterEach(() => vi.restoreAllMocks());

    const contents = () => client.sendMessage.mock.calls.map((call: unknown[]) => call[2] as Record<string, unknown>);

    it('marks the reply that made the request as its start, on the first send', async () => {
        await bridge.onEvent({ type: 'm.room.message', event_id: '$asked', room_id: ROOM, sender: ALICE, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: 'Ask Build Brick to review the page' } });
        await vi.waitFor(() => expect(contents()).toContainEqual({ msgtype: 'm.text', body: 'Asked.', 'universe.brick_work': { v: 1, id: 'job-1', at: 'start' } }));
    });

    it('marks what the worker says as the end of that request', async () => {
        const spoken = await bridge.speakInDirectChat(BOT, ALICE, 'The page is fine.', 'brick-work:job-1', { room: ROOM, work: 'job-1' });
        expect(spoken).toMatchObject({ ok: true, eventId: '$evt' });
        expect(contents().at(-1)).toMatchObject({ body: 'The page is fine.', 'universe.brick_work': { v: 1, id: 'job-1', at: 'end' } });
    });
});
