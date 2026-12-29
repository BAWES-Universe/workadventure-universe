import { expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../../matrix/MatrixDmBridge';
import { BrickHandsService } from '../../server/BrickHandsService';
import { model, orbit, sleep } from './orbitHarness';

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const ROOM = '!dm:matrix.test';
const person = { matrixUserId: ALICE, uuid: 'uuid-alice', name: 'Alice', isGuest: false };

async function dmWith(hands?: unknown) {
    const { DmReplyService } = await import('../../server/DmReplyService');
    const { ConversationMemory } = await import('../../memory/ConversationMemory');
    const dm = Object.create(DmReplyService.prototype) as any;
    Object.assign(dm, {
        playerIds: new Map(), nextPlayerId: -1, loadedBots: new Set([BOT]), queues: new Map(), waiting: new Map(),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => false,
        aiService: { botLimitsFor: () => ({ fileTextChars: 2_000_000 }), readCharsFor: () => 50_000 },
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        collectImageUrls: async () => [],
        roomLinkFor: async () => undefined,
        hands,
    });
    return dm;
}

it('a message typed during work does not throw away what the work made and has not shown yet', async () => {
    const hands = { working: () => true, place: () => ({ turn: async () => {}, done: () => {} }), take: async () => ({ taken: true }), hear: async () => null };
    const dm = await dmWith(hands);
    const people = dm.handsPeople();
    const playerId = await people.ready(BOT, person, ROOM);
    // a first message, so the memory exists, then the work leaves an artifact and an App offer for its next words
    await dm.replyNow(BOT, person, 'make me a page and read my mail', [], { roomId: ROOM });
    const memory = dm.conversationMemory.getMemory(BOT, playerId);
    memory.pendingArtifacts.push({ id: 'a1', version: 1, title: 'Page', kind: 'page', maker: 'Guide' });
    memory.pendingBricks.push({ kind: 'app', topic: 't', app: 'gmail', name: 'Gmail', connectKind: 'x', state: 'new', connectionId: null, ask: 'Connect Gmail?', asked: true, other: null });
    await dm.reply(BOT, person, 'make it blue please', [], { roomId: ROOM });
    const reply = await people.reply(BOT, person, playerId, 'Here is your page.', ROOM);
    expect({ artifacts: reply.artifacts?.length ?? 0, bricks: reply.bricks?.length ?? 0 }).toEqual({ artifacts: 1, bricks: 1 });
});

it('a second try after a computer file missed does not show the other parts twice', async () => {
    const byTxn = new Map<string, string>();
    const seen: any[] = [];
    let n = 0, uploads = 0;
    const client: any = {
        ensureRegistered: vi.fn(async () => {}), setDisplayName: vi.fn(async () => {}), getDisplayName: vi.fn(async () => 'Guide'),
        joinRoom: vi.fn(async () => {}), leaveRoom: vi.fn(async () => {}),
        sendText: vi.fn(async (_u: string, _r: string, body: string) => { seen.push(body); return `$${++n}`; }),
        sendMessage: vi.fn(async (_u: string, _r: string, c: any, txn?: string) => {
            if (txn && byTxn.has(txn)) return byTxn.get(txn);
            seen.push(c.filename ? `file ${c.filename}` : c['universe.artifact'] || JSON.stringify(c).includes('a1') ? 'artifact card' : c.body);
            const id = `$${++n}`; if (txn) byTxn.set(txn, id); return id;
        }),
        sendEvent: vi.fn(async () => '$e'), setTyping: vi.fn(async () => {}), getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
        getRecentMessages: vi.fn(async () => []), getMessagesPage: vi.fn(async () => ({ events: [] })), redactEvent: vi.fn(async () => {}), forgetRoom: vi.fn(async () => {}),
        uploadMedia: vi.fn(async () => { if (++uploads === 1) throw new Error('timeout'); return 'mxc://m/abc'; }),
    };
    const rooms = new Map<string, string>();
    const bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'a', hsToken: 'h' } as never, client, {
        getBotConfig: async () => ({ botId: BOT, name: 'Guide', enabled: true, aiProviderRef: 'p' }),
        checkAccess: async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } }),
        reply: async () => ({ text: 'x', media: [] }), restingLine: async () => 'x',
        rooms: { rememberDmRoom: async (r: string, b: string) => void rooms.set(r, b), getDmRoomBot: async (r: string) => rooms.get(r) ?? null, forgetDmRoom: async () => {},
            findDmRoomOf: async () => ROOM, rememberPendingForget: async () => {}, pendingForgetsOf: async () => [], allPendingForgets: async () => [], clearPendingForget: async () => {} },
    } as never);
    await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: '$i', state_key: BOT_USER, content: { membership: 'invite', is_direct: true } } as never);
    seen.length = 0;
    const reply: any = { text: 'Here it all is.', media: [], artifacts: [{ id: 'a1', version: 1, title: 'Page', kind: 'page', maker: 'Guide' }], justConnected: { name: 'Gmail' } };
    const file = { id: 'f1', name: 'song.mp3', mime: 'audio/mpeg', bytes: 1, load: async () => Buffer.from('x'), delivered: async () => {} };
    const first = await bridge.deliverHands(BOT, ALICE, ROOM, reply, 'hands:o1', [file]);
    const second = await bridge.deliverHands(BOT, ALICE, ROOM, reply, 'hands:o1', [file]);
    expect(first.ok && second.ok).toBe(true);
    expect(seen.length).toBe(new Set(seen).size);
});

