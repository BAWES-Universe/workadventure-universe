import { describe, expect, it, vi } from 'vitest';
import { BRICK_HELLO, readOpening, saveOpening, withdrawOpening } from '../matrix/BrickOpening';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { ConversationMemory } from '../memory/ConversationMemory';
import { DmReplyService, STARTER_IDEAS } from '../server/DmReplyService';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

const bot = '@bot_berry:matrix.test',
    alice = '@alice:matrix.test',
    roomId = '!direct:matrix.test';
const room = { bot, roomId, alone: () => true };
const words = 'I can look through your recipes. Tap Start and I’ll begin.';
const first: MatrixEvent = {
    type: 'm.room.message',
    event_id: '$open',
    room_id: roomId,
    sender: bot,
    content: { msgtype: 'm.text', body: words, [BRICK_HELLO]: true },
};
const person = { name: 'Alice', uuid: 'one', matrixUserId: alice, isGuest: false };
const config = {
    botId: 'berry',
    enabled: true,
    name: 'Berry',
    brick: { ownerId: 'alice-id', ownerUuid: 'one', isDefault: false },
    aiProviderRef: 'test',
    roomUrl: '',
};
type Filter = { types?: string[]; senders?: string[]; not_senders?: string[] };
/** What a Matrix room event filter lets through, the way the homeserver applies it */
function through(events: MatrixEvent[], filter?: Filter): MatrixEvent[] {
    return events.filter(
        (event) =>
            (!filter?.types || filter.types.includes(event.type)) &&
            (!filter?.senders || filter.senders.includes(event.sender)) &&
            !filter?.not_senders?.includes(event.sender)
    );
}
function setup() {
    /** The room's history, oldest first: what `getOldestMessages` reads from */
    const history: MatrixEvent[] = [];
    const client = {
        getJoinedMembers: vi.fn().mockResolvedValue([bot, alice]),
        getRecentMessages: vi.fn().mockResolvedValue([]),
        getOldestMessages: vi.fn(async (_user: string, _room: string, limit: number, filter?: Filter) => through(history, filter).slice(0, limit)),
        sendMessage: vi.fn().mockResolvedValue('$open'),
        redactEvent: vi.fn().mockResolvedValue(undefined),
    };
    const reply = vi.fn();
    const deps = {
        reply,
        getBotConfig: vi.fn().mockResolvedValue(config),
        checkAccess: vi.fn().mockResolvedValue({ allowed: true, reason: null, user: person }),
        rooms: {
            getDmRoomBot: async () => 'berry',
            getDmRoomOf: async () => roomId,
            rememberDmRoom: vi.fn().mockResolvedValue(undefined),
            rememberDmRoomOf: vi.fn().mockResolvedValue(undefined),
        },
    };
    const bridge = new MatrixDmBridge(
        { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' },
        client as never,
        deps as never
    );
    const open = (id = roomId, owner = 'one') => bridge.saveBrickHello('berry', alice, id, words, owner);
    const carry = (carryId = 'guest-one') => bridge.carryGuestChat('berry', alice, carryId, [{ from: 'guest', text: 'Hello?', at: 1 }]);
    return { client, deps, open, carry, bridge, history };
}

describe('the first event in a Brick chat', () => {
    it('saves the approved words with no reply or model turn, and never backfills an existing conversation', async () => {
        const { client, deps, open } = setup();
        expect(await open()).toBe('saved');
        expect(client.sendMessage).toHaveBeenCalledWith(bot, roomId, first.content, expect.stringMatching(/^brick-hello:/));
        client.getRecentMessages.mockResolvedValue([first]);
        expect(await open()).toBe('existing');
        client.getRecentMessages.mockResolvedValue([{ ...first, sender: alice, content: { body: 'already started' } }]);
        expect(await open()).toBe('existing');
        expect(deps.reply).not.toHaveBeenCalled();
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
    });
    it('never opens the wrong chat, a shared room, a deleted Brick or a revoked DM', async () => {
        const { client, deps, open } = setup();
        expect(await open('!other:matrix.test')).toBe('unavailable');
        expect(await open(roomId, 'two')).toBe('unavailable');
        deps.getBotConfig.mockResolvedValueOnce({ ...config, brick: { ...config.brick, deleted: true } });
        expect(await open()).toBe('unavailable');
        deps.checkAccess.mockResolvedValueOnce({ allowed: false, user: null, reason: 'not_allowed' });
        expect(await open()).toBe('unavailable');
        client.getJoinedMembers.mockResolvedValue([bot, alice, '@other:matrix.test']);
        expect(await open()).not.toBe('saved');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('two servers opening together use the same transaction, even if the template changes', async () => {
        const events = new Map<string, unknown>();
        const send = vi.fn(async (content: unknown, txn: string) => {
            if (!events.has(txn)) events.set(txn, content);
            return '$open';
        });
        const client = { getRecentMessages: vi.fn().mockResolvedValue([]) };
        const withdraw = vi.fn();
        await Promise.all([saveOpening(client, room, words, send, withdraw), saveOpening(client, room, 'Later version', send, withdraw)]);
        expect(send).toHaveBeenCalledTimes(2);
        expect([...events.values()]).toEqual([first.content]);
        expect(await saveOpening(client, { ...room, roomId: '!other:matrix.test' }, words, send, withdraw)).toBe('saved');
        expect(events.size).toBe(2);
    });
    it('leaves an unreadable history alone and checks membership again after reading', async () => {
        const { client, open } = setup();
        client.getRecentMessages.mockRejectedValue(new Error('offline'));
        expect(await open()).toBe('wait');
        client.getRecentMessages.mockResolvedValue([]);
        const alone = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
        expect(await saveOpening(client, { ...room, alone }, words, client.sendMessage, vi.fn())).toBe('unavailable');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('recalls only this Brick’s original message, never a forged marker, edit, carry or redaction', async () => {
        const { client, history } = setup();
        for (const row of [
            { ...first, sender: alice },
            { ...first, room_id: '!other' },
            { ...first, content: {} },
            { ...first, content: { ...first.content, 'm.relates_to': { rel_type: 'm.replace' } } },
            { ...first, content: { body: 'carried', msgtype: 'm.text' } },
        ]) {
            history.splice(0, history.length, row);
            expect(await readOpening(client, room)).toEqual({ words: undefined });
        }
        history.splice(0, history.length, first);
        expect(await readOpening(client, room)).toEqual({ words });
    });
    it('tells a look that could not be made apart from a room with no greeting', async () => {
        const { client } = setup();
        client.getOldestMessages.mockRejectedValueOnce(new Error('offline'));
        expect(await readOpening(client, room)).toEqual({ failed: true });
        expect(await readOpening(client, room)).toEqual({ words: undefined });
    });
    it('takes back a greeting that landed after the person’s first message, and keeps one that came first', async () => {
        const { client, open } = setup();
        const theirs: MatrixEvent = { ...first, event_id: '$theirs', sender: alice, content: { msgtype: 'm.text', body: 'hi' } };
        // Checked empty, then the person's message reaches the room while the greeting is on its way
        client.getRecentMessages.mockResolvedValueOnce([]).mockResolvedValueOnce([theirs, first]);
        expect(await open()).toBe('existing');
        expect(client.redactEvent).toHaveBeenCalledTimes(1);
        expect(client.redactEvent).toHaveBeenCalledWith(bot, roomId, '$open', expect.stringMatching(/^brick-hello:[0-9a-f]+:late$/), expect.any(String));
        client.redactEvent.mockClear();
        client.getRecentMessages.mockResolvedValueOnce([]).mockResolvedValueOnce([first, theirs]);
        expect(await open()).toBe('saved');
        expect(client.redactEvent).not.toHaveBeenCalled();
    });
    it('asks again when a late greeting cannot be taken back', async () => {
        const { client, open } = setup();
        const theirs: MatrixEvent = { ...first, event_id: '$theirs', sender: alice, content: { msgtype: 'm.text', body: 'hi' } };
        client.getRecentMessages.mockResolvedValueOnce([]).mockResolvedValueOnce([theirs, first]);
        client.redactEvent.mockRejectedValue(new Error('429'));
        expect(await open()).toBe('wait');
    });
    it('takes a saved greeting back once the carried guest chat is in, and asks again when it cannot', async () => {
        const { client, carry, history } = setup();
        history.push(first);
        expect(await carry()).toBe('sent');
        expect(client.redactEvent).toHaveBeenCalledWith(bot, roomId, '$open', 'brick-hello-withdrawn:$open', expect.any(String));
        // The carried words are in before anything is taken back, so a failure never leaves the room with no opening
        expect(client.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(client.redactEvent.mock.invocationCallOrder[0]);
        client.sendMessage.mockClear();
        client.redactEvent.mockRejectedValue(new Error('429'));
        const txns: string[] = [];
        client.sendMessage.mockImplementation(async (...args: unknown[]) => {
            txns.push(String(args[3]));
            return '$carried';
        });
        expect(await carry('another')).toBe('wait');
        expect(await carry('another')).toBe('wait');
        // The same part goes under the same transaction id each time, so a retry sends nothing twice
        expect(new Set(txns).size).toBe(1);
    });
    it('does not carry a chat into a room someone joined while the lookups were out, and does not call that sent', async () => {
        const { client, bridge, carry } = setup();
        await carry('warm');
        client.sendMessage.mockClear();
        // A third person joins after the room was looked at and before the words are written (the write waits its turn)
        vi.spyOn(bridge as unknown as { profileWriting: (botId: string, send: () => Promise<unknown>) => Promise<unknown> }, 'profileWriting').mockImplementation(
            async (_botId, send) => {
                (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.get(roomId)?.add('@third:matrix.test');
                return send();
            }
        );
        expect(await carry('private')).toBe('wait');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('does not call a carried part sent when a purge or clearing stopped the write', async () => {
        const { client, bridge, carry } = setup();
        await carry('warm');
        client.sendMessage.mockClear();
        (bridge as unknown as { purgedBots: Set<string> }).purgedBots.add('berry');
        expect(await carry('during purge')).toBe('wait');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('changes nothing in a room someone else joined', async () => {
        const { client, history } = setup();
        const withdraw = vi.fn().mockResolvedValue(undefined);
        history.push(first);
        await withdrawOpening(client, { ...room, alone: () => false }, withdraw);
        expect(withdraw).not.toHaveBeenCalled();
    });
    it('only withdraws the Brick’s marked greeting, not its other messages', async () => {
        const { client, history } = setup();
        const withdraw = vi.fn().mockResolvedValue(undefined);
        history.push({ ...first, event_id: '$plain', content: { msgtype: 'm.text', body: 'x' } });
        await withdrawOpening(client, room, withdraw);
        expect(withdraw).not.toHaveBeenCalled();
    });
    it('finds the greeting however many messages of the Brick came after it', async () => {
        const { client, carry, history } = setup();
        history.push(first);
        for (let i = 0; i < 19; i++) history.push({ ...first, event_id: `$later${i}`, content: { msgtype: 'm.text', body: `later ${i}` } });
        expect(await carry()).toBe('sent');
        expect(client.redactEvent).toHaveBeenCalledWith(bot, roomId, '$open', 'brick-hello-withdrawn:$open', expect.any(String));
        // And from far further back than any window of the latest messages
        history.push(...Array.from({ length: 300 }, (_, i) => ({ ...first, event_id: `$more${i}`, content: { msgtype: 'm.text', body: `more ${i}` } })));
        client.redactEvent.mockClear();
        expect(await carry('another')).toBe('sent');
        expect(client.redactEvent).toHaveBeenCalledWith(bot, roomId, '$open', 'brick-hello-withdrawn:$open', expect.any(String));
    });
    it('keeps the greeting once the person has written in the room', async () => {
        const { client, carry, history } = setup();
        history.push(first, { ...first, event_id: '$theirs', sender: alice, content: { msgtype: 'm.text', body: 'hi' } });
        expect(await carry()).toBe('sent');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(client.redactEvent).not.toHaveBeenCalled();
    });
    it('finishes a carry clean-up in the room the part was written to, and never sends the part to another room', async () => {
        const { client, deps, carry, history, bridge } = setup();
        history.push(first);
        client.redactEvent.mockRejectedValueOnce(new Error('429'));
        expect(await carry()).toBe('wait');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        // The person opens another chat with the Brick before the device asks again
        const other = '!replacement:matrix.test';
        deps.rooms.getDmRoomOf = async () => other;
        (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.set(other, new Set([bot, alice]));
        expect(await carry()).toBe('sent');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(client.redactEvent).toHaveBeenLastCalledWith(bot, roomId, '$open', 'brick-hello-withdrawn:$open', expect.any(String));
        // Done: it is not remembered any more
        expect((bridge as unknown as { carriedIn: Map<string, string> }).carriedIn.size).toBe(0);
    });
    it('another server restores the original words before the person’s starter once, without generating an answer', async () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const memory = new ConversationMemory();
        const generateBotResponseStream = vi.fn();
        Object.assign(service, {
            queues: new Map(),
            waiting: new Map(),
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['berry']),
            botManager: { getBot: () => null },
            getBotConfig: async () => config,
            aiService: { generateBotResponseStream },
            conversationMemory: memory,
        });
        const savedHello = vi.fn().mockResolvedValue({ words });
        const starter = () => service.reply('berry', person, 'Show me ideas', [], { roomId, starter: STARTER_IDEAS, savedHello });
        const firstTurn = await starter();
        firstTurn?.keep?.('$reply');
        await starter();
        expect(savedHello).toHaveBeenCalledTimes(1);
        expect(generateBotResponseStream).not.toHaveBeenCalled();
        const record = memory.getMemory('berry', service.playerIdFor(alice));
        expect(record?.conversationHistory.slice(0, 2).map((m) => [m.sender, m.message])).toEqual([
            ['bot', words],
            ['person', 'Show me ideas'],
        ]);
        expect(record?.relationship.totalMessages).toBe(2);
        // The first conversation is counted once, with its first meeting, even though a restored line raises "last met"
        expect(record?.relationship.totalConversations).toBe(1);
        expect(record?.relationship.importantEvents.filter((event) => event.event === 'first_meeting')).toHaveLength(1);
    });
    it('keeps looking for a greeting whose look-up failed, and puts it before the person’s first words, without a second copy', async () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const memory = new ConversationMemory();
        Object.assign(service, {
            queues: new Map(),
            waiting: new Map(),
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['berry']),
            botManager: { getBot: () => null },
            getBotConfig: async () => config,
            aiService: { generateBotResponseStream: vi.fn() },
            conversationMemory: memory,
        });
        const savedHello = vi.fn().mockResolvedValueOnce({ failed: true }).mockResolvedValue({ words });
        const starter = (text: string) => service.reply('berry', person, text, [], { roomId, starter: STARTER_IDEAS, savedHello });
        (await starter('Show me ideas'))?.keep?.('$reply');
        const record = () => memory.getMemory('berry', service.playerIdFor(alice));
        expect(record()?.conversationHistory.map((m) => m.sender)).toEqual(['person', 'bot']);
        expect(record()?.relationship.totalConversations).toBe(1);
        expect(memory.helloOwed('berry', service.playerIdFor(alice))).toBe(true);
        (await starter('Show me ideas again'))?.keep?.('$reply2');
        expect(record()?.conversationHistory.slice(0, 3).map((m) => [m.sender, m.message])).toEqual([
            ['bot', words],
            ['person', 'Show me ideas'],
            ['bot', expect.any(String)],
        ]);
        expect(record()?.conversationHistory.filter((m) => m.message === words)).toHaveLength(1);
        expect(record()?.relationship.totalConversations).toBe(1);
        expect(memory.helloOwed('berry', service.playerIdFor(alice))).toBe(false);
        await starter('And one more');
        expect(savedHello).toHaveBeenCalledTimes(2);
    });
    it('does not owe a greeting when the look-up answered that there is none', async () => {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        const memory = new ConversationMemory();
        Object.assign(service, {
            queues: new Map(),
            waiting: new Map(),
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['berry']),
            botManager: { getBot: () => null },
            getBotConfig: async () => config,
            aiService: { generateBotResponseStream: vi.fn() },
            conversationMemory: memory,
        });
        const savedHello = vi.fn().mockResolvedValue({ words: undefined });
        (await service.reply('berry', person, 'Show me ideas', [], { roomId, starter: STARTER_IDEAS, savedHello }))?.keep?.('$r');
        await service.reply('berry', person, 'Again', [], { roomId, starter: STARTER_IDEAS, savedHello });
        expect(savedHello).toHaveBeenCalledTimes(1);
        expect(memory.helloOwed('berry', service.playerIdFor(alice))).toBe(false);
    });
});
