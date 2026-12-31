import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queueSheetPart, takeSheetParts, waitingSheetParts, type SheetMedia } from '../ai/SpreadsheetTools';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';
import { FileParser } from '../services/FileParser';
import { ourFetch } from '../services/OurAddresses';

/**
 * The last step of a spreadsheet copy in a direct message (#2200): each file is asked about again at the moment it goes into the
 * chat, one made for the person goes only while the chat is theirs alone, and it counts as sent only once it went.
 */

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const ROOM = '!dm:matrix.test';

function setUp() {
    const client = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Guide'),
        joinRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async (..._args: any[]) => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
        getRecentMessages: vi.fn(async () => []),
        getMessagesPage: vi.fn(async () => ({ events: [], end: undefined })),
        uploadMedia: vi.fn(async () => 'mxc://matrix.test/abc'),
    };
    const rooms = new Map<string, string>();
    const deps = {
        getBotConfig: vi.fn(async () => ({ botId: BOT, name: 'Guide', enabled: true, aiProviderRef: 'p' })),
        checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(async (): Promise<any> => ({ text: 'Here you go.', media: [] })),
        restingLine: vi.fn(async () => 'Later.'),
        rooms: {
            rememberDmRoom: vi.fn(async (room: string, bot: string) => void rooms.set(room, bot)),
            getDmRoomBot: vi.fn(async (room: string) => rooms.get(room) ?? null),
            forgetDmRoom: vi.fn(async () => undefined),
            rememberPendingForget: vi.fn(async () => undefined),
            pendingForgetsOf: vi.fn(async () => []),
            allPendingForgets: vi.fn(async () => []),
            clearPendingForget: vi.fn(async () => undefined),
        },
    };
    const bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'a', hsToken: 'h' }, client as never, deps as never);
    return { client, deps, bridge };
}

