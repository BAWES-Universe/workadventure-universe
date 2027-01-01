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

import { describeWorkEnd, workSentText } from '../server/BrickWorkMessages';
import { PersistentMemory } from '../memory/PersistentMemory';
import { createHash } from 'node:crypto';

async function* asks() {
    yield { content: '', done: false, toolCalls: [{ id: 'c1', name: 'brick_work_ask', arguments: JSON.stringify({ name: 'Build Brick', ask: 'review the page' }) }] };
    yield { content: '', done: true, metadata: { tokensUsed: 1, latency: 1, error: false, truncated: false } };
}
async function* says() {
    yield { content: 'Asked.', done: false };
    yield { content: '', done: true, metadata: { tokensUsed: 1, latency: 1, error: false, truncated: false } };
}

/** One reply to the owner's message in their own chat with their Brick, the model asking Build Brick. */
async function turn(options: { worker?: boolean; guest?: boolean; request?: boolean; owner?: boolean; model?: string; said?: 'device' | 'call'; heard?: string; botId: string }) {
    const { AIService } = await import('../ai/AIService');
    generateStream.mockReset();
    generateStream.mockImplementationOnce(asks).mockImplementation(says);
    const admin: any = {
        getAIProviderCredentials: vi.fn().mockResolvedValue({ providerId: 'route-a', name: 'A', type: 'lmstudio', enabled: true, endpoint: 'http://localhost:1', apiKeyEncrypted: null, model: options.model ?? 'glaze', temperature: 0.7, maxTokens: 512, supportsStreaming: true, settings: {} }),
        trackAIUsage: vi.fn().mockResolvedValue(undefined),
        getRoomMetadata: vi.fn().mockResolvedValue(null),
        getAvailableAIProviders: vi.fn().mockResolvedValue([]),
        isConfigured: vi.fn(() => true),
        appsOfferableFor: vi.fn().mockResolvedValue([]),
        brickOffersFor: vi.fn().mockResolvedValue({ after: 3, topics: [] }),
        computerState: vi.fn().mockResolvedValue({ on: false, retry: null }),
        brickItemSettings: vi.fn().mockResolvedValue(options.owner === false ? { ok: false, status: 404, error: 'Not found' } : { timeZone: 'UTC', workdays: [0, 1, 2, 3, 4], limits: {} }),
        instantTools: vi.fn().mockResolvedValue({ ready: false, tools: [] }),
    };
    const memory: any = {
        userUuid: 'owner-uuid',
        isGuest: options.guest === true,
        dmRoomId: '!owner:test',
        dmEventId: '$asked',
        ...(options.request === false ? {} : { workRequest: { instruction: options.heard ?? 'Ask Build Brick to review the page', files: [] } }),
        // A spoken turn, and the link it came over when it was said into their own device
        ...(options.said ? { dmSpoken: true, ...(options.said === 'device' ? { dmVia: 'd1:1' } : {}) } : {}),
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

    // The tool call and Orbit both check again, so only the turn itself shows whether these two held
    it.each([
        ['Orbit says the person is not the owner', { owner: false, botId: 'mock-5' }],
        ['the route that answers cannot be named in full', { model: '', botId: 'mock-6' }],
    ])('builds no turn to ask from when %s', async (_label, options) => {
        const { memory, offered, command } = await turn(options);
        expect(memory.workTurn).toBeUndefined();
        expect(offered).toBe(false);
        expect(command).not.toHaveBeenCalled();
    });
});

describe('asking another Brick out loud', () => {
    it('from their own device, asking is the yes: the request is sent as if typed', async () => {
        const { command, memory } = await turn({ said: 'device', botId: 'mock-7' });
        expect(command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: 'ask', toName: 'Build Brick', ask: 'review the page', eventId: '$asked' }));
        expect(memory.pendingWork).toBe('job-1');
    });

    it('sends nothing when the name they said is not the one the model asks, so a misheard name is never guessed', async () => {
        const { command, memory } = await turn({ said: 'device', heard: 'Ask Bill Brick to review the page', botId: 'mock-8' });
        expect(command).not.toHaveBeenCalled();
        expect(memory.pendingWork).toBeUndefined();
    });

    it('in a call it still waits for a typed line', async () => {
        const { command } = await turn({ said: 'call', botId: 'mock-9' });
        expect(command).not.toHaveBeenCalled();
    });
});

