import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

vi.mock('../server/BotManager', () => ({ BotManager: class {} }));
vi.mock('../server/BotRegistry', () => ({ BotRegistry: class {} }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import jwt from 'jsonwebtoken';
import { BotAPI } from '../server/BotAPI';
import { BotBusyError, BotUnavailableError } from '../utils/summonErrors';

const SESSION = `orb_sess_v2_${'a'.repeat(64)}`;
const SECRET_KEY = 'test-secret-key';
const TEST_TOKEN = 't'.repeat(32);
const GAME_TOKEN = jwt.sign({ identifier: 'guest-uuid' }, SECRET_KEY, { expiresIn: '1h' });

const botManager = {
    getBot: vi.fn(),
    getBotInstance: vi.fn(),
    handlePlayerLeaveRoom: vi.fn(),
    getRoomState: vi.fn(),
    handlePlayerEnterRoom: vi.fn(),
    hasPlayersIn: vi.fn(),
    spawnBot: vi.fn(),
    despawnBot: vi.fn(),
    updateBot: vi.fn(),
    summonBot: vi.fn(),
    getAccessGate: vi.fn(),
    getAdminApiService: vi.fn(),
    getAIService: vi.fn(),
};
const aiService = { refreshServerTools: vi.fn() };
const adminApiService = {
    validateSessionToken: vi.fn(),
    canSessionManageBot: vi.fn(),
    getBotConfigurations: vi.fn(),
    getAvailableAIProviders: vi.fn(),
    getBotConfiguration: vi.fn(),
    isConfigured: vi.fn(),
    saveBotConfiguration: vi.fn(),
    deleteBotConfiguration: vi.fn(),
};

const postImage = vi.fn(async () => 'https://media.test/photo');
let server: Server;
let base: string;

beforeAll(async () => {
    process.env.SECRET_KEY = SECRET_KEY;
    const api = new BotAPI(botManager as never, adminApiService as never, {} as never, [], {
        teamChat: { open: vi.fn(), sync: vi.fn(), postImage },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app = (api as any).app;
    server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, () => resolve(s));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
    vi.clearAllMocks();
    adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u1', uuid: 'uuid-1', email: 'a@b.c' });
    adminApiService.canSessionManageBot.mockResolvedValue(true);
    botManager.getBot.mockReturnValue({ getName: () => 'Nora' });
    botManager.getAccessGate.mockReturnValue({ check: vi.fn().mockResolvedValue({ allowed: true, kind: 'allowed' }) });
    botManager.hasPlayersIn.mockResolvedValue(true);
    botManager.despawnBot.mockResolvedValue(undefined);
    botManager.updateBot.mockResolvedValue({ updated: true, changes: [] });
    botManager.summonBot.mockResolvedValue({ x: 40, y: 50 });
    botManager.getAdminApiService.mockReturnValue(adminApiService);
    botManager.getAIService.mockReturnValue(aiService);
    adminApiService.isConfigured.mockReturnValue(true);
    adminApiService.getBotConfiguration.mockResolvedValue({ botId: 'b1', aiProviderRef: 'deepseek' });
    aiService.refreshServerTools.mockResolvedValue({ read: true, tools: 4, saved: { result: 'saved' } });
});

function post(path: string, body: unknown, session?: string) {
    return fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(session ? { Authorization: `Bearer ${session}` } : {}),
        },
        body: JSON.stringify(body),
    });
}

