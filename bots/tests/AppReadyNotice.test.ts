/**
 * "<App> is ready" in a chat (Apps for the full list): an App the person asked for was set up. Orbit hands the due ones over once
 * (a claim), the Brick says it after its answer with a link the game follows, and a note that did not get out is given back.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

vi.mock('axios', () => ({
    default: { get: vi.fn(), post: vi.fn(), request: vi.fn(), isAxiosError: (error: any) => !!error?.isAxiosError },
    isAxiosError: (error: any) => !!error?.isAxiosError,
}));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { AdminApiService } from '../server/AdminApiService';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { READY_CHECK_EVERY_MS, ReadyAppChecks, appReadyLine, readyAnswerOf, readyAppsOf } from '../matrix/AppReadyNotice';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

const request = axios.request as unknown as ReturnType<typeof vi.fn>;
const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const ALICE = '@alice:matrix.test';
const ROOM = '!dm:matrix.test';

afterEach(() => vi.restoreAllMocks());

function makeClient(): any {
    return {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async (): Promise<string | null> => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BRICK_USER]),
        getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
    };
}

function makeBridge(config: Record<string, unknown> = { botId: BRICK, name: 'Brick', enabled: true, aiProviderRef: 'universe-ai', roomUrl: '', brick: { ownerId: 'user-alice', isDefault: true } }) {
    const rooms = new Map<string, string>();
    const roomsOf = new Map<string, string>();
    const client = makeClient();
    const deps: any = {
        getBotConfig: vi.fn(async () => config),
        checkAccess: vi.fn(async (): Promise<any> => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(async (): Promise<any> => ({ text: 'Hello Alice!', media: [] })),
        appConnected: vi.fn(async () => true),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
            rememberDmRoomOf: vi.fn(async (b: string, u: string, r: string) => void roomsOf.set(`${b}|${u}`, r)),
            getDmRoomOf: vi.fn(async (b: string, u: string) => roomsOf.get(`${b}|${u}`) ?? null),
            forgetDmRoomOf: vi.fn(async (b: string, u: string) => void roomsOf.delete(`${b}|${u}`)),
        },
    };
    return { client, deps, config, bridge: new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' }, client as never, deps) };
}

const invite = (): MatrixEvent => ({
    type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: `$i${Math.random()}`, state_key: BRICK_USER, content: { membership: 'invite', is_direct: true },
});
const message = (body: string, extra: Record<string, unknown> = {}): MatrixEvent => ({
    type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: `$m${Math.random()}`, content: { msgtype: 'm.text', body, ...extra },
});



describe('The words and the answer of an App that is ready', () => {
    it('says it is ready, what to do, and links to that App by its key', () => {
        expect(appReadyLine({ key: 'buffer', name: 'Buffer' })).toBe(
            'Buffer is ready. You asked for it. Connect it now and choose which Bricks can use it. [Connect Buffer](#app-new=buffer)'
        );
    });

    it('reads only whole rows, without anything that could break the link, once each', () => {
        expect(readyAppsOf({ apps: [{ key: 'buffer', name: 'Buf](x) fer' }, { key: 'buffer', name: 'Again' }, { key: 'bad key', name: 'X' }, { key: 'y' }, null] })).toEqual([
            { key: 'buffer', name: 'Buf x fer' },
        ]);
        expect(readyAppsOf(null)).toEqual([]);
        expect(readyAppsOf({ apps: 'no' })).toEqual([]);
    });

    it('keeps at most five for one reply and names the rest, so they are given back', () => {
        const rows = Array.from({ length: 7 }, (_, i) => ({ key: `app${i}`, name: `App ${i}` }));
        const answer = readyAnswerOf({ apps: [...rows, { key: 'nameless' }, { key: 'bad key', name: 'X' }] });
        expect(answer.apps.map((one) => one.key)).toEqual(['app0', 'app1', 'app2', 'app3', 'app4']);
        expect(answer.leftOver).toEqual(['app5', 'app6', 'nameless']);
    });

    it('looks a person up at most once a minute', () => {
        let now = 1000;
        const checks = new ReadyAppChecks(() => now);
        expect(checks.due('b', 'u')).toBe(true);
        expect(checks.due('b', 'u')).toBe(false);
        expect(checks.due('b', 'other')).toBe(true);
        now += READY_CHECK_EVERY_MS;
        expect(checks.due('b', 'u')).toBe(true);
    });
});

describe('What the bot server asks Orbit about ready Apps', () => {
    const tokenBefore = process.env.BOT_SERVICE_TOKEN;
    beforeEach(() => {
        request.mockReset();
        process.env.BOT_SERVICE_TOKEN = 'service-token';
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterAll(() => {
        if (tokenBefore === undefined) delete process.env.BOT_SERVICE_TOKEN;
        else process.env.BOT_SERVICE_TOKEN = tokenBefore;
    });

    it('claims the due ones for the person, as the Brick', async () => {
        request.mockResolvedValue({ data: { apps: [{ key: 'buffer', name: 'Buffer' }] } });
        const service = new AdminApiService('http://orbit.test', 'admin-token');
        expect(await service.claimReadyAppAsks(BRICK, 'uuid-alice')).toEqual({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        expect(request.mock.calls[0][0]).toMatchObject({ method: 'post', data: { userId: 'uuid-alice' } });
        expect(request.mock.calls[0][0].url).toContain(`/api/bots/${BRICK}/apps/ready-asks/claim`);
    });

    it('confirms the notes that went out, for the person, as the Brick', async () => {
        request.mockResolvedValue({ data: { confirmed: 1 } });
        await new AdminApiService('http://orbit.test', 'admin-token').confirmReadyAppAsks(BRICK, 'uuid-alice', ['buffer']);
        expect(request.mock.calls[0][0]).toMatchObject({ method: 'post', data: { userId: 'uuid-alice', keys: ['buffer'] } });
        expect(request.mock.calls[0][0].url).toContain(`/api/bots/${BRICK}/apps/ready-asks/confirm`);
    });

    it('gives a claim back, and never throws when Orbit cannot be reached', async () => {
        request.mockRejectedValue(new Error('down'));
        await expect(new AdminApiService('http://orbit.test', 'admin-token').releaseReadyAppAsks(BRICK, 'uuid-alice', ['buffer'])).resolves.toBeUndefined();
        expect(request.mock.calls[0][0].url).toContain('/apps/ready-asks/release');
        expect(request.mock.calls[0][0].data).toEqual({ userId: 'uuid-alice', keys: ['buffer'] });
    });
});

describe('Saying that an App is ready, in the chat', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });
    const withDeps = (due: unknown) => {
        const made = makeBridge();
        made.deps.readyApps = vi.fn(async () => due);
        made.deps.releaseReadyApps = vi.fn(async () => undefined);
        made.deps.confirmReadyApps = vi.fn(async () => undefined);
        return made;
    };
    const said = (client: any) => client.sendText.mock.calls.map(([, , words]: string[]) => words);

    it('says it after the answer, with the link, and does not look again at the next reply within a minute', async () => {
        const { bridge, client, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(said(client)).toEqual(['Hello Alice!', appReadyLine({ key: 'buffer', name: 'Buffer' })]);
        await bridge.onEvent(message('again'));
        expect(deps.readyApps).toHaveBeenCalledTimes(1);
        expect(deps.releaseReadyApps).not.toHaveBeenCalled();
    });

    it('says nothing when nothing is due, and when Orbit cannot say', async () => {
        const none = withDeps({ apps: [] });
        await none.bridge.onEvent(invite());
        await none.bridge.onEvent(message('hi'));
        expect(said(none.client)).toEqual(['Hello Alice!']);
        const down = withDeps(null);
        down.deps.readyApps = vi.fn(async () => {
            throw new Error('down');
        });
        await down.bridge.onEvent(invite());
        await down.bridge.onEvent(message('hi'));
        expect(said(down.client)).toEqual(['Hello Alice!']);
    });

    it('gives the claim back when the note did not get out, so the next reply says it', async () => {
        const { bridge, client, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        await bridge.onEvent(invite());
        client.sendText.mockImplementation(async (_b: string, _r: string, words: string) => {
            if (words.includes('is ready')) throw new Error('no');
            return '$evt';
        });
        await bridge.onEvent(message('hi'));
        expect(deps.releaseReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['buffer']);
    });

    it('gives back the Apps past the five one reply says, and says the five', async () => {
        const rows = Array.from({ length: 7 }, (_, i) => ({ key: `app${i}`, name: `App ${i}` }));
        const { bridge, client, deps } = withDeps({ apps: rows });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(said(client).filter((words: string) => words.includes('is ready'))).toHaveLength(5);
        expect(deps.releaseReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['app5', 'app6']);
    });

    it('still says the five when giving back the rest fails', async () => {
        const rows = Array.from({ length: 6 }, (_, i) => ({ key: `app${i}`, name: `App ${i}` }));
        const { bridge, client, deps } = withDeps({ apps: rows });
        deps.releaseReadyApps = vi.fn(async () => {
            throw new Error('down');
        });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(said(client).filter((words: string) => words.includes('is ready'))).toHaveLength(5);
    });

    it('marks as told only the notes that went out', async () => {
        const { bridge, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }, { key: 'notion', name: 'Notion' }] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(deps.confirmReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['buffer', 'notion']);
        expect(deps.releaseReadyApps).not.toHaveBeenCalled();
    });

    it('gives back a note that was held back with no id, and does not mark it told', async () => {
        const { bridge, client, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }, { key: 'notion', name: 'Notion' }] });
        await bridge.onEvent(invite());
        client.sendText.mockImplementation(async (_b: string, _r: string, words: string) => (words.startsWith('Notion is ready') ? undefined : '$evt'));
        await bridge.onEvent(message('hi'));
        expect(deps.confirmReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['buffer']);
        expect(deps.releaseReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['notion']);
    });

    it('carries on when marking as told fails (the hold on Orbit runs out)', async () => {
        const { bridge, client, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        deps.confirmReadyApps = vi.fn(async () => {
            throw new Error('down');
        });
        await bridge.onEvent(invite());
        await expect(bridge.onEvent(message('hi'))).resolves.not.toThrow();
        expect(said(client)).toContain(appReadyLine({ key: 'buffer', name: 'Buffer' }));
        expect(deps.releaseReadyApps).not.toHaveBeenCalled();
    });

    it('asks nothing for a guest', async () => {
        const { bridge, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        deps.checkAccess.mockResolvedValue({ allowed: true, reason: null, user: { uuid: 'uuid-guest', name: 'G', isGuest: true } });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('hi'));
        expect(deps.readyApps).not.toHaveBeenCalled();
    });

    it('looks up what is ready only after the artifact cards of the answer have gone', async () => {
        const { bridge, client, deps } = withDeps({ apps: [{ key: 'buffer', name: 'Buffer' }] });
        const order: string[] = [];
        deps.readyApps = vi.fn(async () => (order.push('lookup'), { apps: [{ key: 'buffer', name: 'Buffer' }] }));
        client.sendMessage.mockImplementation(async () => (order.push('card'), '$card'));
        deps.reply.mockResolvedValue({ text: 'Done.', media: [], artifacts: [{ id: 'a1', title: 'Plan', kind: 'page' }] });
        await bridge.onEvent(invite());
        await bridge.onEvent(message('make it'));
        expect(order.indexOf('card')).toBeGreaterThanOrEqual(0);
        expect(order.indexOf('lookup')).toBeGreaterThan(order.lastIndexOf('card'));
    });

    it('stops sending when someone joins the chat between two notes, and gives the rest back', async () => {
        const { bridge, client, deps } = withDeps({
            apps: [
                { key: 'buffer', name: 'Buffer' },
                { key: 'notion', name: 'Notion' },
            ],
        });
        await bridge.onEvent(invite());
        client.sendText.mockImplementation(async (_b: string, _r: string, words: string) => {
            if (words.startsWith('Buffer is ready')) (bridge as any).roomMembers.get(ROOM)?.add('@intruder:matrix.test');
            return '$evt';
        });
        await bridge.onEvent(message('hi'));
        expect(said(client).filter((words: string) => words.includes('is ready'))).toEqual([appReadyLine({ key: 'buffer', name: 'Buffer' })]);
        expect(deps.confirmReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['buffer']);
        expect(deps.releaseReadyApps).toHaveBeenCalledWith(BRICK, 'uuid-alice', ['notion']);
    });
});
