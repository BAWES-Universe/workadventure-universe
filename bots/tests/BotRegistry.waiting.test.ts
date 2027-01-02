import { describe, expect, it, vi } from 'vitest';
import { BotRegistry } from '../server/BotRegistry';

/**
 * A small in-memory stand-in for the Redis commands the waiting-message store uses. `arrive` runs once, at the moment
 * a separate command could slip in between two of ours: before a set removal, or right after a script (which Redis runs
 * as one step).
 */
function fakeRedis(arrive: () => Promise<void>) {
    const hashes = new Map<string, Map<string, string>>();
    const sets = new Map<string, Set<string>>();
    const strings = new Map<string, string>();
    let arrived = false;
    const once = async () => {
        if (arrived) return;
        arrived = true;
        await arrive();
    };
    const hash = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
    const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key)!;
    const redis = {
        isOpen: true,
        /** When set, this many more transactions go through and the next one fails as if the connection dropped. */
        failExecAfter: undefined as number | undefined,
        hashes,
        sets,
        multi() {
            const ops: Array<() => unknown> = [];
            const chain = {
                hSet: (k: string, f: string, v: string) => (ops.push(() => (hash(k).set(f, v), 1)), chain),
                expire: () => (ops.push(() => 1), chain),
                sAdd: (k: string, m: string) => (ops.push(() => (set(k).add(m), 1)), chain),
                hGet: (k: string, f: string) => (ops.push(() => hash(k).get(f) ?? null), chain),
                hDel: (k: string, f: string) => (ops.push(() => (hash(k).delete(f) ? 1 : 0)), chain),
                del: (k: string) => (ops.push(() => (hashes.delete(k) ? 1 : 0)), chain),
                sRem: (k: string, m: string) => (ops.push(() => (set(k).delete(m) ? 1 : 0)), chain),
                exec: async () => {
                    if (redis.failExecAfter !== undefined && redis.failExecAfter-- <= 0) throw new Error('Connection lost');
                    return ops.map((op) => op());
                },
            };
            return chain;
        },
        hGet: async (k: string, f: string) => hash(k).get(f) ?? null,
        hGetAll: async (k: string) => Object.fromEntries(hash(k)),
        hKeys: async (k: string) => [...hash(k).keys()],
        hLen: async (k: string) => hash(k).size,
        exists: async (k: string) => (hash(k).size || strings.has(k) ? 1 : 0),
        sMembers: async (k: string) => [...set(k)],
        sIsMember: async (k: string, m: string) => set(k).has(m),
        sRem: async (k: string, m: string) => {
            await once();
            return set(k).delete(m) ? 1 : 0;
        },
        eval: async (script: string, opts: { keys: string[]; arguments: string[] }) => {
            const [hashKey, setKey] = opts.keys;
            if (script.includes('local function same')) {
                // The swap of a send's record in place of the records it was made from, in one step
                const [room, group, sender, bot, to, message, expectedParked, expectedWaiting] = opts.arguments;
                const parked = hash(opts.keys[0]);
                const waiting = hash(opts.keys[1]);
                const sameSend = (value?: string) => {
                    if (!value) return false;
                    const record = JSON.parse(value);
                    return record.content?.['universe.send_group'] === group && record.sender === sender;
                };
                if (expectedParked !== '' ? parked.get(room) !== expectedParked : sameSend(parked.get(room))) return 0;
                if (expectedWaiting !== '' ? waiting.get(room) !== expectedWaiting : sameSend(waiting.get(room))) return 0;
                if (expectedParked !== '') {
                    parked.delete(room);
                    if (parked.size === 0) set(opts.keys[2]).delete(bot);
                }
                if (expectedWaiting !== '') {
                    waiting.delete(room);
                    if (waiting.size === 0) set(opts.keys[3]).delete(bot);
                }
                (to === 'waiting' ? waiting : parked).set(room, message);
                set(to === 'waiting' ? opts.keys[3] : opts.keys[2]).add(bot);
                return 1;
            }
            if (script.includes('universe.send_group')) {
                // The take of one room's message by its send: as the script does it, in one step
                const [room, group, sender, bot, mark, dueAt] = opts.arguments;
                const value = hash(hashKey).get(room);
                if (!value) return false;
                const record = JSON.parse(value);
                if (record.content?.['universe.send_group'] !== group || record.sender !== sender) return false;
                if (dueAt !== '' && record.unsigned?.universe_parked_at > Number(dueAt)) return false;
                hash(hashKey).delete(room);
                if (hash(hashKey).size === 0) set(setKey).delete(bot);
                if (mark === '1') {
                    const ids = [record.event_id, ...(record.content['universe.earlier_files'] ?? []).map((file: { eventId?: string }) => file.eventId), ...(record.content['universe.send_seen'] ?? [])].filter(Boolean);
                    for (const id of ids) set(opts.keys[2]).add(id);
                }
                return value;
            }
            if (script.includes('HVALS')) {
                const all = [...hash(hashKey).values()];
                hashes.delete(hashKey);
                set(setKey).delete(opts.arguments[0]);
                await once();
                return all;
            }
            const dropped = hash(hashKey).size === 0 && set(setKey).delete(opts.arguments[0]) ? 1 : 0;
            await once();
            return dropped;
        },
    };
    return redis;
}