it('"stop" typed in the first moment of work reaches it before the first words', async () => {
    const scripted = model();
    const o = Object.assign(orbit(), { startHandsJob: async () => ({ ok: true, jobId: 'job-00000001' }), computerJobAction: async () => ({ ok: true, epoch: 1 }), handsRunningJobs: async () => [], cancelHandsJob: async () => {}, handsEndingTold: async () => {} });
    const dm = await dmWith();
    const hands = new BrickHandsService({
        orbit: o as never,
        ai: { handsSees: async () => false, streamHandsCall: (_a: any, _u: any, s: any, t: any, tools: any, sig: any) => scripted.stream(s, t, tools, sig, 'test'), authorizeHandsCall: async () => ({ ok: true }), settleHandsCall: async () => {}, releaseHandsCall: async () => {}, recordHandsChat: async () => {}, recordHandsHealth: async () => {}, recordHandsReply: async () => {}, handsOn: async () => { await sleep(100); return true; }, handsAllowance: async () => null, handsExtras: async () => ({ tools: [], run: async () => 'done' }) } as never,
        people: dm.handsPeople(), surface: { deliver: async () => ({ ok: true, eventId: '$1' }), approve: async () => true } as never,
        run: 'r', firstWordsMs: 5000, timing: { watchMs: 1e6, beatMs: 1e6, restMs: 1e6, retryMs: 10 },
    });
    dm.hands = hands;
    // works without a word for three seconds
    scripted.script.push(() => ({ calls: [['run', { command: 'sleep 1' }]] }), () => ({ calls: [['run', { command: 'sleep 1' }]] }), () => ({ calls: [['run', { command: 'sleep 1' }]] }), () => ({ content: 'Done.' }));
    const a = dm.reply(BOT, person, 'delete the old folder', [], { roomId: ROOM });
    await sleep(20);
    const b = dm.reply(BOT, person, 'STOP not that one', [], { roomId: ROOM });
    await sleep(2300);
    const heard = JSON.stringify(scripted.seen).includes('STOP not that one');
    await Promise.allSettled([a, b]); await hands.stop();
    expect(heard).toBe(true);
}, 20000);

it('the reply limit holds for a new chat message once the work has come to rest', async () => {
    const scripted = model();
    const o = Object.assign(orbit(), { startHandsJob: async () => ({ ok: true, jobId: 'job-00000001' }), computerJobAction: async () => ({ ok: true, epoch: 1 }), handsRunningJobs: async () => [], cancelHandsJob: async () => {}, handsEndingTold: async () => {} });
    const dm = await dmWith();
    let limit: any = null;
    const hands = new BrickHandsService({
        orbit: o as never,
        ai: { handsSees: async () => false, streamHandsCall: (_a: any, _u: any, s: any, t: any, tools: any, sig: any) => scripted.stream(s, t, tools, sig, 'test'), authorizeHandsCall: async () => ({ ok: true }), settleHandsCall: async () => {}, releaseHandsCall: async () => {}, recordHandsChat: async () => {}, recordHandsHealth: async () => {}, recordHandsReply: async () => {}, handsOn: async () => true, handsAllowance: async () => limit, handsExtras: async () => ({ tools: [], run: async () => 'done' }) } as never,
        people: dm.handsPeople(), surface: { deliver: async () => ({ ok: true, eventId: '$1' }), approve: async () => true } as never,
        run: 'r', firstWordsMs: 5000, timing: { watchMs: 1e6, beatMs: 1e6, restMs: 1e6, retryMs: 10 },
    });
    scripted.script.push(() => ({ content: 'On it.', calls: [['run', { command: 'true' }]] }), () => ({ content: 'Done.' }));
    await hands.take(BOT, person, ROOM, 'build it', async () => []);
    for (let i = 0; i < 300 && hands.working(BOT, ROOM); i++) await sleep(10);
    limit = { replyLimit: {} };
    const answers = [];
    for (let i = 0; i < 3; i++) { answers.push(await hands.take(BOT, person, ROOM, `tell me a joke ${i}`, async () => [])); for (let k = 0; k < 300 && hands.working(BOT, ROOM); k++) await sleep(10); }
    await hands.stop();
    expect(answers.every((x: any) => 'replyLimit' in x)).toBe(true);
}, 20000);