describe('team post delivery', () => {
    it('takes only the operator token and only the post and picture identifiers', async () => {
        const prior = process.env.BOT_SERVICE_TOKEN;
        process.env.BOT_SERVICE_TOKEN = 'operator-test';
        try {
            const path = '/api/bots/b1/team-chat/post-image';
            const job = { userUuid: 'person', postId: 'post', revision: 1, imageEventId: '$event' };
            expect((await post(path, job, SESSION)).status).toBe(403);
            expect(postImage).not.toHaveBeenCalled();
            const send = (body: unknown) => fetch(base + path, {
                method: 'POST', body: JSON.stringify(body),
                headers: { 'Content-Type': 'application/json', 'x-bot-service-token': 'operator-test' },
            });
            expect((await send({ ...job, imageEventId: 'https://outside.test' })).status).toBe(400);
            const delivered = await send(job);
            expect(delivered.status).toBe(200);
            expect(delivered.headers.get('cache-control')).toBe('no-store');
            expect(await delivered.json()).toEqual({ url: 'https://media.test/photo' });
            expect(postImage).toHaveBeenCalledTimes(1);
            expect(postImage).toHaveBeenCalledWith('b1', job);
        } finally {
            if (prior === undefined) delete process.env.BOT_SERVICE_TOKEN;
            else process.env.BOT_SERVICE_TOKEN = prior;
        }
    });
});