const invite: MatrixEvent = { type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: '$i', state_key: BOT_USER, content: { membership: 'invite', is_direct: true } };
const say = (body: string): MatrixEvent => ({ type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$m${Math.random()}`, content: { msgtype: 'm.text', body } });

function part(name: string, allowed: () => Promise<boolean>, forOne = true): SheetMedia {
    const url = `https://files.example.test/${name}`;
    return { url, originalUrl: url, mediaType: 'file', mimeType: 'text/plain', caption: name, name, createdAt: 0, retryCount: 0, sheetPart: { forOne, stillAllowed: vi.fn(allowed), sent: vi.fn() } };
}

const filesSent = (client: ReturnType<typeof setUp>['client']) => client.sendMessage.mock.calls.map((call) => call[2]).filter((content: any) => content.msgtype === 'm.file').map((content: any) => content.body);

beforeEach(() => {
    vi.spyOn(FileParser, 'validateUrl').mockResolvedValue(undefined);
    vi.spyOn(ourFetch, 'read').mockResolvedValue({ data: Buffer.from('rows'), contentType: 'text/plain' });
});
afterEach(() => vi.restoreAllMocks());

describe('a spreadsheet file going out in a direct message', () => {
    it('goes when the person may still use the source, and is then counted as sent', async () => {
        const { client, deps, bridge } = setUp();
        const file = part('a.xlsx', async () => true);
        await bridge.onEvent(invite);
        deps.reply.mockResolvedValueOnce({ text: 'Here you go.', media: [file] });
        await bridge.onEvent(say('split it'));
        expect(filesSent(client)).toEqual(['a.xlsx']);
        expect(file.sheetPart.sent).toHaveBeenCalledTimes(1);
    });

    it('does not go once the answer is no, and is not counted; the others still do', async () => {
        const { client, deps, bridge } = setUp();
        const gone = part('gone.xlsx', async () => false);
        const fine = part('fine.xlsx', async () => true);
        await bridge.onEvent(invite);
        deps.reply.mockResolvedValueOnce({ text: 'Here you go.', media: [gone, fine] });
        await bridge.onEvent(say('split it'));
        expect(filesSent(client)).toEqual(['fine.xlsx']);
        expect(gone.sheetPart.sent).not.toHaveBeenCalled();
        // The words went before the files: the one that did not go is said too, with no button (they may no longer use what it was made from)
        const notices = client.sendMessage.mock.calls.filter((call) => call[2]?.msgtype === 'm.notice');
        expect(notices).toHaveLength(1);
        expect(notices[0][2].body).toBe('“gone.xlsx” didn’t arrive.');
        expect(notices[0][2]['universe.files_missing']).toMatchObject({ again: false });
        expect(client.sendText).not.toHaveBeenCalledWith(BOT_USER, ROOM, expect.stringContaining('send the rest'));
    });

    it('is not counted when the chat server would not take it', async () => {
        const { client, deps, bridge } = setUp();
        client.sendMessage.mockImplementation(async (..._args: any[]) => {
            if (_args[2].msgtype === 'm.file') throw new Error('down');
            return '$evt';
        });
        const file = part('a.xlsx', async () => true);
        await bridge.onEvent(invite);
        deps.reply.mockResolvedValueOnce({ text: 'Here you go.', media: [file] });
        await bridge.onEvent(say('split it'));
        expect(file.sheetPart.sent).not.toHaveBeenCalled();
    });

    it('rechecks the source before a second attempt without calling an unconfirmed spreadsheet missing', async () => {
        const { client, deps, bridge } = setUp();
        client.sendMessage.mockImplementation(async (...args: unknown[]) => {
            if ((args[2] as { msgtype: string }).msgtype === 'm.file') throw new Error('no response');
            return '$evt';
        });
        const allowed = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValue(false);
        const file = part('copy.xlsx', allowed);
        await bridge.onEvent(invite);
        deps.reply.mockResolvedValueOnce({ text: 'Here you go.', media: [file] });
        await bridge.onEvent(say('copy it'));
        expect(allowed).toHaveBeenCalledTimes(2);
        expect(filesSent(client)).toHaveLength(1);
        expect(file.sheetPart.sent).not.toHaveBeenCalled();
        const notices = client.sendMessage.mock.calls.filter((call) => call[2]?.msgtype === 'm.notice');
        expect(notices).toHaveLength(1);
        expect(notices[0][2].body).toBe('Couldn’t confirm that “copy.xlsx” arrived.');
    });

    it('made for one person, does not go after someone else has come into the chat', async () => {
        const { client, deps, bridge } = setUp();
        const file = part('mine.xlsx', async () => true);
        await bridge.onEvent(invite);
        deps.reply.mockImplementationOnce(async () => {
            await bridge.onEvent({ type: 'm.room.member', room_id: ROOM, sender: '@bob:matrix.test', event_id: '$j', state_key: '@bob:matrix.test', content: { membership: 'join' } });
            return { text: 'Here you go.', media: [file] };
        });
        await bridge.onEvent(say('split it'));
        expect(filesSent(client)).toEqual([]);
        expect(file.sheetPart.sent).not.toHaveBeenCalled();
        expect(client.sendText).toHaveBeenLastCalledWith(BOT_USER, ROOM, 'Someone else joined this chat, so I didn’t send your files.');
    });
});

describe('where the files wait', () => {
    it('apart from the saved media of the memory, and taken once', () => {
        const memory = { pendingMedia: [] as unknown[] };
        queueSheetPart(memory, part('a.xlsx', async () => true));
        expect(memory.pendingMedia).toEqual([]);
        expect(JSON.stringify(memory)).not.toContain('a.xlsx');
        expect(waitingSheetParts(memory)).toBe(1);
        expect(takeSheetParts(memory)).toHaveLength(1);
        expect(takeSheetParts(memory)).toEqual([]);
    });

    async function dm(stream: (memory: any) => AsyncGenerator<Record<string, unknown>>) {
        const { DmReplyService } = await import('../server/DmReplyService');
        const { ConversationMemory } = await import('../memory/ConversationMemory');
        const conversationMemory = new ConversationMemory();
        const service = Object.create(DmReplyService.prototype) as any;
        Object.assign(service, {
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set([BOT]),
            botManager: { getBot: () => null },
            getBotConfig: async () => ({ botId: BOT, name: 'Guide', aiProviderRef: 'p' }),
            shouldShowToolCalls: async () => false,
            aiService: {
                generateBotResponseStream: vi.fn((..._args: unknown[]) => stream(conversationMemory)),
                botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
                readCharsFor: () => 50_000,
            },
            conversationMemory,
            conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
            collectImageUrls: async () => [],
        });
        const reply = () => service.replyNow(BOT, { matrixUserId: ALICE, uuid: 'uuid-alice', name: 'Alice', isGuest: false }, 'hello', [], { roomId: ROOM });
        return { service, conversationMemory, reply };
    }

    it('go with the reply of the turn that made them; one left by a turn that failed is dropped, never sent with a later reply', async () => {
        let turn = 0;
        const { reply } = await dm(async function* (memory) {
            turn += 1;
            const mine = memory.getMemory(BOT, -1);
            if (turn === 1) {
                queueSheetPart(mine, part('left.xlsx', async () => true));
                throw new Error('provider down');
            }
            queueSheetPart(mine, part('new.xlsx', async () => true));
            yield { content: 'Here you go.', done: true };
        });
        await reply().catch(() => undefined);
        const answer = await reply();
        expect(answer.media.map((item: { name: string }) => item.name)).toEqual(['new.xlsx']);
    });
});