it('a first answer stops waiting for its words once the next message has reached this server', async () => {
    const scripted = model();
    const o = Object.assign(orbit(), { startHandsJob: async () => ({ ok: true, jobId: 'job-00000001' }), computerJobAction: async () => ({ ok: true, epoch: 1 }), handsRunningJobs: async () => [], cancelHandsJob: async () => {}, handsEndingTold: async () => {} });
    const dm = await dmWith();
    const hands = new BrickHandsService({
        orbit: o as never,
        ai: { handsSees: async () => false, streamHandsCall: (_a: any, _u: any, s: any, t: any, tools: any, sig: any) => scripted.stream(s, t, tools, sig, 'test'), authorizeHandsCall: async () => ({ ok: true }), settleHandsCall: async () => {}, releaseHandsCall: async () => {}, recordHandsChat: async () => {}, recordHandsHealth: async () => {}, recordHandsReply: async () => {}, handsOn: async () => true, handsAllowance: async () => null, handsExtras: async () => ({ tools: [], run: async () => 'done' }) } as never,
        people: dm.handsPeople(), surface: { deliver: async () => ({ ok: true, eventId: '$1' }), approve: async () => true } as never,
        run: 'r', firstWordsMs: 30_000, timing: { watchMs: 1e6, beatMs: 1e6, restMs: 1e6, retryMs: 10 },
    });
    scripted.script.push(() => ({ calls: [['run', { command: 'sleep 2' }]] }), () => ({ content: 'Done.' }));
    // the event of the message being handled is the newest seen: it waits
    hands.hurry(BOT, ROOM, '$first');
    const began = Date.now();
    const first = hands.take(BOT, person, ROOM, 'build it', async () => [], { eventId: '$first' });
    await sleep(100);
    hands.hurry(BOT, ROOM, '$second');
    await first;
    expect(Date.now() - began).toBeLessThan(1500);
    await hands.stop();
}, 20000);

it('gives the files of one message a single limit, and says which did not get here in time', async () => {
    const dm = await dmWith();
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new Error('too slow')));
    vi.stubGlobal('fetch', async (_url: string, { signal }: { signal: AbortSignal }) => {
        signal.throwIfAborted();
        return new Response('x');
    });
    const missed: string[] = [];
    const files = await dm.handsFiles([{ url: 'https://files.test/a.mov', name: 'a.mov' }, { url: 'https://files.test/b.mov', name: 'b.mov' }], (line: string) => missed.push(line));
    spy.mockRestore();
    vi.unstubAllGlobals();
    expect(files).toEqual([]);
    expect(missed).toEqual([expect.stringContaining('"a.mov" did not reach your computer: it took too long'), expect.stringContaining('"b.mov"')]);
});

it('the work on the computer is told how much the owner picked for the Brick to say', async () => {
    const dm = await dmWith();
    const saved = { botId: BOT, name: 'Guide', aiProviderRef: 'p', behaviorConfig: { answerLength: 'short', answerTopics: [{ topic: 'music', length: 'full' }] } };
    dm.getBotConfig = async () => saved;
    const config = await dm.handsPeople().config(BOT);
    expect(config.instructions).toContain('HOW MUCH YOU SAY');
    expect(config.instructions).toContain('"music"');
    dm.getBotConfig = async () => ({ ...saved, behaviorConfig: {} });
    expect((await dm.handsPeople().config(BOT)).instructions).not.toContain('HOW MUCH YOU SAY');
});