function registryWith(redis: unknown): BotRegistry {
    const registry = new BotRegistry('test');
    (registry as unknown as { redis: unknown }).redis = redis;
    return registry;
}

describe('BotRegistry waiting messages', () => {
    it('shows what is kept in a room without taking it', async () => {
        const registry = registryWith(fakeRedis(async () => undefined));
        await registry.rememberWaitingDm('b1', '!room1', 'kept');
        expect(await registry.peekWaitingDm('b1', '!room1')).toBe('kept');
        expect(await registry.peekWaitingDm('b1', '!room2')).toBeNull();
        expect(await registry.takeWaitingDms('b1')).toEqual(['kept']);
    });


    it('keeps a bot listed when a message for it arrives while its last one is taken', async () => {
        let registry: BotRegistry;
        const redis = fakeRedis(() => registry.rememberWaitingDm('b1', '!room2', 'newer'));
        registry = registryWith(redis);
        await registry.rememberWaitingDm('b1', '!room1', 'older');

        expect(await registry.takeWaitingDms('b1')).toEqual(['older']);

        expect(await registry.hasWaitingDms('b1')).toBe(true);
        expect(await registry.waitingDmBots()).toEqual(['b1']);
        expect(await registry.takeWaitingDms('b1')).toEqual(['newer']);
    });

    it('keeps a bot listed when a message for it arrives while its expired list entry is cleaned up', async () => {
        let registry: BotRegistry;
        const redis = fakeRedis(() => registry.rememberWaitingDm('b1', '!room1', 'new'));
        registry = registryWith(redis);
        redis.sets.set('bots:matrix:dm-waiting', new Set(['b1']));

        await registry.waitingDmBots();

        expect(await registry.hasWaitingDms('b1')).toBe(true);
        expect(await registry.takeWaitingDms('b1')).toEqual(['new']);
    });

    it('drops a bot from the list once nothing waits for it', async () => {
        const registry = registryWith(fakeRedis(async () => {}));
        await registry.rememberWaitingDm('b1', '!room1', 'hi');

        expect(await registry.takeWaitingDms('b1')).toEqual(['hi']);

        expect(await registry.hasWaitingDms('b1')).toBe(false);
        expect(await registry.waitingDmBots()).toEqual([]);
    });

    it('hands back every message it removes, even when the connection drops while taking them', async () => {
        const redis = fakeRedis(async () => {});
        const registry = registryWith(redis);
        await registry.rememberWaitingDm('b1', '!room1', 'first');
        await registry.rememberWaitingDm('b1', '!room2', 'second');
        redis.failExecAfter = 1;

        const taken = await registry.takeWaitingDms('b1').catch(() => [] as string[]);

        const stillWaiting = [...(redis.hashes.get('bots:matrix:dm-waiting:b1')?.values() ?? [])];
        expect([...taken, ...stillWaiting].sort()).toEqual(['first', 'second']);
    });

    it('throws when asked for a direct room while a store that was in use is down, and answers null when there never was one', async () => {
        const down = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(down, { redis: { isOpen: false }, sharedStoreSeen: true });
        await expect(down.getDmRoomOf('b1', '@a:x')).rejects.toThrow('The shared store is down');
        await expect(down.getDmRoomBot('!r:x')).rejects.toThrow('The shared store is down');

        const never = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(never, { redis: null, sharedStoreSeen: false });
        await expect(never.getDmRoomOf('b1', '@a:x')).resolves.toBeNull();
        await expect(never.getDmRoomBot('!r:x')).resolves.toBeNull();
    });

    it('says so when it cannot keep a direct room while a store that was in use is down, and does nothing when there never was one', async () => {
        const down = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(down, { redis: { isOpen: false }, sharedStoreSeen: true });
        await expect(down.rememberDmRoomOf('b1', '@a:x', '!r:x')).rejects.toThrow('The shared store is down');
        await expect(down.rememberDmRoom('!r:x', 'b1')).rejects.toThrow('The shared store is down');

        const never = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(never, { redis: null, sharedStoreSeen: false });
        await expect(never.rememberDmRoomOf('b1', '@a:x', '!r:x')).resolves.toBeUndefined();
        await expect(never.rememberDmRoom('!r:x', 'b1')).resolves.toBeUndefined();
    });
});

