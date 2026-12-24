/**
 * Stop (#2346): the person's tap reaches the reply being made for them as the event arrives, never anyone else's, and a
 * stopped reply says nothing more and is not asked again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { MatrixDmBridge, STOP_EVENT } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';
const BRICK_USER = `@bot_${BRICK}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

function makeBridge(reply: (...args: any[]) => Promise<any>) {
    const rooms = new Map<string, string>();
    const client: any = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
        getDisplayName: vi.fn(async () => 'Brick'),
        joinRoom: vi.fn(async () => undefined),
        leaveRoom: vi.fn(async () => undefined),
        sendText: vi.fn(async () => '$evt'),
        sendMessage: vi.fn(async () => '$evt'),
        setTyping: vi.fn(async () => undefined),
        getJoinedMembers: vi.fn(async () => [ALICE, BRICK_USER]),
        getRecentMessages: vi.fn(async () => []),
    };
    const deps: any = {
        getBotConfig: vi.fn(async () => ({ botId: BRICK, name: 'Brick', enabled: true, aiProviderRef: 'universe-ai', roomUrl: '' })),
        checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
        reply: vi.fn(reply),
        rooms: {
            rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
            getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
            forgetDmRoom: vi.fn(async () => undefined),
            rememberDmRoomOf: vi.fn(async () => undefined),
            getDmRoomOf: vi.fn(async () => null),
            forgetDmRoomOf: vi.fn(async () => undefined),
        },
    };
    const bridge = new MatrixDmBridge({ homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as', hsToken: 'hs' }, client, deps);
    return { bridge, client, deps };
}

const invite: MatrixEvent = { type: 'm.room.member', room_id: ROOM, sender: ALICE, event_id: '$i', state_key: BRICK_USER, content: { membership: 'invite', is_direct: true } };
const ask: MatrixEvent = { type: 'm.room.message', room_id: ROOM, sender: ALICE, event_id: '$m', content: { msgtype: 'm.text', body: 'make me a game' } };
const stop = (sender: string, id = '$s'): MatrixEvent => ({ type: STOP_EVENT, room_id: ROOM, sender, event_id: id, content: {} });

describe('Stop in a chat with a Brick', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    const started = async () => {
        let signal!: AbortSignal;
        let release!: (value: unknown) => void;
        const made = makeBridge(async (_b, _p, _t, _a, hooks: any) => {
            signal = hooks.signal;
            return new Promise((resolve) => (release = resolve));
        });
        await made.bridge.onEvent(invite);
        made.client.sendText.mockClear();
        const done = made.bridge.onEvent(ask);
        await vi.waitFor(() => expect(made.deps.reply).toHaveBeenCalled());
        return { ...made, done, signal: () => signal, release: (value: unknown) => release(value) };
    };

    it('stops the asker\'s reply at once, and sends nothing for it', async () => {
        const run = await started();

        run.bridge.seen(stop(BOB));
        expect(run.signal().aborted).toBe(false);
        run.bridge.seen(stop(ALICE));
        expect(run.signal().aborted).toBe(true);

        run.release({ text: '', media: [], stopped: true });
        await run.done;
        expect(run.client.sendText).not.toHaveBeenCalled();
        expect(run.client.sendMessage).not.toHaveBeenCalled();

        // in its turn the event itself is nothing: not a message, not asked of the Brick
        await run.bridge.onEvent(stop(ALICE, '$s2'));
        expect(run.deps.reply).toHaveBeenCalledTimes(1);
    });

    it('reaches the reply when the Stop arrives at another bot server', async () => {
        const run = await started();
        const other = makeBridge(async () => ({ text: '', media: [] }));
        (other.deps as any).rooms.tellReplyStopped = vi.fn(async (roomId: string, sender: string) => void run.bridge.stopReply(roomId, sender));

        other.bridge.seen(stop(ALICE));
        expect(run.signal().aborted).toBe(true);
        run.release({ text: '', media: [], stopped: true });
        await run.done;
    });

    it('does nothing once the reply is over', async () => {
        const run = await started();
        run.release({ text: 'Done.', media: [] });
        await run.done;
        run.bridge.seen(stop(ALICE));
        expect(run.signal().aborted).toBe(false);
    });
});