describe('bot server control routes', () => {
    it.each([
        ['/api/bots/spawn', { botId: 'b1', roomId: 'r1' }],
        ['/api/bots/despawn', { botId: 'b1' }],
        ['/api/bots/b1/update', { position: { x: 1, y: 1 } }],
        ['/api/bots/b1/summon', { playerUuid: 'uuid-1', playerX: 1, playerY: 1 }],
    ])('refuses %s without an Orbit session', async (path, body) => {
        const response = await post(path, body);
        expect(response.status).toBe(401);
        expect(botManager.despawnBot).not.toHaveBeenCalled();
        expect(botManager.updateBot).not.toHaveBeenCalled();
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it.each([
        ['/api/bots/despawn', { botId: 'b1' }],
        ['/api/bots/b1/update', { position: { x: 1, y: 1 } }],
        ['/api/bots/spawn', { botId: 'b1', roomId: 'r1' }],
    ])('refuses %s when the person cannot manage the bot', async (path, body) => {
        adminApiService.canSessionManageBot.mockResolvedValue(false);
        const response = await post(path, body, SESSION);
        expect(response.status).toBe(403);
        expect(adminApiService.canSessionManageBot).toHaveBeenCalledWith(SESSION, 'b1');
        expect(botManager.despawnBot).not.toHaveBeenCalled();
        expect(botManager.updateBot).not.toHaveBeenCalled();
    });

    it('despawns for a person who can manage the bot', async () => {
        const response = await post('/api/bots/despawn', { botId: 'b1' }, SESSION);
        expect(response.status).toBe(200);
        expect(botManager.despawnBot).toHaveBeenCalledWith('b1');
    });

    it('updates for a person who can manage the bot', async () => {
        const response = await post('/api/bots/b1/update', { position: { x: 1, y: 1 } }, SESSION);
        expect(response.status).toBe(200);
        expect(botManager.updateBot).toHaveBeenCalled();
    });

    it('lets any signed-in person summon a bot to themselves, to where the bot sees them', async () => {
        const response = await post('/api/bots/b1/summon', { playerUuid: 'uuid-1', playerX: 1, playerY: 2 }, SESSION);
        expect(response.status).toBe(200);
        expect(adminApiService.canSessionManageBot).not.toHaveBeenCalled();
        // The position the caller sent is not used: the bot goes where it sees the player.
        expect(botManager.summonBot).toHaveBeenCalledWith('b1', { playerUuid: 'uuid-1' });
        expect(((await response.json()) as { targetPosition: unknown }).targetPosition).toEqual({ x: 40, y: 50 });
    });

    it('refuses to summon a bot to somebody else', async () => {
        const response = await post('/api/bots/b1/summon', { playerUuid: 'someone-else', playerX: 1, playerY: 2 }, SESSION);
        expect(response.status).toBe(403);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('does not summon when the bot cannot see the player in its room', async () => {
        botManager.summonBot.mockResolvedValue(undefined);
        const response = await post('/api/bots/b1/summon', { playerUuid: 'uuid-1', playerX: 1, playerY: 2 }, SESSION);
        expect(response.status).toBe(409);
        expect(((await response.json()) as { summoned: boolean }).summoned).toBe(false);
    });

    const withGameToken = (path: string, body: unknown, token: string) =>
        fetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-WA-Auth': token },
            body: JSON.stringify(body),
        });

    it.each(['/api/bots/room-enter', '/api/bots/room-leave'])('refuses %s without a game token', async (path) => {
        const response = await post(path, { roomId: 'r1' });
        expect(response.status).toBe(401);
        expect(botManager.handlePlayerEnterRoom).not.toHaveBeenCalled();
        expect(botManager.handlePlayerLeaveRoom).not.toHaveBeenCalled();
    });

    it('refuses room-enter with a token the game did not sign', async () => {
        const forged = jwt.sign({ identifier: 'guest-uuid' }, 'another-key');
        const response = await withGameToken('/api/bots/room-enter', { roomId: 'r1' }, forged);
        expect(response.status).toBe(401);
        expect(botManager.handlePlayerEnterRoom).not.toHaveBeenCalled();
    });

    it('lets any player with a game token, guests included, open a room for its bots', async () => {
        botManager.handlePlayerEnterRoom.mockResolvedValue(undefined);
        const response = await withGameToken('/api/bots/room-enter', { roomId: 'r1' }, GAME_TOKEN);
        expect(response.status).toBe(200);
        expect(botManager.handlePlayerEnterRoom).toHaveBeenCalledWith('r1');
    });

    it('wakes nothing for a room nobody is in, and says nothing about its bots', async () => {
        botManager.hasPlayersIn.mockResolvedValue(false);
        botManager.getRoomState.mockReturnValue({ botIds: new Set(['b1', 'b2']) });
        const response = await withGameToken('/api/bots/room-enter', { roomId: 'private-room' }, GAME_TOKEN);
        expect(response.status).toBe(200);
        expect(botManager.hasPlayersIn).toHaveBeenCalledWith('private-room');
        expect(botManager.handlePlayerEnterRoom).not.toHaveBeenCalled();
        expect(await response.json()).toEqual({ roomId: 'private-room' });
    });

    it('does not give the number of bots when a room is woken, or when a player leaves', async () => {
        botManager.handlePlayerEnterRoom.mockResolvedValue(undefined);
        botManager.getRoomState.mockReturnValue({ botIds: new Set(['b1', 'b2']) });
        const entered = await withGameToken('/api/bots/room-enter', { roomId: 'r1' }, GAME_TOKEN);
        expect(await entered.json()).toEqual({ roomId: 'r1' });
        const left = await withGameToken('/api/bots/room-leave', { roomId: 'r1' }, GAME_TOKEN);
        expect(await left.json()).toEqual({ roomId: 'r1' });
    });

    it('refuses a bot\'s feelings about a player without a game token', async () => {
        const response = await fetch(`${base}/api/bots/b1/emotions/guest-uuid`);
        expect(response.status).toBe(401);
        expect(botManager.getBotInstance).not.toHaveBeenCalled();
    });

    it('shows a bot\'s feelings to the guest they are about', async () => {
        botManager.getBotInstance.mockReturnValue(undefined);
        const response = await fetch(`${base}/api/bots/b1/emotions/guest-uuid`, {
            headers: { 'X-WA-Auth': GAME_TOKEN },
        });
        expect(response.status).toBe(200);
    });

    it('does not show a bot\'s feelings about somebody else', async () => {
        const response = await fetch(`${base}/api/bots/b1/emotions/another-player`, {
            headers: { 'X-WA-Auth': GAME_TOKEN },
        });
        expect(response.status).toBe(403);
        expect(botManager.getBotInstance).not.toHaveBeenCalled();
    });

    it('shows a member the feelings about them when their Orbit session comes with the game token', async () => {
        botManager.getBotInstance.mockReturnValue(undefined);
        const memberToken = jwt.sign({ identifier: 'a@b.c' }, SECRET_KEY, { expiresIn: '1h' });
        const response = await fetch(`${base}/api/bots/b1/emotions/uuid-1`, {
            headers: { 'X-WA-Auth': memberToken, Authorization: `Bearer ${SESSION}` },
        });
        expect(response.status).toBe(200);
    });

    it('does not show a member\'s feelings to a different person with a session of their own', async () => {
        const memberToken = jwt.sign({ identifier: 'x@y.z' }, SECRET_KEY, { expiresIn: '1h' });
        const response = await fetch(`${base}/api/bots/b1/emotions/someone-else`, {
            headers: { 'X-WA-Auth': memberToken, Authorization: `Bearer ${SESSION}` },
        });
        expect(response.status).toBe(403);
    });

    it('refuses the provider list without a session', async () => {
        const response = await fetch(`${base}/api/bots/ai-providers`);
        expect(response.status).toBe(401);
        expect(adminApiService.getAvailableAIProviders).not.toHaveBeenCalled();
    });

    // Sentry review on this PR: the per-bot routes behind the session check still let any signed-in person act on
    // any bot, with the Admin API token behind them.
    function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        return fetch(`${base}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SESSION}`, ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    }

    it.each([
        ['POST', '/api/bots/b1/spawn', undefined],
        ['POST', '/api/bots/b1/despawn', undefined],
        ['PUT', '/api/bots/b1', { name: 'Hijacked' }],
        ['DELETE', '/api/bots/b1', undefined],
        ['GET', '/api/bots/b1', undefined],
        ['DELETE', '/api/bots/b1/conversations/cleanup', undefined],
        ['GET', '/api/bots/b1/status', undefined],
        ['POST', '/api/bots/test/run-suite', { testSuite: 'basic', botId: 'b1' }],
    ])('refuses %s %s to a signed-in person who cannot manage the bot', async (method, path, body) => {
        adminApiService.canSessionManageBot.mockResolvedValue(false);
        const response = await call(method, path, body);
        expect(response.status).toBe(403);
        expect(adminApiService.canSessionManageBot).toHaveBeenCalledWith(SESSION, 'b1');
        expect(botManager.spawnBot).not.toHaveBeenCalled();
        expect(botManager.despawnBot).not.toHaveBeenCalled();
        expect(adminApiService.getBotConfiguration).not.toHaveBeenCalled();
        expect(adminApiService.saveBotConfiguration).not.toHaveBeenCalled();
        expect(adminApiService.deleteBotConfiguration).not.toHaveBeenCalled();
    });

    it.each(['/api/bots/b1/conversations', '/api/bots/b1/conversations/problematic', '/api/bots/b1/conversations/c1'])(
        'has no route that reads saved chats: GET %s is not found, even for a bot manager',
        async (path) => {
            const response = await call('GET', path);
            expect(response.status).toBe(404);
        }
    );

    it('despawns through the per-bot route for a person who can manage the bot', async () => {
        const response = await call('POST', '/api/bots/b1/despawn');
        expect(response.status).toBe(200);
        expect(botManager.despawnBot).toHaveBeenCalledWith('b1');
    });

    it.each([
        ['POST', '/api/bots', { roomUrl: 'r', behaviorType: 'idle' }],
        ['GET', '/api/bots?roomUrl=r', undefined],
        ['DELETE', '/api/bots/conversations/cleanup', undefined],
        ['POST', '/api/bots/improve/cycle', {}],
        ['POST', '/api/bots/metrics', { metrics: [] }],
        ['POST', '/api/test/run', { botId: 'b1' }],
        ['POST', '/api/test/conversation', { botId: 'b1', messages: ['hi'] }],
        ['GET', '/api/test/status', undefined],
        ['GET', '/api/debug/env', undefined],
    ])('keeps operator tool %s %s from people, even bot managers', async (method, path, body) => {
        process.env.BOT_SERVICE_TOKEN = 'service-secret';
        expect((await call(method, path, body)).status).toBe(403);
        expect((await call(method, path, body, { 'x-bot-service-token': 'wrong' })).status).toBe(403);
        expect(adminApiService.saveBotConfiguration).not.toHaveBeenCalled();
        expect(adminApiService.getBotConfigurations).not.toHaveBeenCalled();
    });

    it('lets an operator with the service token through', async () => {
        process.env.BOT_SERVICE_TOKEN = 'service-secret';
        const response = await call('POST', '/api/bots/metrics', { metrics: [] }, { 'x-bot-service-token': 'service-secret' });
        expect(response.status).not.toBe(403);
    });

    it.each([
        ['POST', '/api/test/run', { botId: 'b1' }],
        ['POST', '/api/test/conversation', { botId: 'b1', messages: ['hi'] }],
        ['GET', '/api/test/status', undefined],
    ])('takes the test token on %s %s', async (method, path, body) => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        vi.stubEnv('BOT_TEST_TOKEN', TEST_TOKEN);
        expect((await call(method, path, body, { 'x-bot-service-token': TEST_TOKEN })).status).not.toBe(403);
        vi.unstubAllEnvs();
    });

    it('ignores a test token under 32 characters', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        vi.stubEnv('BOT_TEST_TOKEN', 't'.repeat(31));
        const headers = { 'x-bot-service-token': 't'.repeat(31) };
        expect((await call('GET', '/api/test/status', undefined, headers)).status).toBe(403);
        vi.unstubAllEnvs();
    });

    it.each([
        ['GET', '/api/debug/env', undefined],
        ['GET', '/api/bots', undefined],
        ['POST', '/api/bots/metrics', { metrics: [] }],
    ])('does not take the test token on %s %s', async (method, path, body) => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        vi.stubEnv('BOT_TEST_TOKEN', TEST_TOKEN);
        expect((await call(method, path, body, { 'x-bot-service-token': TEST_TOKEN })).status).toBe(403);
        vi.unstubAllEnvs();
    });
});

