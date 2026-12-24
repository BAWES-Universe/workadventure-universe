import { describe, expect, it, vi } from 'vitest';
import { BRICK_HELLO, readOpening, saveOpening, withdrawOpening } from '../matrix/BrickOpening';
import { MemoryCarryStore } from '../matrix/CarryRecords';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { ConversationMemory, joinOpenings } from '../memory/ConversationMemory';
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
            // The shared store every bot server uses for where a carried part went
            claimCarry: vi.fn(async (key: string, room: string) => {
                if (!kept.has(key)) kept.set(key, { roomId: room, written: false });
                return kept.get(key)!.roomId;
            }),
            markCarried: vi.fn(async (key: string) => void (kept.get(key)!.written = true)),
            getCarriedIn: vi.fn(async (key: string) => (kept.has(key) ? { ...kept.get(key)! } : null)),
        },
    };
    const kept = new Map<string, { roomId: string; written: boolean }>();
    const serverConfig = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' };
    const bridge = new MatrixDmBridge(serverConfig, client as never, deps as never);
    /** Another bot server (or this one after a restart): nothing in its memory, the same shared store */
    const anotherServer = () => new MatrixDmBridge(serverConfig, client as never, deps as never);
    const open = (id = roomId, owner = 'one') => bridge.saveBrickHello('berry', alice, id, words, owner);
    const carry = (carryId = 'guest-one') => bridge.carryGuestChat('berry', alice, carryId, [{ from: 'guest', text: 'Hello?', at: 1 }]);
    return { client, deps, open, carry, bridge, history, kept, anotherServer };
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
        const client = { getRecentMessages: vi.fn().mockResolvedValue([]), getOldestMessages: vi.fn().mockResolvedValue([]) };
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
        // Done, and still remembered: nothing later can take the part anywhere else
        expect([...(bridge as unknown as { carriedIn: Map<string, unknown> }).carriedIn.values()]).toEqual([{ roomId, written: true }]);
    });
    it('another bot server, or this one after a restart, finishes in the room the part went to and writes nothing to a replacement chat', async () => {
        const { client, deps, carry, history, kept, anotherServer } = setup();
        history.push(first);
        client.redactEvent.mockRejectedValueOnce(new Error('429'));
        expect(await carry()).toBe('wait');
        expect([...kept.values()]).toEqual([{ roomId, written: true }]);
        client.sendMessage.mockClear();
        const other = '!replacement:matrix.test';
        deps.rooms.getDmRoomOf = async () => other;
        const restarted = anotherServer();
        (restarted as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.set(other, new Set([bot, alice]));
        expect(await restarted.carryGuestChat('berry', alice, 'guest-one', [{ from: 'guest', text: 'Hello?', at: 1 }])).toBe('sent');
        expect(client.sendMessage).not.toHaveBeenCalled();
        expect(client.redactEvent).toHaveBeenLastCalledWith(bot, roomId, '$open', 'brick-hello-withdrawn:$open', expect.any(String));
        expect([...kept.values()]).toEqual([{ roomId, written: true }]);
    });
    it('a part that may not have gone yet is written again to the room it was going to, never to a replacement chat', async () => {
        const { client, deps, carry, kept, anotherServer } = setup();
        // The first server wrote the room down, then was gone before the part was confirmed
        client.sendMessage.mockRejectedValueOnce(new Error('connection lost'));
        await carry().catch(() => undefined);
        expect([...kept.values()]).toEqual([{ roomId, written: false }]);
        client.sendMessage.mockClear();
        const other = '!replacement:matrix.test';
        deps.rooms.getDmRoomOf = async () => other;
        const restarted = anotherServer();
        (restarted as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.set(other, new Set([bot, alice]));
        expect(await restarted.carryGuestChat('berry', alice, 'guest-one', [{ from: 'guest', text: 'Hello?', at: 1 }])).toBe('sent');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(client.sendMessage.mock.calls[0][1]).toBe(roomId);
    });
    it('says a part is written only once the homeserver has it, on this server and on another', async () => {
        const { client, bridge, carry, anotherServer } = setup();
        client.sendMessage.mockRejectedValueOnce(new Error('no answer'));
        await expect(carry()).rejects.toThrow('no answer');
        expect(await bridge.isCarried('berry', alice, 'guest-one')).toBe(false);
        expect(await carry()).toBe('sent');
        expect(await bridge.isCarried('berry', alice, 'guest-one')).toBe(true);
        expect(await anotherServer().isCarried('berry', alice, 'guest-one')).toBe(true);
        expect(await bridge.isCarried('berry', alice, 'guest-one', { from: 0, to: 1, last: true })).toBe(false);
    });
    it('a part accepted in a chat that is closed now is done, and is not moved to another chat', async () => {
        const { client, carry, history, kept, bridge, anotherServer } = setup();
        history.push(first);
        client.redactEvent.mockRejectedValueOnce(new Error('429'));
        expect(await carry()).toBe('wait');
        client.sendMessage.mockClear();
        client.getJoinedMembers.mockResolvedValue([bot]);
        void bridge;
        expect(await anotherServer().carryGuestChat('berry', alice, 'guest-one', [{ from: 'guest', text: 'Hello?', at: 1 }])).toBe('sent');
        expect(client.sendMessage).not.toHaveBeenCalled();
        expect([...kept.values()]).toEqual([{ roomId, written: true }]);
    });
    it('waits when the shared store cannot say where a part went, and never writes it blind', async () => {
        const { client, deps, carry } = setup();
        deps.rooms.getCarriedIn.mockRejectedValueOnce(new Error('store down'));
        expect(await carry()).toBe('wait');
        expect(client.sendMessage).not.toHaveBeenCalled();
        deps.rooms.claimCarry.mockRejectedValueOnce(new Error('store down'));
        expect(await carry('other')).toBe('wait');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('keeps the greeting when the person’s message reaches the room while the greeting is being looked up', async () => {
        const { client, history } = setup();
        history.push(first);
        const withdraw = vi.fn().mockResolvedValue(undefined);
        const real = client.getOldestMessages.getMockImplementation()!;
        // The person's words arrive just as the look for the greeting answers
        client.getOldestMessages.mockImplementationOnce(async (...args: Parameters<typeof real>) => {
            const found = await real(...args);
            history.push({ ...first, event_id: '$theirs', sender: alice, content: { msgtype: 'm.text', body: 'hi' } });
            return found;
        });
        await withdrawOpening(client, room, withdraw);
        expect(withdraw).not.toHaveBeenCalled();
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
        expect(memory.helloOwedIn('berry', service.playerIdFor(alice), roomId)).toBe(true);
        (await starter('Show me ideas again'))?.keep?.('$reply2');
        expect(record()?.conversationHistory.slice(0, 3).map((m) => [m.sender, m.message])).toEqual([
            ['bot', words],
            ['person', 'Show me ideas'],
            ['bot', expect.any(String)],
        ]);
        expect(record()?.conversationHistory.filter((m) => m.message === words)).toHaveLength(1);
        expect(record()?.relationship.totalConversations).toBe(1);
        expect(memory.helloOwedIn('berry', service.playerIdFor(alice), roomId)).toBe(false);
        expect(memory.openingSettled('berry', service.playerIdFor(alice), roomId)).toBe(true);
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
        expect(memory.openingSettled('berry', service.playerIdFor(alice), roomId)).toBe(true);
    });
    it('a replacement chat has a greeting of its own: its look neither settles the closed chat’s nor is skipped because of its talk', async () => {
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
        const other = '!replacement:matrix.test';
        const old = vi.fn().mockResolvedValueOnce({ failed: true }).mockResolvedValue({ words });
        const replacement = vi.fn().mockResolvedValue({ words: 'A fresh start in the new chat.' });
        const id = service.playerIdFor(alice);
        // The first chat: its look fails, so it is still owed when the person closes it
        (await service.reply('berry', person, 'Show me ideas', [], { roomId, starter: STARTER_IDEAS, savedHello: old }))?.keep?.('$r1');
        expect(memory.helloOwedIn('berry', id, roomId)).toBe(true);
        // The new chat, with the old one's talk in memory: its own greeting is looked up and goes in after that talk, before the person's words
        (await service.reply('berry', person, 'Back again', [], { roomId: other, starter: STARTER_IDEAS, savedHello: replacement }))?.keep?.('$r2');
        expect(replacement).toHaveBeenCalledTimes(1);
        const lines = memory.getMemory('berry', id)?.conversationHistory.map((m) => m.message) ?? [];
        expect(lines.indexOf('A fresh start in the new chat.')).toBeGreaterThan(lines.indexOf('Show me ideas'));
        expect(lines.indexOf('A fresh start in the new chat.')).toBeLessThan(lines.indexOf('Back again'));
        // The closed chat's debt is neither paid by that nor cleared by it, and the new chat is settled
        expect(memory.helloOwedIn('berry', id, roomId)).toBe(true);
        expect(memory.openingSettled('berry', id, roomId)).toBe(false);
        expect(memory.openingSettled('berry', id, other)).toBe(true);
        await service.reply('berry', person, 'More', [], { roomId: other, starter: STARTER_IDEAS, savedHello: replacement });
        expect(replacement).toHaveBeenCalledTimes(1);
    });

    const theirs: MatrixEvent = { ...first, event_id: '$theirs', sender: alice, content: { msgtype: 'm.text', body: 'hi' } };
    const replacement = '!replacement:matrix.test';
    const lines = [{ from: 'guest' as const, text: 'Hello?', at: 1 }];
    function openReplacement(bridge: MatrixDmBridge, deps: ReturnType<typeof setup>['deps']) {
        deps.rooms.getDmRoomOf = async () => replacement;
        (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.set(replacement, new Set([bot, alice]));
    }

    it('a part the homeserver took stays bound to its chat when the record could not be updated and the chat is then not theirs', async () => {
        const { client, deps, carry, anotherServer } = setup();
        deps.rooms.markCarried.mockRejectedValueOnce(new Error('store down'));
        expect(await carry()).toBe('wait');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        client.getJoinedMembers.mockResolvedValue([bot]);
        const restarted = anotherServer();
        openReplacement(restarted, deps);
        client.getJoinedMembers.mockImplementation(async (_user: string, room: string) => (room === replacement ? [bot, alice] : [bot]));
        expect(await restarted.carryGuestChat('berry', alice, 'guest-one', lines)).toBe('wait');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
    });
    it('a part finished by one server stays bound, so a later ask on another never writes it to a replacement chat', async () => {
        const { client, deps, carry, anotherServer } = setup();
        expect(await carry()).toBe('sent');
        const other = anotherServer();
        openReplacement(other, deps);
        expect(await other.carryGuestChat('berry', alice, 'guest-one', lines)).toBe('sent');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
    });
    it('two servers that found different chats for the same part at once write it to one chat only', async () => {
        const { client, deps, anotherServer } = setup();
        const one = anotherServer();
        const two = anotherServer();
        let looked = 0;
        deps.rooms.getDmRoomOf = async () => (looked++ % 2 === 0 ? roomId : replacement);
        await Promise.all([one.carryGuestChat('berry', alice, 'guest-one', lines), two.carryGuestChat('berry', alice, 'guest-one', lines)]);
        expect(new Set(client.sendMessage.mock.calls.map((call) => call[1])).size).toBe(1);
    });
    it('never takes a greeting something was said before, and takes it back', async () => {
        const { client, history } = setup();
        history.push(theirs, first);
        const withdraw = vi.fn().mockResolvedValue(undefined);
        expect(await readOpening(client, room, withdraw)).toEqual({ words: undefined });
        expect(withdraw).toHaveBeenCalledWith('$open', 'brick-hello-late:$open');
        // A take-back that fails is asked again, not counted as answered
        withdraw.mockRejectedValueOnce(new Error('429'));
        expect(await readOpening(client, room, withdraw)).toEqual({ failed: true });
    });
    it('a late greeting whose take-back or look failed is taken back by the next open', async () => {
        const { client, open, history } = setup();
        client.getRecentMessages.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
        // The look after the write could not be made: not "saved"
        expect(await open()).toBe('wait');
        history.push(theirs, first);
        client.getRecentMessages.mockResolvedValue([first]);
        expect(await open()).toBe('existing');
        expect(client.redactEvent).toHaveBeenCalledWith(bot, roomId, '$open', 'brick-hello-late:$open', expect.any(String));
    });
    it('takes a greeting back for a carried chat only when Orbit handed that chat to this person', async () => {
        const { client, bridge, history } = setup();
        history.push(first);
        const handed = vi.fn().mockResolvedValue(false);
        expect(await bridge.carryGuestChat('berry', alice, 'guest-one', lines, null, handed)).toBe('sent');
        expect(handed).toHaveBeenCalledTimes(1);
        expect(client.redactEvent).not.toHaveBeenCalled();
        handed.mockRejectedValueOnce(new Error('Orbit down'));
        expect(await bridge.carryGuestChat('berry', alice, 'guest-two', lines, null, handed)).toBe('wait');
        handed.mockResolvedValue(true);
        expect(await bridge.carryGuestChat('berry', alice, 'guest-two', lines, null, handed)).toBe('sent');
        expect(client.redactEvent).toHaveBeenCalledTimes(1);
    });
    it('does not hold a carried part back for ever over a history too long to read to its beginning', async () => {
        const { client, carry } = setup();
        const long = Object.assign(new Error('not read to its beginning'), { name: 'HistoryTooLong' });
        client.getOldestMessages.mockRejectedValue(long);
        expect(await carry()).toBe('sent');
        expect(client.redactEvent).not.toHaveBeenCalled();
        // The reply's few pages running out is not "no greeting": it is read on at the next turn
        expect(await readOpening(client, room)).toEqual({ failed: true });
    });
    it('keeps the same rooms past the cap whichever copy of the memory comes first', () => {
        const rooms = (from: number, to: number) =>
            Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [`!${from + i}`, { after: from + i }]));
        const one = joinOpenings(rooms(1, 8), rooms(2, 9));
        const other = joinOpenings(rooms(2, 9), rooms(1, 8));
        expect(Object.keys(one!)).toEqual(Object.keys(rooms(2, 9)));
        expect(other).toEqual(one);
        // The earliest place and "settled" still win for a room both copies know
        expect(joinOpenings({ '!a': { after: 5, done: true } }, { '!a': { after: 3 } })).toEqual({ '!a': { after: 3, done: true } });
    });

    function replyService(memory: ConversationMemory) {
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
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
        return service;
    }

    it('counts the first conversation when the chat has no greeting and the person has no memory yet', async () => {
        const memory = new ConversationMemory();
        const service = replyService(memory);
        const savedHello = vi.fn().mockResolvedValue({ words: undefined });
        (await service.reply('berry', person, 'Show me ideas', [], { roomId, starter: STARTER_IDEAS, savedHello }))?.keep?.('$r');
        const record = memory.getMemory('berry', service.playerIdFor(alice));
        expect(record?.relationship.totalConversations).toBe(1);
        expect(record?.relationship.importantEvents.filter((event) => event.event === 'first_meeting')).toHaveLength(1);
    });
    it.each([
        ['room to spare', 50],
        ['a full history', 4],
    ])('puts a replacement chat’s greeting between the old chat’s talk and its own, with %s', async (_name, limit) => {
        vi.useFakeTimers();
        try {
            const memory = new ConversationMemory();
            vi.spyOn(memory as unknown as { historyLimit: () => number }, 'historyLimit').mockReturnValue(limit);
            const service = replyService(memory);
            const say = async (text: string, room: string, savedHello: () => Promise<{ words: string | undefined } | { failed: true }>) => {
                vi.advanceTimersByTime(1000);
                (await service.reply('berry', person, text, [], { roomId: room, starter: STARTER_IDEAS, savedHello }))?.keep?.('$r');
            };
            await say('old talk', roomId, async () => ({ words: undefined }));
            await say('old talk again', roomId, async () => ({ words: undefined }));
            // The new chat's first look fails; it succeeds only on its second turn
            await say('new chat', replacement, async () => ({ failed: true }));
            const hello = 'A fresh start in the new chat.';
            await say('still here', replacement, async () => ({ words: hello }));
            const kept = memory.getMemory('berry', service.playerIdFor(alice))!.conversationHistory;
            const said = kept.map((line) => line.message);
            const at = said.indexOf(hello);
            // With a full history of four lines only the newest stay: the greeting is older than all of them by then
            if (limit === 4) expect(at).toBe(-1);
            else {
                expect(at).toBeGreaterThan(said.indexOf('old talk again'));
                expect(at).toBeLessThan(said.indexOf('new chat'));
            }
            expect(memory.openingSettled('berry', service.playerIdFor(alice), replacement)).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
    it('puts an owed greeting into a full history whose older lines are from before its chat', () => {
        const memory = new ConversationMemory();
        vi.spyOn(memory as unknown as { historyLimit: () => number }, 'historyLimit').mockReturnValue(3);
        vi.useFakeTimers();
        try {
            for (const text of ['old one', 'old two']) {
                vi.advanceTimersByTime(1000);
                memory.addMessage('berry', -1, text, 'person', 'matrix-dm');
            }
            memory.setOpening('berry', -1, replacement, 'owed');
            vi.advanceTimersByTime(1000);
            memory.addMessage('berry', -1, 'new one', 'person', 'matrix-dm');
            memory.restoreOpening('berry', -1, words, 'matrix-dm', memory.openingAfter('berry', -1, replacement), replacement);
            expect(memory.getMemory('berry', -1)?.conversationHistory.map((line) => line.message)).toEqual(['old two', words, 'new one']);
        } finally {
            vi.useRealTimers();
        }
    });

    /** The shared store with its real rules, and a person who has left the first chat and opened another */
    function sharedCarries(deps: ReturnType<typeof setup>['deps']) {
        const store = new MemoryCarryStore();
        Object.assign(deps.rooms, {
            claimCarry: (key: string, room: string) => store.claimCarry(key, room),
            releaseCarry: (key: string) => store.releaseCarry(key),
            markCarried: (key: string) => store.markCarried(key),
            getCarriedIn: (key: string) => store.getCarriedIn(key),
            staleCarry: (key: string, olderThanMs: number) => store.staleCarry(key, olderThanMs),
            expireCarry: (key: string, claimedAt: number) => store.expireCarry(key, claimedAt),
        });
    }
    function leaveForReplacement(client: ReturnType<typeof setup>['client'], deps: ReturnType<typeof setup>['deps']) {
        client.getJoinedMembers.mockImplementation(async (_user: string, room: string) => (room === replacement ? [bot, alice] : [bot]));
        deps.rooms.getDmRoomOf = async () => replacement;
    }
    const answer = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

    it.each([403, 429])('a part Matrix refused (%i) is not held to that chat: it goes to the chat the person opens next', async (status) => {
        const { client, deps, carry, anotherServer } = setup();
        sharedCarries(deps);
        client.sendMessage.mockRejectedValueOnce(answer(status));
        await expect(carry()).rejects.toThrow(String(status));
        leaveForReplacement(client, deps);
        expect(await anotherServer().carryGuestChat('berry', alice, 'guest-one', lines)).toBe('sent');
        expect(client.sendMessage.mock.calls.map((call) => call[1])).toEqual([roomId, replacement]);
    });
    it('a send that got no answer holds the part to its chat, whatever a later try is told', async () => {
        const { client, deps, carry, anotherServer } = setup();
        sharedCarries(deps);
        client.sendMessage.mockRejectedValueOnce(new Error('connection lost')).mockRejectedValueOnce(answer(403));
        await expect(carry()).rejects.toThrow('connection lost');
        await expect(carry()).rejects.toThrow('403');
        leaveForReplacement(client, deps);
        expect(await anotherServer().carryGuestChat('berry', alice, 'guest-one', lines)).toBe('wait');
        expect(client.sendMessage).toHaveBeenCalledTimes(2);
    });
    /** A server claims the part for the first chat and stops: its request never answers. Then the person replaces that chat. */
    async function stopAfterClaim() {
        const made = setup();
        sharedCarries(made.deps);
        made.client.sendMessage.mockImplementationOnce(() => new Promise<string>(() => undefined));
        void made.carry();
        await vi.waitFor(() => expect(made.client.sendMessage).toHaveBeenCalledTimes(1));
        leaveForReplacement(made.client, made.deps);
        const retry = () => made.anotherServer().carryGuestChat('berry', alice, 'guest-one', lines);
        return { ...made, retry };
    }
    const later = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);

    it('a claim left by a server that stopped before sending expires, and the part goes once to the new chat', async () => {
        const { client, retry } = await stopAfterClaim();
        expect(await retry()).toBe('wait');
        const clock = later();
        try {
            expect(await retry()).toBe('sent');
            expect(await retry()).toBe('sent');
        } finally {
            clock.mockRestore();
        }
        expect(client.sendMessage.mock.calls.map((call) => call[1])).toEqual([roomId, replacement]);
        // The same transaction id as the try that stopped
        expect(client.sendMessage.mock.calls[1][3]).toBe(client.sendMessage.mock.calls[0][3]);
    });
    it.each([
        ['the part itself', { msgtype: 'm.text', body: 'You: Hello?', 'universe.guest_chat': lines }],
        ['a message whose words were removed', {}],
        ['nothing that can be read', undefined],
    ])('an old claim still holds the part when its chat shows %s', async (_name, content) => {
        const { client, history, retry } = await stopAfterClaim();
        if (content) history.push({ ...first, event_id: '$there', content });
        else client.getOldestMessages.mockRejectedValue(new Error('offline'));
        const clock = later();
        try {
            expect(await retry()).toBe('wait');
        } finally {
            clock.mockRestore();
        }
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
    });
    it('a part already written is done once the Brick is no longer in that room, and waits while that cannot be told', async () => {
        const { client, carry, history, anotherServer } = setup();
        const joinedRooms = vi.fn().mockResolvedValue([roomId]);
        Object.assign(client, { getJoinedRooms: joinedRooms });
        history.push(first);
        client.redactEvent.mockRejectedValueOnce(new Error('429'));
        expect(await carry()).toBe('wait');
        client.getJoinedMembers.mockRejectedValue(answer(403));
        const ask = () => anotherServer().carryGuestChat('berry', alice, 'guest-one', lines);
        // The room's members could not be read, but the Brick is still in it: asked again
        expect(await ask()).toBe('wait');
        joinedRooms.mockResolvedValue([]);
        expect(await ask()).toBe('sent');
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
    });
    it('remembers a chat’s greeting once, even when the note that it was settled is lost', () => {
        const memory = new ConversationMemory();
        const restore = (room: string) => memory.restoreOpening('berry', -1, words, 'matrix-dm', memory.openingAfter('berry', -1, room), room);
        restore(roomId);
        memory.addMessage('berry', -1, 'q', 'person', 'matrix-dm');
        restore(roomId);
        expect(memory.getMemory('berry', -1)?.conversationHistory.map((line) => line.message)).toEqual([words, 'q']);
    });
    it('never makes a reply wait long for the read-back, and reads only a few pages for it', async () => {
        vi.useFakeTimers();
        try {
            const client = { getOldestMessages: vi.fn(() => new Promise<MatrixEvent[]>(() => undefined)) };
            const read = readOpening(client, room);
            await vi.advanceTimersByTimeAsync(2000);
            expect(await read).toEqual({ failed: true });
            expect(client.getOldestMessages).toHaveBeenCalledWith(bot, roomId, 8, expect.anything(), 3, expect.anything());
        } finally {
            vi.useRealTimers();
        }
    });
    it('takes no late greeting back while the Brick’s chat is being cleared, and looks again later', async () => {
        const { client, deps, bridge, history } = setup();
        history.push(theirs, first);
        const clearing = (bridge as unknown as { clearingRooms: Map<string, number> }).clearingRooms;
        let read: unknown;
        deps.reply.mockImplementation(async (...args: unknown[]) => {
            clearing.set('berry', 1);
            read = await (args[4] as { savedHello: () => Promise<unknown> }).savedHello();
            return null;
        });
        await bridge.onEvent({ type: 'm.room.message', event_id: '$q', room_id: roomId, sender: alice, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: 'q' } });
        await vi.waitFor(() => expect(read).toEqual({ failed: true }));
        expect(client.redactEvent).not.toHaveBeenCalled();
    });
});
