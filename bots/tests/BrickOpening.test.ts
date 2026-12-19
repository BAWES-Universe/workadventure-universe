import { describe, expect, it, vi } from 'vitest';
import { BRICK_HELLO, readOpening, saveOpening } from '../matrix/BrickOpening';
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
function setup() {
    const client = {
        getJoinedMembers: vi.fn().mockResolvedValue([bot, alice]),
        getRecentMessages: vi.fn().mockResolvedValue([]),
        sendMessage: vi.fn().mockResolvedValue('$open'),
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
    return { client, deps, open };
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
        await Promise.all([saveOpening(client, room, words, send), saveOpening(client, room, 'Later version', send)]);
        expect(send).toHaveBeenCalledTimes(2);
        expect([...events.values()]).toEqual([first.content]);
        expect(await saveOpening(client, { ...room, roomId: '!other:matrix.test' }, words, send)).toBe('saved');
        expect(events.size).toBe(2);
    });
    it('leaves an unreadable history alone and checks membership again after reading', async () => {
        const { client, open } = setup();
        client.getRecentMessages.mockRejectedValue(new Error('offline'));
        expect(await open()).toBe('wait');
        client.getRecentMessages.mockResolvedValue([]);
        const alone = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
        expect(await saveOpening(client, { ...room, alone }, words, client.sendMessage)).toBe('unavailable');
        expect(client.sendMessage).not.toHaveBeenCalled();
    });
    it('recalls only this Brick’s original message, never a forged marker, edit, carry or redaction', async () => {
        const { client } = setup();
        for (const row of [
            { ...first, sender: alice },
            { ...first, room_id: '!other' },
            { ...first, content: {} },
            { ...first, content: { ...first.content, 'm.relates_to': { rel_type: 'm.replace' } } },
            { ...first, content: { body: 'carried', msgtype: 'm.text' } },
        ]) {
            client.getRecentMessages.mockResolvedValue([row]);
            expect(await readOpening(client, room)).toBeUndefined();
        }
        client.getRecentMessages.mockResolvedValue([first]);
        expect(await readOpening(client, room)).toBe(words);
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
        const savedHello = vi.fn().mockResolvedValue(words);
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
    });
});