describe('movement routes (dev only)', () => {
    let movement: Server;
    let url: string;

    beforeAll(async () => {
        vi.stubEnv('ENABLE_MOVEMENT_LOGGING', 'true');
        const api = new BotAPI(botManager as never, adminApiService as never, {} as never);
        api.start(0);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        movement = (api as any).server;
        await new Promise<void>((resolve) => (movement.listening ? resolve() : movement.once('listening', resolve)));
        url = `http://127.0.0.1:${(movement.address() as AddressInfo).port}/dev/movement`;
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await new Promise<void>((resolve) => movement.close(() => resolve()));
    });

    it.each(['/test', '/logs', '/analyze/b1', '/summary'])('asks for the operator token on %s', async (path) => {
        process.env.BOT_SERVICE_TOKEN = 'service-secret';
        expect((await fetch(`${url}${path}`)).status).toBe(403);
        expect((await fetch(`${url}${path}`, { headers: { 'x-bot-service-token': 'wrong' } })).status).toBe(403);
        expect((await fetch(`${url}${path}`, { headers: { 'x-bot-service-token': 'service-secret' } })).status).not.toBe(403);
        process.env.BOT_TEST_TOKEN = TEST_TOKEN;
        expect((await fetch(`${url}${path}`, { headers: { 'x-bot-service-token': TEST_TOKEN } })).status).not.toBe(403);
        delete process.env.BOT_TEST_TOKEN;
        expect((await fetch(`${url}${path}`, { headers: { 'x-bot-service-token': TEST_TOKEN } })).status).toBe(403);
    });
});

