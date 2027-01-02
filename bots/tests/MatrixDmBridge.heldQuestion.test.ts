/**
 * The fixed answer to "why didn't it run?" in a Brick's direct chat (review rounds on game #2343). Each test fails without the fix it names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

const config = { homeserverUrl: 'http://hs', domain: 'matrix.test', asToken: 'as-secret', hsToken: 'hs-secret' };
const BOT = '0b7c1d2e-1111-4222-8333-944455556666';
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = '@alice:matrix.test';
const BOB = '@bob:matrix.test';
const ROOM = '!dm:matrix.test';

const invite = (): MatrixEvent => ({
    type: 'm.room.member',
    room_id: ROOM,
    sender: ALICE,
    event_id: '$invite',
    state_key: BOT_USER,
    content: { membership: 'invite', is_direct: true },
});
const message = (body: string): MatrixEvent => ({
    type: 'm.room.message',
    room_id: ROOM,
    sender: ALICE,
    event_id: `$m${Math.random()}`,
    content: { msgtype: 'm.text', body },
});

describe('why a check did not run, asked in a Brick’s direct chat', () => {
    let client: any;
    let deps: any;
    let bridge: MatrixDmBridge;

    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const rooms = new Map<string, string>();
        const roomsOf = new Map<string, string>();
        client = {
            ensureRegistered: vi.fn(async () => undefined),
            setDisplayName: vi.fn(async () => undefined),
            getDisplayName: vi.fn(async (): Promise<string | null> => 'Nora'),
            joinRoom: vi.fn(async () => undefined),
            leaveRoom: vi.fn(async () => undefined),
            sendText: vi.fn(async () => '$words'),
            sendMessage: vi.fn(async () => '$held'),
            setTyping: vi.fn(async () => undefined),
            getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
            getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
        };
        deps = {
            getBotConfig: vi.fn(
                async () => ({ botId: BOT, name: 'Nora', enabled: true, aiProviderRef: 'p', brick: { ownerId: 'owner', isDefault: false } } as never)
            ),
            checkAccess: vi.fn(async () => ({ allowed: true, reason: null, user: { uuid: 'uuid-alice', name: 'Alice', isGuest: false } })),
            reply: vi.fn(async () => ({ text: 'Hello Alice!', media: [] })),
            heldQuestion: vi.fn(async () => undefined),
            rooms: {
                rememberDmRoom: vi.fn(async (r: string, b: string) => void rooms.set(r, b)),
                getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
                forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
                rememberDmRoomOf: vi.fn(async (b: string, u: string, r: string) => void roomsOf.set(`${b}|${u}`, r)),
                getDmRoomOf: vi.fn(async (b: string, u: string) => roomsOf.get(`${b}|${u}`) ?? null),
                forgetDmRoomOf: vi.fn(
                    async (b: string, u: string, r?: string) =>
                        void (r === undefined || roomsOf.get(`${b}|${u}`) === r ? roomsOf.delete(`${b}|${u}`) : undefined)
                ),
            },
        };
        bridge = new MatrixDmBridge(config, client as never, deps);
    });
    afterEach(() => vi.restoreAllMocks());

    const someoneJoinsUnseen = () => {
        client.getJoinedMembers = vi.fn(async () => [ALICE, BOT_USER, BOB]);
    };

    it('keeps the proof that a held question was answered (finding 1)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.');
        bridge = new MatrixDmBridge(config, client as never, deps);
        const hooks = { paid: vi.fn(async () => undefined), answered: vi.fn(async () => undefined), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'), hooks);
        expect(client.sendMessage).toHaveBeenCalledTimes(1);
        expect(deps.reply).not.toHaveBeenCalled();
        expect(hooks.answered).toHaveBeenCalledWith('$held');
    });

    it('proves nothing when the held answer was never sent (finding 1)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI.');
        client.sendMessage = vi.fn(async () => undefined);
        bridge = new MatrixDmBridge(config, client as never, deps);
        const hooks = { paid: vi.fn(async () => undefined), answered: vi.fn(async () => undefined), durable: true };
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'), hooks);
        expect(hooks.answered).not.toHaveBeenCalled();
    });

    it('does not say the usage or the next time into a room someone has just joined (architecture A)', async () => {
        deps.heldQuestion = vi.fn(async () => {
            someoneJoinsUnseen();
            return 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.';
        });
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        const sent = [...client.sendMessage.mock.calls, ...client.sendText.mock.calls].map((call: unknown[]) => JSON.stringify(call[2]));
        expect(sent.join('\n')).not.toContain('share of Universe AI');
    });

    it('still gives the ordinary answer when the room changes during the held-check lookup (architecture 3)', async () => {
        deps.heldQuestion = vi.fn(async () => {
            // A join reaches the bridge while Orbit is being asked
            (bridge as unknown as { roomMembers: Map<string, Set<string>> }).roomMembers.get(ROOM)?.add(BOB);
            return 'My checks used up their share of Universe AI. I’ll try again at 5:49 PM.';
        });
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        const sent = [...client.sendMessage.mock.calls, ...client.sendText.mock.calls].map((call: unknown[]) => JSON.stringify(call[2]));
        expect(sent.join('\n')).not.toContain('share of Universe AI');
        expect(deps.reply).toHaveBeenCalledTimes(1);
    });

    it('hands a held question and the answer that went to the chat’s memory (round 6)', async () => {
        deps.heldQuestion = vi.fn(async () => 'My checks used up their share of Universe AI.');
        deps.keepExchange = vi.fn();
        bridge = new MatrixDmBridge(config, client as never, deps);
        await bridge.onEvent(invite());
        await bridge.onEvent(message('why didn’t it run?'));
        expect(deps.keepExchange).toHaveBeenCalledWith(BOT, expect.objectContaining({ matrixUserId: ALICE }), 'why didn’t it run?', 'My checks used up their share of Universe AI.');
        // An answer that never went is not something they were told
        deps.keepExchange.mockClear();
        client.sendMessage.mockResolvedValue(undefined);
        await bridge.onEvent(message('why didn’t it run?'));
        expect(deps.keepExchange).not.toHaveBeenCalled();
    });
});
