/**
 * One Brick, the same everywhere (31 Dec 2026): the same scripted conversation through each place's real entry point, with only the
 * model scripted. Nearby: a line arrives from the game at a bot standing in a bubble. Private chat: a transaction arrives from the chat
 * server at the router, goes through the bridge and the direct message service.
 *
 * A new place, or a new promise, is added here, so that no place can fall behind without a test saying so.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SocialBehavior, type SocialBehaviorConfig } from '../behaviors/SocialBehavior';
import { BotClient } from '../client/BotClient';
import { createMatrixAppServiceRouter } from '../matrix/MatrixAppServiceRouter';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { ConversationMemory } from '../memory/ConversationMemory';
import type { BotAccessGate } from '../server/BotAccessGate';
import { DmReplyService } from '../server/DmReplyService';

const BOT = '0b7c1d2e-1111-4222-8333-944455556666';

/** The model, scripted: it keeps what it was asked, and its first answer is still being written until `finish` is called. */
function scriptedModel() {
    const asked: string[] = [];
    let finish: () => void = () => undefined;
    const writing = new Promise<void>((resolve) => (finish = resolve));
    const generateBotResponseStream = vi.fn(async function* (_botId: string, _playerId: number, message: string) {
        const first = asked.push(message) === 1;
        if (first) await writing;
        yield { content: `Answer ${asked.length}.`, done: false };
        yield { content: '', done: true };
    });
    return {
        asked,
        finish: () => finish(),
        ai: {
            generateBotResponseStream,
            quickClassify: vi.fn(async () => ({ action: 'queue', message: 'One moment.' })),
            quickGenerate: vi.fn(async () => ''),
            isRestingLine: vi.fn(() => false),
            botLimitsFor: () => ({ fileTextChars: 2_000_000 }),
            readCharsFor: () => 50_000,
        },
    };
}

interface Place {
    model: ReturnType<typeof scriptedModel>;
    /** The person says this, the way it really arrives here. */
    say(words: string): Promise<void>;
    close(): Promise<void>;
}

const later = () => new Promise((resolve) => setTimeout(resolve, 20));

async function nearby(): Promise<Place> {
    const SPACE = 'proximity-1';
    const model = scriptedModel();
    const bot = new BotClient({
        botId: 'bot-1',
        name: 'Brick',
        roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
        pusherUrl: 'http://play.example.test',
        position: { x: 100, y: 100 },
        viewport: { top: 0, bottom: 600, left: 0, right: 800 },
        characterTextureIds: [],
    });
    bot.setFullConfig({ botId: 'bot-1', aiProviderRef: 'provider-1', chatInstructions: 'Be nice.' } as never);
    const behavior = new SocialBehavior({
        type: 'social',
        assignedSpace: { center: { x: 0, y: 0 }, radius: 200 },
        conversationRadius: 150,
        minTimeBetweenConversations: 300000,
        maxConversationDuration: 300000,
        conversationHistorySize: 50,
        respectPlayerStatus: true,
        maxConcurrentConversations: 1,
        wanderRadius: 200,
        wanderCenter: { x: 0, y: 0 },
        wanderSpeed: 50,
        approachDistance: 50,
    } satisfies SocialBehaviorConfig);
    behavior.setBot(bot);
    const storage = { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined), endConversation: vi.fn(async () => undefined) };
    behavior.setServices(model.ai as never, {} as never, storage as never);
    behavior.setConversationMemory(new ConversationMemory());
    bot.setBehavior(behavior);
    bot.setAccessGate({ check: vi.fn(async () => ({ allowed: true, kind: 'allowed' })) } as unknown as BotAccessGate);
    (bot as unknown as { spaces: Map<string, string> }).spaces.set(SPACE, 'room_1');
    vi.spyOn(bot as never, 'send').mockImplementation((() => undefined) as never);
    vi.spyOn(bot, 'startTyping').mockImplementation(() => undefined);
    vi.spyOn(bot, 'sendChatMessage').mockImplementation(() => undefined);
    const receive = async (message: unknown) => {
        await (bot as unknown as { handleSubMessage(m: unknown): Promise<void> }).handleSubMessage(message);
        await later();
    };
    await receive({
        $case: 'addSpaceUserMessage',
        addSpaceUserMessage: { spaceName: SPACE, user: { spaceUserId: 'room_7', name: 'Sara', uuid: 'uuid-sara', isLogged: true } },
    });
    return {
        model,
        say: (words) =>
            receive({
                $case: 'publicEvent',
                publicEvent: { spaceName: SPACE, senderUserId: 'room_7', spaceEvent: { event: { $case: 'spaceMessage', spaceMessage: { name: 'Sara', message: words } } } },
            }),
        close: async () => undefined,
    };
}