describe('starting a bot by hand', () => {
    const botConfig = { botId: 'b1', roomUrl: 'https://play.example.com/@/acme/office/lobby' };

    beforeEach(() => {
        adminApiService.getBotConfiguration.mockResolvedValue(botConfig);
        botManager.getBot.mockReturnValue(undefined);
        botManager.getRoomState.mockReturnValue({ botIds: new Set() });
        botManager.spawnBot.mockResolvedValue(undefined);
    });

    it('starts the bot in its own room when the manager names that room, even through another host', async () => {
        const response = await post(
            '/api/bots/spawn',
            { botId: 'b1', roomId: 'http://localhost:8080/@/acme/office/lobby/' },
            SESSION
        );
        expect(response.status).toBe(200);
        expect(botManager.spawnBot).toHaveBeenCalledWith('b1', botConfig);
    });

    it('starts the bot in its own room when no room is named', async () => {
        const response = await post('/api/bots/spawn', { botId: 'b1' }, SESSION);
        expect(response.status).toBe(200);
        expect((await response.json()).roomId).toBe(botConfig.roomUrl);
        expect(botManager.spawnBot).toHaveBeenCalled();
    });

    it('refuses a room that is not the bot\'s own, wakes nothing and starts nothing', async () => {
        const response = await post(
            '/api/bots/spawn',
            { botId: 'b1', roomId: 'https://play.example.com/@/acme/office/vault' },
            SESSION
        );
        expect(response.status).toBe(403);
        expect(botManager.handlePlayerEnterRoom).not.toHaveBeenCalled();
        expect(botManager.spawnBot).not.toHaveBeenCalled();
    });

    it('starts the manager\'s bot even when nobody else is in the room', async () => {
        botManager.getRoomState.mockReturnValue(null);
        botManager.handlePlayerEnterRoom.mockImplementation(async () => {
            botManager.getRoomState.mockReturnValue({ botIds: new Set() });
        });
        const response = await post('/api/bots/spawn', { botId: 'b1', roomId: botConfig.roomUrl }, SESSION);
        expect(response.status).toBe(200);
        expect(botManager.hasPlayersIn).not.toHaveBeenCalled();
        expect(botManager.spawnBot).toHaveBeenCalled();
    });
});