describe('messages that wait for an answer', () => {
    it('are marked as joined when more than one is answered at once, so no request is made from them', async () => {
        const { DmReplyService } = await import('../server/DmReplyService');
        const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
        let release!: () => void;
        const first = new Promise<void>((resolve) => (release = resolve));
        const replyNow = vi.fn(async (_bot: string, _person: unknown, _text: string, _files: unknown[], _hooks: { joined?: boolean }) => {
            await first;
            return { text: 'ok', media: [] };
        });
        Object.assign(dm, { queues: new Map(), waiting: new Map(), replyNow });
        const who = { matrixUserId: '@fig:test', uuid: 'owner-uuid', name: 'Fig', isGuest: false };
        const replies = ['one', 'Ask Build Brick to check it', 'and the other page'].map((text) => dm.reply('mock', who, text));
        release();
        await Promise.all(replies);
        expect(replyNow.mock.calls.map((call) => [call[2], call[4].joined])).toEqual([
            ['one', undefined],
            ['Ask Build Brick to check it\nand the other page', true],
        ]);
    });
});

describe('what a request may be made from', () => {
    async function replyNow(text: string, hooks: Record<string, unknown> = {}, person: Record<string, unknown> = {}, words = 'Asked.', kept?: PersistentMemory) {
        const { DmReplyService } = await import('../server/DmReplyService');
        const { ConversationMemory } = await import('../memory/ConversationMemory');
        const conversationMemory = kept ?? new ConversationMemory();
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
                    yield { content: words, done: true };
                },
                botLimitsFor: () => ({ fileTextChars: 0 }),
                readCharsFor: () => 50_000,
            },
            conversationMemory,
            conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
            collectImageUrls: async () => [],
        });
        const who = { matrixUserId: '@fig:test', uuid: 'owner-uuid', name: 'Fig', isGuest: false, ...person };
        (dm as any).queues ??= new Map();
        (dm as any).waiting ??= new Map();
        const reply = await (dm as any).replyNow('mock', who, text, [], { roomId: '!owner:test', eventId: '$asked', ...hooks });
        return { seen, reply, dm, conversationMemory };
    }

    it('starts each turn with no request or job left from the one before', async () => {
        const { dm, conversationMemory } = await replyNow('Hello');
        const memory = conversationMemory.getMemory('mock', -1)!;
        memory.workTurn = { eventId: '$old' } as never;
        memory.pendingWork = 'job-old';
        let left: unknown;
        Object.assign((dm as any).aiService, {
            generateBotResponseStream: async function* () {
                left = [memory.workTurn, memory.pendingWork];
                yield { content: 'Hi.', done: true };
            },
        });
        const who = { matrixUserId: '@fig:test', uuid: 'owner-uuid', name: 'Fig', isGuest: false };
        const reply = await (dm as any).replyNow('mock', who, 'Hello again', [], { roomId: '!owner:test', eventId: '$next' });
        expect(left).toEqual([undefined, undefined]);
        expect(reply.work).toBeUndefined();
    });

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

    it.each([
        ['Ask Build Brick to review the page', 'Request sent. The answer will come to this chat.'],
        ['اطلب من Build Brick مراجعة الصفحة', 'تم إرسال الطلب. ستصل الإجابة إلى هذه المحادثة.'],
    ])('says the request went when the model wrote no words with it (%s)', async (text, line) => {
        const { reply } = await replyNow(text, {}, {}, '');
        expect(reply).toMatchObject({ text: line, work: 'job-1' });
    });

    const persistent = () => new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });

    // The mark lets a line from their own device ask another Brick, so it must not stay on for what is said in a call
    it('takes the device mark off when a call turn follows a device turn', async () => {
        const said = { outLoud: true, inCall: true };
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page', { ...said, via: 'd1:1', device: { heard: {} } });
        const memory = conversationMemory.getMemory('mock', -1)!;
        expect(memory).toMatchObject({ dmSpoken: true, dmVia: 'd1:1' });
        let marks: unknown;
        Object.assign((dm as any).aiService, {
            generateBotResponseStream: async function* () {
                marks = [memory.dmSpoken, memory.dmVia];
                yield { content: 'Type it in the chat.', done: true };
            },
        });
        const who = { matrixUserId: '@fig:test', uuid: 'owner-uuid', name: 'Fig', isGuest: false };
        await (dm as any).replyNow('mock', who, 'Ask Build Brick to review the page', [], { roomId: '!owner:test', eventId: '$called', ...said });
        expect(marks).toEqual([true, undefined]);
    });

    it('keeps what was said about the request in the history of that chat', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page');
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: () => false });
        expect(conversationMemory.getMemory('mock', -1)!.conversationHistory.at(-1)).toMatchObject({ sender: 'bot', message: 'Build Brick: the page is fine.' });
        expect(conversationMemory.getMemory('mock', -1)!.relationship.keptWork).toEqual(['job-1']);
    });

    it('keeps the outcome of one request once, and each request’s own even when the words match', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page');
        for (const work of ['job-1', 'job-1', 'job-2']) await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Stopped.', { work, unless: () => false });
        expect(conversationMemory.getMemory('mock', -1)!.conversationHistory.filter((line) => line.message === 'Stopped.')).toHaveLength(2);
        // Remembered however far the history has moved on
        conversationMemory.getMemory('mock', -1)!.conversationHistory.length = 0;
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Stopped.', { work: 'job-1', unless: () => false });
        expect(conversationMemory.getMemory('mock', -1)!.conversationHistory).toEqual([]);
    });

    it.each([
        ['the person was forgotten', (memory: PersistentMemory) => memory.forget('mock', { everyone: false, userUuids: ['owner-uuid'] })],
        ['everyone was forgotten', (memory: PersistentMemory) => memory.forget('mock', { everyone: true, userUuids: [] })],
        ['one thing of theirs was forgotten', (memory: PersistentMemory) => memory.forgetItems('mock', [{ id: 'f1', userUuid: 'owner-uuid', itemKey: 'fact:x', at: 1 }])],
    ])('does not write the outcome down when %s while it was on its way', async (_case, forget) => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page', {}, {}, 'Asked.', persistent());
        const memory = conversationMemory as PersistentMemory;
        const watch = dm.watchForgets('mock', 'owner-uuid');
        forget(memory);
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: watch.happened });
        watch.done();
        expect((memory.getMemory('mock', -1)?.conversationHistory ?? []).some((line) => line.message.includes('the page is fine'))).toBe(false);
    });

    it('counts a Forget another server took, read from the shared store while the outcome waited', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page', {}, {}, 'Asked.', persistent());
        const watch = dm.watchForgets('mock', 'owner-uuid');
        expect(watch.happened()).toBe(false);
        (conversationMemory as any).mergeStored({ pending: [{ botId: 'mock', userUuid: 'owner-uuid', itemKey: 'fact:x', kind: 'fact', since: 1, first: 1 }], ledger: [] });
        expect(watch.happened()).toBe(true);
        watch.done();
    });

    it('is not saved until the newer save that took its place is taken', async () => {
        const memory = persistent();
        let first!: (ok: boolean) => void;
        let second!: (ok: boolean) => void;
        const save = vi
            .spyOn(memory.getMemoryStorage(), 'saveMemory')
            .mockImplementationOnce(() => new Promise<boolean>((resolve) => (first = resolve)))
            .mockImplementationOnce(() => new Promise<boolean>((resolve) => (second = resolve)));
        memory.addMessage('mock', 1, 'the outcome', 'bot');
        memory.setUserUuid('mock', 1, 'owner-uuid', true);
        const older = memory.saveNow('mock', 1);
        await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        memory.addMessage('mock', 1, 'and another line', 'bot');
        const newer = memory.saveNow('mock', 1);
        let answered = false;
        void older.then(() => (answered = true));
        // Not sent, because the newer one goes in its place
        first(false);
        await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
        expect(answered).toBe(false);
        second(false);
        expect(await older).toBe(false);
        expect(await newer).toBe(false);
    });

    it('saves the requests handed over in every chat of the person, whichever chat saves', async () => {
        const memory = persistent();
        const save = vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(true);
        for (const playerId of [1, 2]) {
            memory.addMessage('mock', playerId, `line ${playerId}`, 'bot');
            memory.setUserUuid('mock', playerId, 'owner-uuid', true);
        }
        memory.getMemory('mock', 1)!.relationship.keptWork = ['job-1'];
        memory.getMemory('mock', 2)!.relationship.keptWork = [];
        await memory.saveNow('mock', 2);
        expect(save.mock.lastCall![1].relationship.keptWork).toEqual(['job-1']);
    });

    it('knows a person whose id is an address by the form a Forget may name them in', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page', {}, {}, 'Asked.', persistent());
        const watch = dm.watchForgets('mock', 'fig@example.test');
        const saved = `unverified-${createHash('sha256').update('fig@example.test').digest('hex').slice(0, 32)}`;
        (conversationMemory as PersistentMemory).forget('mock', { everyone: false, userUuids: [saved] });
        expect(watch.happened()).toBe(true);
        watch.done();
    });

    it('leaves the last meeting as it was, since nobody met', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page');
        conversationMemory.getMemory('mock', -1)!.relationship.lastMet = 1000;
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: () => false });
        expect(conversationMemory.getMemory('mock', -1)!.relationship.lastMet).toBe(1000);
    });

    it('waits for the reply being written, so what the person answered is still the last line it reads', async () => {
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page');
        let finish!: () => void;
        const writing = new Promise<void>((resolve) => (finish = resolve));
        (dm as any).queues = new Map([['mock|@fig:test', writing]]);
        const kept = dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: () => false });
        await new Promise((resolve) => setImmediate(resolve));
        expect(conversationMemory.getMemory('mock', -1)!.relationship.keptWork).toBeUndefined();
        finish();
        await kept;
        expect(conversationMemory.getMemory('mock', -1)!.relationship.keptWork).toEqual(['job-1']);
    });

    it('does not batch words typed after it into an answer that was in line before it', async () => {
        const { dm } = await replyNow('Ask Build Brick to review the page');
        (dm as any).queues = new Map([['mock|@fig:test', new Promise<void>(() => {})]]);
        (dm as any).waiting = new Map([['mock|@fig:test', { texts: ['and the footer'] }]]);
        void dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: () => false });
        expect((dm as any).waiting.has('mock|@fig:test')).toBe(false);
    });

    it.each([
        ['a chat that just opened', false],
        ['a chat already under way', true],
    ])('keeps what was handed over when memories meet in %s', (_case, talking) => {
        const memory = persistent();
        const chat = (playerId: number, work: string) => {
            memory.addMessage('mock', playerId, `line ${work}`, 'bot');
            memory.setUserUuid('mock', playerId, 'owner-uuid', true);
            memory.getMemory('mock', playerId)!.relationship.keptWork = [work];
        };
        chat(1, 'job-1');
        if (talking) {
            memory.addMessage('mock', 2, 'hello', 'person');
            memory.getMemory('mock', 2)!.relationship.keptWork = ['job-2'];
        }
        memory.setUserUuid('mock', 2, 'owner-uuid', true);
        expect(memory.getMemory('mock', 2)!.relationship.keptWork!.sort()).toEqual(talking ? ['job-1', 'job-2'] : ['job-1']);
    });

    it('saves before it says it is kept, and says it is not when Orbit did not take it', async () => {
        const memory = persistent();
        const save = vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(false);
        const { dm } = await replyNow('Ask Build Brick to review the page', {}, {}, 'Asked.', memory);
        const keep = () => dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: () => false });
        await expect(keep()).rejects.toThrow('could not be saved');
        save.mockResolvedValue(true);
        // Offered again: the line is there once, and is saved this time
        await keep();
        expect(save).toHaveBeenLastCalledWith('mock', expect.objectContaining({ userUuid: 'owner-uuid' }), 'periodic', expect.any(Function), expect.any(Function));
        expect(memory.getMemory('mock', -1)!.conversationHistory.filter((line) => line.message.includes('the page is fine'))).toHaveLength(1);
    });

    it('still writes it down when another person was forgotten meanwhile', async () => {
        const memory = persistent();
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(true);
        const { dm, conversationMemory } = await replyNow('Ask Build Brick to review the page', {}, {}, 'Asked.', memory);
        const watch = dm.watchForgets('mock', 'owner-uuid');
        (conversationMemory as PersistentMemory).forget('mock', { everyone: false, userUuids: ['someone-else'] });
        await dm.keepSaid('mock', '@fig:test', 'owner-uuid', 'Build Brick: the page is fine.', { work: 'job-1', unless: watch.happened });
        watch.done();
        expect(conversationMemory.getMemory('mock', -1)!.conversationHistory.at(-1)).toMatchObject({ message: 'Build Brick: the page is fine.' });
    });
});