async function privateChat(): Promise<Place> {
    const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
    const BOT_USER = `@bot_${BOT}:matrix.test`;
    const SARA = '@sara:matrix.test';
    const ROOM = '!dm:matrix.test';
    const model = scriptedModel();
    const service = Object.create(DmReplyService.prototype) as DmReplyService;
    Object.assign(service, {
        queues: new Map(),
        waiting: new Map(),
        playerIds: new Map(),
        nextPlayerId: -1,
        loadedBots: new Set([BOT]),
        roomCards: new Map(),
        botManager: { getBot: () => null },
        getBotConfig: async () => ({ botId: BOT, name: 'Brick', aiProviderRef: 'p' }),
        shouldShowToolCalls: async () => false,
        aiService: model.ai,
        conversationMemory: new ConversationMemory(),
        conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
        activeConversations: new Map(),
        collectImageUrls: async () => [],
    });
    const rooms = new Map<string, string>([[ROOM, BOT]]);
    let sent = 0;
    const client = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => `$out${++sent}`),
        sendMessage: vi.fn(async () => `$out${++sent}`),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [SARA, BOT_USER]),
        getRecentMessages: vi.fn(async () => []),
        getMessagesPage: vi.fn(async () => ({ events: [] })),
    };
    const bridge = new MatrixDmBridge(config, client as never, {
        getBotConfig: async () => ({ botId: BOT, name: 'Brick', enabled: true, aiProviderRef: 'p' }) as never,
        checkAccess: async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-sara', name: 'Sara', isGuest: false } }),
        reply: service.reply.bind(service),
        restingLine: async () => '',
        rooms: {
            rememberDmRoom: async (room: string, bot: string) => void rooms.set(room, bot),
            getDmRoomBot: async (room: string) => rooms.get(room) ?? null,
            forgetDmRoom: async (room: string) => void rooms.delete(room),
        },
    } as never);
    const router = createMatrixAppServiceRouter(config, bridge);
    const app = express();
    app.use(router);
    const server: Server = await new Promise((resolve) => {
        const one = app.listen(0, () => resolve(one));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let count = 0;
    return {
        model,
        say: async (words) => {
            const n = ++count;
            const event = { type: 'm.room.message', room_id: ROOM, sender: SARA, event_id: `$in${n}`, origin_server_ts: Date.now(), content: { msgtype: 'm.text', body: words } };
            const res = await fetch(`${base}/_matrix/app/v1/transactions/t${n}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hs-secret' },
                body: JSON.stringify({ events: [event] }),
            });
            expect(res.status).toBe(200);
            await later();
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe.each([
    ['nearby', nearby],
    ['private chat', privateChat],
])('one Brick, %s', (_name, make) => {
    it('answers every message sent while it is still writing, the fourth and after included', async () => {
        const place = await make();
        await place.say('Plan a dinner for 4');
        await vi.waitFor(() => expect(place.model.asked).toHaveLength(1));
        const more = ['with soup', 'and bread', 'and a salad', 'and something sweet', 'and tea after'];
        for (const words of more) await place.say(words);

        place.model.finish();

        await vi.waitFor(() => {
            const all = place.model.asked.slice(1).join('\n');
            for (const words of more) expect(all).toContain(words);
        }, { timeout: 4000 });
        await place.close();
    });
});
