/**
 * POST /api/bricks/visit/sync (game #2005): the person is the one the Orbit session names, the room must be one people
 * are really in, and one person can only ask so often (Sentry on #2023).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BotAPI } from '../server/BotAPI';

const SESSION = `orb_sess_v2_${'a'.repeat(64)}`;
const ROOM = 'http://play.test/@/team/universe/room';

describe('POST /api/bricks/visit/sync', () => {
    const adminApiService = { validateSessionToken: vi.fn() };
    const botManager = { getAccessGate: vi.fn(), syncVisitingBrick: vi.fn(), hasPlayersIn: vi.fn() };
    let server: Server;
    let base: string;

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const api = new BotAPI(botManager as never, adminApiService as never, {} as never, []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const app = (api as any).app;
        server = await new Promise<Server>((resolve) => {
            const started = app.listen(0, () => resolve(started));
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    beforeEach(() => {
        vi.clearAllMocks();
        adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u1', uuid: 'uuid-alice', email: 'a@b.c' });
        botManager.hasPlayersIn.mockResolvedValue(true);
        botManager.syncVisitingBrick.mockResolvedValue({ botId: 'brick-1' });
    });

    const sync = (body: unknown = { roomId: ROOM }, headers: Record<string, string> = { Authorization: `Bearer ${SESSION}` }) =>
        fetch(`${base}/api/bricks/visit/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    it('puts the Brick of the person the session names in a room people are in, and says it is on the map', async () => {
        const answer = await sync({ roomId: ROOM, x: 40, y: 50 });
        expect(answer.status).toBe(200);
        expect(await answer.json()).toEqual({ present: true });
        expect(botManager.syncVisitingBrick).toHaveBeenCalledWith(ROOM, { uuid: 'uuid-alice' }, { x: 40, y: 50 }, true);
    });

    it('passes on when the person\'s game saw them come into the room and which page load said so, and nothing that is not a plain time and a plain name', async () => {
        const T = Date.now() - 5_000;
        const client = 'page-laptop-0001';
        await sync({ roomId: ROOM, x: 40, y: 50, enteredAt: T, clientId: client });
        expect(botManager.syncVisitingBrick).toHaveBeenLastCalledWith(ROOM, { uuid: 'uuid-alice' }, { x: 40, y: 50 }, true, { at: T, clientId: client });
        const bad: Record<string, unknown>[] = [
            { enteredAt: T },
            { clientId: client },
            { enteredAt: 'yesterday', clientId: client },
            { enteredAt: -1, clientId: client },
            { enteredAt: 0, clientId: client },
            { enteredAt: 1.5, clientId: client },
            { enteredAt: null, clientId: client },
            { enteredAt: T, clientId: 'short' },
            { enteredAt: T, clientId: 'has spaces and a / slash' },
            { enteredAt: T, clientId: 'x'.repeat(65) },
            { enteredAt: T, clientId: {} },
        ];
        for (const extra of bad) {
            botManager.syncVisitingBrick.mockClear();
            await sync({ roomId: ROOM, x: 40, y: 50, ...extra });
            expect(botManager.syncVisitingBrick).toHaveBeenLastCalledWith(ROOM, { uuid: 'uuid-alice' }, { x: 40, y: 50 }, true);
        }
        // Ending a visit takes the Brick off wherever the person stands: no time is passed on
        botManager.syncVisitingBrick.mockClear();
        await sync({ roomId: ROOM, ending: true, enteredAt: T, clientId: client });
        expect(botManager.syncVisitingBrick).toHaveBeenLastCalledWith(ROOM, { uuid: 'uuid-alice' }, undefined, false);
    });

    it('says the Brick is not on the map when there is none for this person', async () => {
        botManager.syncVisitingBrick.mockResolvedValue({ botId: null });
        expect(await (await sync()).json()).toEqual({ present: false });
    });

    it('says why when Orbit could not be asked, so the front looks again later', async () => {
        botManager.syncVisitingBrick.mockResolvedValue({ botId: null, reason: 'orbit_unavailable' });
        expect(await (await sync()).json()).toEqual({ present: false, reason: 'orbit_unavailable' });
    });

    it('says why when there was no place to put the Brick from, so the front tries again with one', async () => {
        botManager.syncVisitingBrick.mockResolvedValue({ botId: null, reason: 'no_position' });
        expect(await (await sync()).json()).toEqual({ present: false, reason: 'no_position' });
    });

    it('puts nothing in a room nobody is really in, whatever room the caller names', async () => {
        botManager.hasPlayersIn.mockResolvedValue(false);
        const answer = await sync({ roomId: 'http://play.test/@/someone/else/private' });
        expect(answer.status).toBe(200);
        // "Not seen yet", not "none": the game's list of the room can lag a person who just came in, so the front looks again
        expect(await answer.json()).toEqual({ present: false, reason: 'not_seen' });
        expect(botManager.syncVisitingBrick).not.toHaveBeenCalled();
    });

    it('lets one person ask only so often', async () => {
        adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u-busy', uuid: 'uuid-busy', email: null });
        const answers: number[] = [];
        for (let i = 0; i < 61; i++) answers.push((await sync()).status);
        expect(answers.slice(0, 60).every((status) => status === 200)).toBe(true);
        expect(answers[60]).toBe(429);
        expect(botManager.syncVisitingBrick).toHaveBeenCalledTimes(60);
    });

    it('never holds up the end of a visit: no room check, its own allowance, and it only takes the Brick off (Sentry on #2023)', async () => {
        botManager.hasPlayersIn.mockResolvedValue(false);
        botManager.syncVisitingBrick.mockResolvedValue({ botId: null });
        const answer = await sync({ roomId: ROOM, ending: true, x: 1, y: 2 });
        expect(answer.status).toBe(200);
        expect(await answer.json()).toEqual({ present: false });
        expect(botManager.hasPlayersIn).not.toHaveBeenCalled();
        expect(botManager.syncVisitingBrick).toHaveBeenCalledWith(ROOM, { uuid: 'uuid-alice' }, undefined, false);
    });

    it('lets a person who used up their placements still end a visit', async () => {
        adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u-spent', uuid: 'uuid-spent', email: null });
        for (let i = 0; i < 61; i++) await sync();
        expect((await sync()).status).toBe(429);
        botManager.syncVisitingBrick.mockClear();
        expect((await sync({ roomId: ROOM, ending: true })).status).toBe(200);
        expect(botManager.syncVisitingBrick).toHaveBeenCalledTimes(1);
    });

    it('needs an Orbit session and a room', async () => {
        expect((await sync({ roomId: ROOM }, {})).status).toBe(401);
        expect((await sync({})).status).toBe(400);
        expect(botManager.syncVisitingBrick).not.toHaveBeenCalled();
    });
});

describe('POST /api/bricks/visit/draft', () => {
    const adminApiService = { validateSessionToken: vi.fn() };
    const botManager = { getAccessGate: vi.fn(), draftVisitText: vi.fn() };
    let server: Server;
    let base: string;

    beforeAll(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const api = new BotAPI(botManager as never, adminApiService as never, {} as never, []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const app = (api as any).app;
        server = await new Promise<Server>((resolve) => {
            const started = app.listen(0, () => resolve(started));
        });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const draft = (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${SESSION}` }) =>
        fetch(`${base}/api/bricks/visit/draft`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    it('drafts for the person the session names, whoever the body names, and says why when it cannot', async () => {
        adminApiService.validateSessionToken.mockResolvedValue({ userId: 'u1', uuid: 'uuid-alice', email: 'a@b.c' });
        botManager.draftVisitText.mockResolvedValue({ ok: true, text: 'We bake.' });
        const answer = await draft({ brickId: 'home-1', roomId: ROOM, userUuid: 'uuid-bob' });
        expect(await answer.json()).toEqual({ text: 'We bake.' });
        expect(botManager.draftVisitText).toHaveBeenCalledWith('home-1', 'uuid-alice', ROOM);

        for (const [reason, status] of [['not_found', 404], ['nothing', 409], ['failed', 502]] as const) {
            botManager.draftVisitText.mockResolvedValueOnce({ ok: false, reason });
            const refused = await draft({ brickId: 'home-1', roomId: ROOM });
            expect([refused.status, await refused.json()]).toEqual([status, { reason }]);
        }
        botManager.draftVisitText.mockResolvedValueOnce({ ok: false, reason: 'limit', limit: 'day', resetsAt: 'soon' });
        const limited = await draft({ brickId: 'home-1', roomId: ROOM });
        expect([limited.status, await limited.json()]).toEqual([402, { reason: 'limit', limit: 'day', resetsAt: 'soon' }]);

        botManager.draftVisitText.mockClear();
        expect((await draft({ roomId: ROOM })).status).toBe(400);
        expect((await draft({ brickId: 'home-1', roomId: ROOM }, {})).status).toBe(401);
        expect(botManager.draftVisitText).not.toHaveBeenCalled();
    });
});