describe('the one line that says how a request ended', () => {
    it.each([
        ['ページを確認してください', '依頼を送りました。回答はこのチャットに届きます。', '停止しました。'],
        ['Bitte prüfe die Seite und sag mir was nicht stimmt', 'Anfrage gesendet. Die Antwort kommt in diesen Chat.', 'Angehalten.'],
    ])('is in the language the request was written in (%s)', (ask, sent, stopped) => {
        expect(workSentText(ask)).toBe(sent);
        expect(describeWorkEnd({ status: 'stopped', reason: 'stopped', effects: [], toName: 'Build Brick', ask })).toBe(stopped);
    });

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

    it('puts no mark on the line that replaces a reply held back because someone else joined', async () => {
        reply = { text: 'From your notes.', media: [], work: 'job-1', usedReviewNotes: true };
        vi.spyOn(bridge as any, 'stillTheirs').mockReturnValue(false);
        await bridge.onEvent({ type: 'm.room.message', event_id: '$asked', room_id: ROOM, sender: ALICE, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: 'Ask Build Brick to review the page' } });
        const sent = () => JSON.stringify([client.sendMessage.mock.calls, client.sendText.mock.calls]);
        await vi.waitFor(() => expect(client.sendMessage.mock.calls.length + client.sendText.mock.calls.length).toBeGreaterThan(0));
        expect(sent()).not.toContain('From your notes.');
        expect(sent()).not.toContain('universe.brick_work');
    });

    it('tells the work service when the person leaves, which is what Clear chat does', async () => {
        const cleared = vi.fn();
        bridge.onChatCleared(cleared);
        client.getJoinedMembers = vi.fn(async () => [BOT_USER]);
        await bridge.onEvent({ type: 'm.room.member', event_id: '$left', room_id: ROOM, sender: ALICE, state_key: ALICE, content: { membership: 'leave' } });
        expect(cleared.mock.calls).toEqual([[BOT, ROOM]]);
    });

    it('marks what the worker says as the end of that request', async () => {
        const spoken = await bridge.speakInDirectChat(BOT, ALICE, 'The page is fine.', 'brick-work:job-1', { room: ROOM, work: 'job-1' });
        expect(spoken).toMatchObject({ ok: true, eventId: '$evt' });
        expect(contents().at(-1)).toMatchObject({ body: 'The page is fine.', 'universe.brick_work': { v: 1, id: 'job-1', at: 'end' } });
    });
});
