import { describe, expect, it, vi } from 'vitest';
import { BRICK_HELLO } from '../matrix/BrickOpening';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

const bot = '@bot_berry:matrix.test',
    alice = '@alice:matrix.test',
    roomId = '!direct:matrix.test';
const words = 'I can look through your recipes. Tap Start and I’ll begin.';
const person = { name: 'Alice', uuid: 'one', matrixUserId: alice, isGuest: false };
const config = {
    botId: 'berry',
    enabled: true,
    name: 'Berry',
    brick: { ownerId: 'alice-id', ownerUuid: 'one', isDefault: true },
    aiProviderRef: 'test',
    roomUrl: '',
};

// One room of events, with each send held until the test lets it through
function sharedRoom() {
    const events: MatrixEvent[] = [];
    const gates = new Map<string, () => void>();
    let count = 0;
    const client = {
        getJoinedMembers: vi.fn().mockResolvedValue([bot, alice]),
        getRecentMessages: vi.fn(async (_user: string, _room: string, limit: number, filter?: { types?: string[]; senders?: string[] }) =>
            events
                .filter((event) => !filter?.types || filter.types.includes(event.type))
                .filter((event) => !filter?.senders || filter.senders.includes(event.sender))
                .slice(-limit)
        ),
        getOldestMessages: vi.fn(async (_user: string, _room: string, limit: number, filter?: { types?: string[]; senders?: string[]; not_senders?: string[] }) =>
            events
                .filter((event) => !filter?.types || filter.types.includes(event.type))
                .filter((event) => !filter?.senders || filter.senders.includes(event.sender))
                .filter((event) => !filter?.not_senders?.includes(event.sender))
                .slice(0, limit)
        ),
        sendMessage: vi.fn(async (_user: string, _room: string, content: Record<string, unknown>, txn: string) => {
            const kind = txn.startsWith('brick-hello:') ? 'hello' : 'carried';
            await new Promise<void>((resolve) => {
                gates.set(kind, resolve);
            });
            const event: MatrixEvent = { type: 'm.room.message', event_id: `$${kind}-${count++}`, room_id: roomId, sender: bot, content };
            events.push(event);
            return event.event_id;
        }),
        redactEvent: vi.fn(async (_user: string, _room: string, eventId: string) => {
            const event = events.find((one) => one.event_id === eventId);
            if (event) event.content = {};
        }),
    };
    const deps = {
        reply: vi.fn(),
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
    const save = () => bridge.saveBrickHello('berry', alice, roomId, words, 'one');
    const carry = () => bridge.carryGuestChat('berry', alice, 'guest-one', [{ from: 'guest', text: 'Hello?', at: 1 }]);
    const release = (kind: 'hello' | 'carried') => gates.get(kind)?.();
    const bothWaiting = () => gates.has('hello') && gates.has('carried');
    return { events, client, save, carry, release, bothWaiting };
}
const visible = (events: MatrixEvent[]) => events.filter((event) => Object.keys(event.content).length > 0);

describe('a saved greeting and a carried guest chat reaching one empty room at the same moment', () => {
    it('the greeting committing first: the carried chat takes it back', async () => {
        const { events, client, save, carry, release, bothWaiting } = sharedRoom();
        const hello = save();
        const carried = carry();
        await vi.waitFor(() => expect(bothWaiting()).toBe(true));
        release('hello');
        expect(await hello).toBe('saved');
        release('carried');
        expect(await carried).toBe('sent');
        expect(visible(events)).toHaveLength(1);
        expect(visible(events)[0].content.body).toContain('Hello?');
        expect(visible(events)[0].content[BRICK_HELLO]).toBeUndefined();
        expect(client.redactEvent).toHaveBeenCalledTimes(1);
    });

    it('the carried chat committing first: the late greeting takes itself back', async () => {
        const { events, save, carry, release, bothWaiting } = sharedRoom();
        const hello = save();
        const carried = carry();
        await vi.waitFor(() => expect(bothWaiting()).toBe(true));
        release('carried');
        expect(await carried).toBe('sent');
        release('hello');
        expect(await hello).toBe('existing');
        expect(visible(events)).toHaveLength(1);
        expect(visible(events)[0].content.body).toContain('Hello?');
    });
});