describe('while Redis reconnects (the connection is open but not ready)', () => {
    const registryWith = (redis: Record<string, unknown>) => {
        const registry = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(registry, { redis, sharedStoreSeen: true, serverId: 's1' });
        return registry;
    };

    it('counts as down: nothing is sent to a queue that waits for Redis, and a caller that must be certain is told', async () => {
        const hGet = vi.fn();
        const set = vi.fn();
        const registry = registryWith({ isOpen: true, isReady: false, hGet, set });
        expect(registry.hasSharedStore()).toBe(false);
        await expect(registry.getDmRoomOf('b1', '@a:x')).rejects.toThrow('The shared store is down');
        await expect(registry.claimDirectChat('b1', '@a:x', 1000)).rejects.toThrow('The shared store is down');
        // Not "unknown": a room nobody is in any more would have its waiting message thrown away
        await expect(registry.getDmRoomBot('!r:x')).rejects.toThrow('The shared store is down');
        expect(hGet).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
    });

    it('is used again as soon as it is ready', async () => {
        const hGet = vi.fn(async () => '!room:x');
        const registry = registryWith({ isOpen: true, isReady: true, hGet });
        expect(registry.hasSharedStore()).toBe(true);
        await expect(registry.getDmRoomOf('b1', '@a:x')).resolves.toBe('!room:x');
    });

    it('stops without waiting for a connection that is not ready: it is cut off, not asked to quit', async () => {
        const quit = vi.fn(() => new Promise<void>(() => undefined));
        const disconnect = vi.fn(async () => undefined);
        const registry = registryWith({ isOpen: true, isReady: false, quit, disconnect });
        await registry.disconnect();
        expect(quit).not.toHaveBeenCalled();
        expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it('cuts a connection off when it is ready but does not answer a quit', async () => {
        vi.useFakeTimers();
        try {
            const quit = vi.fn(() => new Promise<void>(() => undefined));
            const disconnect = vi.fn(async () => undefined);
            const registry = registryWith({ isOpen: true, isReady: true, quit, disconnect, hSet: vi.fn(), expire: vi.fn(), sMembers: vi.fn(async () => []), sRem: vi.fn(), del: vi.fn(), hGetAll: vi.fn(async () => ({})), multi: vi.fn() });
            const stopping = registry.disconnect().catch(() => undefined);
            await vi.advanceTimersByTimeAsync(10_000);
            await stopping;
            expect(disconnect).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('still closes the connection when Redis is ready but never answers the shutdown cleanup', async () => {
        vi.useFakeTimers();
        try {
            const silent = () => new Promise<never>(() => undefined);
            const quit = vi.fn(() => new Promise<void>(() => undefined));
            const disconnect = vi.fn(async () => undefined);
            const registry = registryWith({ isOpen: true, isReady: true, quit, disconnect, hSet: vi.fn(silent), keys: vi.fn(silent), get: vi.fn(silent), del: vi.fn(silent) });
            const stopping = registry.disconnect().catch(() => undefined);
            await vi.advanceTimersByTimeAsync(10_000);
            await stopping;
            // Neither cleanup call held it: the connection was reached, and cut off when it did not quit either
            expect(quit).toHaveBeenCalled();
            expect(disconnect).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('gives up hearing Brick changes when the first connect does not finish, and cuts that connection off', async () => {
        const listener = { isOpen: true, isReady: false, on: vi.fn(), connect: vi.fn(() => new Promise<void>(() => undefined)), subscribe: vi.fn(), quit: vi.fn(), disconnect: vi.fn(async () => undefined) };
        const registry = registryWith({ isOpen: true, isReady: true, duplicate: () => listener });
        Object.assign(registry, { brickListenerConnectMs: 20 });
        await expect(registry.onBrickChanged(() => undefined)).rejects.toThrow('in time');
        expect(listener.subscribe).not.toHaveBeenCalled();
        expect(listener.disconnect).toHaveBeenCalled();
        expect(listener.quit).not.toHaveBeenCalled();
        expect((registry as unknown as { brickListener: unknown }).brickListener).toBeNull();
    });

    it('gives up hearing Brick changes when the subscribe is never answered, cuts the connection off, and a second try starts a new listener', async () => {
        const make = () => ({ isOpen: true, isReady: true, on: vi.fn(), connect: vi.fn(async () => undefined), subscribe: vi.fn(() => new Promise<void>(() => undefined)), quit: vi.fn(), disconnect: vi.fn(async () => undefined) });
        const first = make();
        const second = make();
        const listeners = [first, second];
        const registry = registryWith({ isOpen: true, isReady: true, duplicate: () => listeners.shift() });
        Object.assign(registry, { brickListenerConnectMs: 20 });
        await expect(registry.onBrickChanged(() => undefined)).rejects.toThrow('in time');
        expect(first.disconnect).toHaveBeenCalled();
        expect(first.quit).not.toHaveBeenCalled();
        expect((registry as unknown as { brickListener: unknown }).brickListener).toBeNull();
        // The next try is not refused for a listener that is still set
        await expect(registry.onBrickChanged(() => undefined)).rejects.toThrow('in time');
        expect(second.connect).toHaveBeenCalled();
    });

    it('hears a Stop that reached another bot server, by the reply it names, also from a server with the same id (#2346)', async () => {
        const heard = new Map<string, (message: string) => void>();
        const listener = { on: vi.fn(), connect: vi.fn(async () => undefined), subscribe: vi.fn(async (channel: string, on: (message: string) => void) => void heard.set(channel, on)) };
        const publish = vi.fn(async () => 1);
        const registry = registryWith({ isOpen: true, isReady: true, publish, duplicate: () => listener });
        Object.assign(registry, { serverId: 'server-1', brickListenerConnectMs: 1000 });
        const stopped = vi.fn();
        await registry.onBrickChanged(() => undefined, stopped);
        await registry.tellReplyStopped('reply-a');
        const [channel, message] = publish.mock.calls[0] as unknown as [string, string];
        // Two processes share one server id during a deploy: the signal is not skipped for that
        heard.get(channel)!(message);
        expect(stopped).toHaveBeenCalledWith('reply-a');
        heard.get(channel)!('not json');
        heard.get(channel)!(JSON.stringify({ roomId: '!room' }));
        expect(stopped).toHaveBeenCalledTimes(1);
    });

    it('says so when it cannot forget the chat of a bot and a person while a store that was in use is down', async () => {
        const down = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(down, { redis: { isOpen: false }, sharedStoreSeen: true });
        await expect(down.forgetDmRoomOf('bot-1', '@a:x', '!r:x')).rejects.toThrow('The shared store is down');
        const never = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(never, { redis: null, sharedStoreSeen: false });
        await expect(never.forgetDmRoomOf('bot-1', '@a:x', '!r:x')).resolves.toBeUndefined();
    });

    it('says so when it cannot forget a direct room while a store that was in use is down, so a purge tries again, and does nothing when there never was one', async () => {
        const down = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(down, { redis: { isOpen: false }, sharedStoreSeen: true });
        await expect(down.forgetDmRoom('!r:x')).rejects.toThrow('The shared store is down');

        const never = Object.create(BotRegistry.prototype) as BotRegistry;
        Object.assign(never, { redis: null, sharedStoreSeen: false });
        await expect(never.forgetDmRoom('!r:x')).resolves.toBeUndefined();
    });

    describe('sends of several files parked for a bot that is awake (game #2166)', () => {
        const record = (group: string, sender = '@a:x') => JSON.stringify({ sender, content: { 'universe.send_group': group } });

        it('parks one message per room, in its own place apart from the resting bot\'s messages, and lists the bot', async () => {
            const redis = fakeRedis(async () => undefined);
            const registry = registryWith(redis);
            await registry.rememberWaitingDm('b1', '!r', 'resting message');
            await registry.parkSendDm('b1', '!r', record('g1'));
            await registry.parkSendDm('b1', '!r', record('g1'));
            expect(await registry.peekWaitingDm('b1', '!r')).toBe('resting message');
            expect(await registry.peekParkedDm('b1', '!r')).toBe(record('g1'));
            expect(await registry.parkedSends('b1')).toEqual([{ roomId: '!r', message: record('g1') }]);
            expect(await registry.parkedDmBots()).toEqual(['b1']);
            // A drain of the resting messages never touches what is parked
            expect(await registry.takeWaitingDms('b1')).toEqual(['resting message']);
            expect(await registry.peekParkedDm('b1', '!r')).toBe(record('g1'));
        });

        it('takes a message only when it is of the same send and from the same person, and only once', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            await registry.parkSendDm('b1', '!r', record('g1'));
            expect(await registry.takeSendDm('b1', '!r', 'g2', '@a:x', 'parked')).toBeNull();
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@b:x', 'parked')).toBeNull();
            expect(await registry.takeSendDm('b1', '!other', 'g1', '@a:x', 'parked')).toBeNull();
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked')).toBe(record('g1'));
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked')).toBeNull();
            // Taken, so the bot is no longer listed
            expect(await registry.parkedDmBots()).toEqual([]);
        });

        it('a send name longer than what is kept is the same send as its kept (cut) name, when it is taken', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            const long = `send-${'z'.repeat(150)}`;
            // A record keeps the name cut to 100 characters
            await registry.parkSendDm('b1', '!r', record(long.slice(0, 100)));
            expect(await registry.takeSendDm('b1', '!r', long, '@a:x', 'parked')).toBe(record(long.slice(0, 100)));
        });

        it('takes from the resting messages with the same step, and leaves the parked ones', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            await registry.rememberWaitingDm('b1', '!r', record('g1'));
            await registry.parkSendDm('b1', '!r', record('g1'));
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'waiting')).toBe(record('g1'));
            expect(await registry.peekWaitingDm('b1', '!r')).toBeNull();
            expect(await registry.peekParkedDm('b1', '!r')).toBe(record('g1'));
        });

        it('marks the send as answered, with the files answered, in the same step as the take, and only when something was taken', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            const withFiles = JSON.stringify({ event_id: '$last', sender: '@a:x', content: { 'universe.send_group': 'g1', 'universe.earlier_files': [{ eventId: '$first' }, { eventId: '$second' }] } });
            await registry.parkSendDm('b1', '!r', withFiles);
            expect(await registry.takeSendDm('b1', '!r', 'g2', '@a:x', 'parked', true)).toBeNull();
            expect(await registry.answeredFilesOfSend('b1', '!r', '@a:x', 'g2')).toEqual([]);
            expect(await registry.answeredFilesOfSend('b1', '!r', '@a:x', 'g1')).toEqual([]);
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked', true)).toBe(withFiles);
            expect((await registry.answeredFilesOfSend('b1', '!r', '@a:x', 'g1')).sort()).toEqual(['$first', '$last', '$second']);
        });

        it('a take that does not ask for the mark leaves the send unmarked', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            await registry.parkSendDm('b1', '!r', record('g1'));
            await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked');
            expect(await registry.answeredFilesOfSend('b1', '!r', '@a:x', 'g1')).toEqual([]);
        });

        it('notes an answered send for its own bot, chat and person only', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            await registry.parkSendDm('b1', '!r', JSON.stringify({ event_id: '$one', sender: '@a:x', content: { 'universe.send_group': 'g1' } }));
            await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked', true);
            expect(await registry.answeredFilesOfSend('b1', '!r', '@a:x', 'g1')).toEqual(['$one']);
            // Another chat, another person and another Brick with the same send name are not affected
            expect(await registry.answeredFilesOfSend('b1', '!other', '@a:x', 'g1')).toEqual([]);
            expect(await registry.answeredFilesOfSend('b1', '!r', '@b:x', 'g1')).toEqual([]);
            expect(await registry.answeredFilesOfSend('b2', '!r', '@a:x', 'g1')).toEqual([]);
        });

        it('a take for a wait that ran out takes the record that was due and older ones, not one a later file has replaced', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            const parkedAt = (at: number) => JSON.stringify({ event_id: '$x', sender: '@a:x', content: { 'universe.send_group': 'g1' }, unsigned: { universe_parked_at: at } });
            await registry.parkSendDm('b1', '!r', parkedAt(2000));
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked', true, 1000)).toBeNull();
            expect(await registry.peekParkedDm('b1', '!r')).toBe(parkedAt(2000));
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked', true, 2000)).toBe(parkedAt(2000));
            // An older copy of the same send is taken with the due one
            await registry.parkSendDm('b1', '!r', parkedAt(1500));
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked', true, 2000)).toBe(parkedAt(1500));
        });

        it('swaps a send in place of the records it was made from in one step, and refuses when one changed meanwhile', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            const a = record('g1');
            const b = JSON.stringify({ event_id: '$b', sender: '@a:x', content: { 'universe.send_group': 'g1' } });
            await registry.parkSendDm('b1', '!r', a);
            // Read as `a`, replaced by `b`: the swap goes through and `b` is all that is parked
            expect(await registry.swapSendDm('b1', '!r', 'g1', '@a:x', 'parked', b, a, '')).toBe(true);
            expect(await registry.peekParkedDm('b1', '!r')).toBe(b);
            // Someone else's file was written after this one read `a`: the swap refuses and nothing is overwritten
            expect(await registry.swapSendDm('b1', '!r', 'g1', '@a:x', 'parked', 'x', a, '')).toBe(false);
            expect(await registry.peekParkedDm('b1', '!r')).toBe(b);
            // Nothing was read, but a record of the send is there now: refused
            expect(await registry.swapSendDm('b1', '!r', 'g1', '@a:x', 'parked', 'x', '', '')).toBe(false);
            // A record of another send does not stop it
            expect(await registry.swapSendDm('b1', '!r', 'g2', '@a:x', 'parked', record('g2'), '', '')).toBe(true);
            // A record that waited for a resting Brick moves into parked with it
            await registry.rememberWaitingDm('b1', '!w', a);
            expect(await registry.swapSendDm('b1', '!w', 'g1', '@a:x', 'parked', b, '', a)).toBe(true);
            expect(await registry.peekWaitingDm('b1', '!w')).toBeNull();
            expect(await registry.peekParkedDm('b1', '!w')).toBe(b);
        });

        it('a purge is not done while the shared store, that was in use, is down', async () => {
            const redis = fakeRedis(async () => undefined);
            const registry = registryWith(redis);
            await registry.parkSendDm('b1', '!r', record('g1'));
            (registry as unknown as { sharedStoreSeen: boolean }).sharedStoreSeen = true;
            (registry as unknown as { redis: unknown }).redis = { ...redis, isOpen: false };
            await expect(registry.dropParkedDms('b1')).rejects.toThrow('down');
            // A deployment that never used the store has nothing to drop
            await expect(new BotRegistry('test').dropParkedDms('b1')).resolves.toBeUndefined();
        });

        it('drops everything parked for a bot', async () => {
            const registry = registryWith(fakeRedis(async () => undefined));
            await registry.parkSendDm('b1', '!r', record('g1'));
            await registry.dropParkedDms('b1');
            expect(await registry.peekParkedDm('b1', '!r')).toBeNull();
            expect(await registry.parkedDmBots()).toEqual([]);
        });

        it('says nothing is parked, and keeps nothing, while the shared store is down', async () => {
            const registry = new BotRegistry('test');
            await expect(registry.parkSendDm('b1', '!r', record('g1'))).rejects.toThrow();
            expect(await registry.peekParkedDm('b1', '!r')).toBeNull();
            expect(await registry.takeSendDm('b1', '!r', 'g1', '@a:x', 'parked')).toBeNull();
            expect(await registry.parkedSends('b1')).toEqual([]);
            expect(await registry.parkedDmBots()).toEqual([]);
        });
    });
});