describe('Summon for every player, guests included', () => {
    const summon = (body: unknown, headers: Record<string, string> = {}, botId = 'b1') =>
        fetch(`${base}/api/bots/${botId}/summon`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });
    const asGuest = { 'X-WA-Auth': GAME_TOKEN };
    const guestBody = { playerUuid: 'guest-uuid', playerX: 1, playerY: 2 };

    it('summons the bot for a guest with a valid game token, to where the bot sees them', async () => {
        const response = await summon(guestBody, asGuest);
        expect(response.status).toBe(200);
        expect(botManager.summonBot).toHaveBeenCalledWith('b1', { playerUuid: 'guest-uuid' });
        expect(((await response.json()) as { summoned: boolean }).summoned).toBe(true);
        // A guest has no Orbit session, so nothing is asked of the Admin API.
        expect(adminApiService.validateSessionToken).not.toHaveBeenCalled();
    });

    it('refuses a guest with no token at all', async () => {
        const response = await summon(guestBody);
        expect(response.status).toBe(401);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('refuses a game token the game did not sign', async () => {
        const forged = jwt.sign({ identifier: 'guest-uuid' }, 'another-key');
        const response = await summon(guestBody, { 'X-WA-Auth': forged });
        expect(response.status).toBe(401);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('refuses a token that carries no identifier', async () => {
        const anonymous = jwt.sign({ something: 'else' }, SECRET_KEY);
        const response = await summon(guestBody, { 'X-WA-Auth': anonymous });
        expect(response.status).toBe(403);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('does not let a guest summon a bot to somebody else', async () => {
        const response = await summon({ ...guestBody, playerUuid: 'someone-else' }, asGuest);
        expect(response.status).toBe(403);
        expect(((await response.json()) as { code: string }).code).toBe('not_you');
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('does not let a guest summon a bot to a signed-in member by naming their uuid', async () => {
        const response = await summon({ ...guestBody, playerUuid: 'uuid-1' }, asGuest);
        expect(response.status).toBe(403);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('still summons for a signed-in player with an Orbit session, with or without the game token', async () => {
        const body = { playerUuid: 'uuid-1', playerX: 1, playerY: 2 };
        expect((await summon(body, { Authorization: `Bearer ${SESSION}` })).status).toBe(200);
        expect((await summon(body, { Authorization: `Bearer ${SESSION}`, ...asGuest })).status).toBe(200);
        expect(botManager.summonBot).toHaveBeenCalledTimes(2);
    });

    it('does not let a signed-in player summon a bot to somebody else, with or without the game token', async () => {
        const body = { playerUuid: 'someone-else', playerX: 1, playerY: 2 };
        expect((await summon(body, { Authorization: `Bearer ${SESSION}` })).status).toBe(403);
        expect((await summon(body, { Authorization: `Bearer ${SESSION}`, ...asGuest })).status).toBe(403);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('does not take a member\'s game token (their email) as proof of their uuid', async () => {
        const member = jwt.sign({ identifier: 'a@b.c' }, SECRET_KEY);
        const response = await summon({ playerUuid: 'uuid-1', playerX: 1, playerY: 2 }, { 'X-WA-Auth': member });
        expect(response.status).toBe(403);
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('answers 401 when the Orbit session ran out, so the game renews it and tries again', async () => {
        adminApiService.validateSessionToken.mockResolvedValue(null);
        const member = jwt.sign({ identifier: 'a@b.c' }, SECRET_KEY);
        const response = await summon(
            { playerUuid: 'uuid-1', playerX: 1, playerY: 2 },
            { Authorization: `Bearer ${SESSION}`, 'X-WA-Auth': member }
        );
        expect(response.status).toBe(401);
        expect(((await response.json()) as { code: string }).code).toBe('session_expired');
        expect(botManager.summonBot).not.toHaveBeenCalled();
    });

    it('lets a guest summon even if they send a bad Orbit session', async () => {
        adminApiService.validateSessionToken.mockResolvedValue(null);
        const response = await summon(guestBody, { Authorization: `Bearer ${SESSION}`, ...asGuest });
        expect(response.status).toBe(200);
    });

    it('treats a session the Admin API cannot check as no session', async () => {
        adminApiService.validateSessionToken.mockRejectedValue(new Error('down'));
        const response = await summon({ playerUuid: 'uuid-1' }, { Authorization: `Bearer ${SESSION}` });
        expect(response.status).toBe(401);
    });

    it('rejects a malformed bearer token', async () => {
        const response = await summon(guestBody, { Authorization: 'Bearer not-a-session' });
        expect(response.status).toBe(401);
    });

    it('asks for the player to summon', async () => {
        const response = await summon({ playerX: 1 }, asGuest);
        expect(response.status).toBe(400);
    });

    describe('every refusal says why', () => {
        const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

        it('404 not_here when the bot is not spawned', async () => {
            botManager.getBot.mockReturnValue(undefined);
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(404);
            expect(await codeOf(response)).toBe('not_here');
        });

        it('404 not_here when the bot is spawned but not connected', async () => {
            botManager.summonBot.mockRejectedValue(new BotUnavailableError('Bot b1 is not connected'));
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(404);
            expect(await codeOf(response)).toBe('not_here');
        });

        it('409 cannot_see_you when the bot does not see the player', async () => {
            botManager.summonBot.mockResolvedValue(undefined);
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(409);
            expect(await codeOf(response)).toBe('cannot_see_you');
        });

        it('409 busy when the bot is with someone, talking, leading or already called over', async () => {
            botManager.summonBot.mockRejectedValue(new BotBusyError());
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(409);
            expect(await codeOf(response)).toBe('busy');
        });

        it('409 already_with_you when the bot is with the player asking', async () => {
            botManager.summonBot.mockRejectedValue(new BotBusyError(true));
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(409);
            expect(await codeOf(response)).toBe('already_with_you');
        });

        it('500 failed for anything else', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            botManager.summonBot.mockRejectedValue(new Error('Pathfinding not initialized for bot'));
            const response = await summon(guestBody, asGuest);
            expect(response.status).toBe(500);
            expect(await codeOf(response)).toBe('failed');
        });
    });
});

describe('saving a bot onto one of the person\'s own AI keys (#374)', () => {
    const stored = { botId: 'b1', name: 'Ada', behaviorType: 'social', behaviorConfig: {}, aiProviderRef: 'universe-ai' };

    function put(body: unknown) {
        return fetch(`${base}/api/bots/b1`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SESSION}` },
            body: JSON.stringify(body),
        });
    }

    beforeEach(() => {
        adminApiService.getBotConfiguration.mockResolvedValue(stored);
        adminApiService.saveBotConfiguration.mockReset();
        adminApiService.saveBotConfiguration.mockResolvedValue(undefined);
        botManager.getBot.mockReturnValue(null);
    });

    it('sends a key the bot is not on yet with the person\'s session, so Orbit can see whose key it is', async () => {
        const response = await put({ aiProviderRef: 'key-123' });
        expect(response.status).toBe(200);
        expect(adminApiService.saveBotConfiguration).toHaveBeenCalledWith(expect.objectContaining({ aiProviderRef: 'key-123' }), SESSION);
    });

    it('sends "Another model" for images with their session too', async () => {
        const vision = { choice: 'another', keyId: 'key-123', model: 'deepseek-v4-flash-vision-exp' };
        await put({ behaviorConfig: { vision } });
        expect(adminApiService.saveBotConfiguration).toHaveBeenCalledWith(expect.anything(), SESSION);
    });

    it('keeps every other save on the admin token, as before', async () => {
        await put({ aiProviderRef: 'universe-ai', chatInstructions: 'Be kind' });
        await put({ aiProviderRef: 'deepseek-flash' });
        await put({ behaviorConfig: { vision: { choice: 'universe-ai' } } });
        await put({ name: 'Grace' });
        expect(adminApiService.saveBotConfiguration).toHaveBeenCalledTimes(4);
        for (const call of adminApiService.saveBotConfiguration.mock.calls) expect(call[1]).toBeUndefined();
    });

    it('does not send the session for the key the bot already runs on', async () => {
        adminApiService.getBotConfiguration.mockResolvedValue({ ...stored, aiProviderRef: 'key-123' });
        await put({ aiProviderRef: 'key-123', chatInstructions: 'Be kind' });
        expect(adminApiService.saveBotConfiguration.mock.calls[0][1]).toBeUndefined();
    });

    it('passes on why Orbit refused, as a 400, and leaves the running bot alone', async () => {
        const { BotConfigRefused } = await vi.importActual<typeof import('../server/AdminApiService')>('../server/AdminApiService');
        adminApiService.saveBotConfiguration.mockRejectedValue(new BotConfigRefused('That key isn’t lent to this universe.'));
        botManager.getBot.mockReturnValue({});
        const response = await put({ aiProviderRef: 'key-999' });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'That key isn’t lent to this universe.' });
        expect(botManager.updateBot).not.toHaveBeenCalled();
    });
});

describe('reading a tool server’s whole list (#1654)', () => {
    const path = '/api/bots/b1/mcp-servers/srv-1/refresh-tools';

    it('refuses without an Orbit session, and for a person who cannot manage the bot', async () => {
        expect((await post(path, {})).status).toBe(401);
        adminApiService.canSessionManageBot.mockResolvedValue(false);
        expect((await post(path, {}, SESSION)).status).toBe(403);
        expect(aiService.refreshServerTools).not.toHaveBeenCalled();
    });

    it('reads the list with the bot’s own model for suggestions, and says how many tools and whether Orbit has them', async () => {
        const response = await post(path, {}, SESSION);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ tools: 4, saved: 'saved' });
        expect(aiService.refreshServerTools).toHaveBeenCalledWith('b1', 'srv-1', 'deepseek', adminApiService);
    });

    it('is a 404 for a server the bot does not have and a 502 when the server does not answer', async () => {
        aiService.refreshServerTools.mockResolvedValue(null);
        expect((await post(path, {}, SESSION)).status).toBe(404);
        aiService.refreshServerTools.mockResolvedValue({ read: false, reason: 'The server did not answer with a list of tools' });
        const response = await post(path, {}, SESSION);
        expect(response.status).toBe(502);
        expect(await response.json()).toEqual({ error: 'The server did not answer with a list of tools' });
    });

    it('is a 503 when the admin API is not set up', async () => {
        adminApiService.isConfigured.mockReturnValue(false);
        expect((await post(path, {}, SESSION)).status).toBe(503);
    });
});
