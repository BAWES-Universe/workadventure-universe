/** Where a part of a carried guest chat goes is only ever added to: the first chat claimed stays, and "written" is never taken away. */
import { describe, expect, it } from 'vitest';
import { BotRegistry } from '../server/BotRegistry';

function fakeRedis() {
    const hashes = new Map<string, Map<string, string>>();
    const at = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
    const lasting = new Map<string, number>();
    return {
        isOpen: true,
        lasting,
        hSetNX: async (key: string, field: string, value: string) => (at(key).has(field) ? false : (at(key).set(field, value), true)),
        hSet: async (key: string, field: string, value: string) => void at(key).set(field, value),
        hGet: async (key: string, field: string) => at(key).get(field),
        hGetAll: async (key: string) => Object.fromEntries(at(key)),
        pExpire: async (key: string, ms: number) => void lasting.set(key, ms),
        // What the two scripts do (claim and release), each in one step as Redis runs a script
        eval: async (script: string, { keys: [key], arguments: args }: { keys: string[]; arguments: string[] }) => {
            const hash = at(key);
            if (script.includes('HSETNX')) {
                if (!hash.has('room')) hash.set('room', args[0]);
                if (hash.get('room') === args[0]) hash.set('open', String(Number(hash.get('open') ?? 0) + 1));
                if (hash.get('room') === args[0]) hash.set('at', args[2]);
                lasting.set(key, Number(args[1]));
                return hash.get('room');
            }
            if (script.includes("'at'")) {
                if (hash.get('at') !== args[0] || hash.has('written')) return 0;
                hashes.delete(key);
                return 1;
            }
            hash.set('open', String(Number(hash.get('open') ?? 0) - 1));
            if (Number(hash.get('open')) <= 0 && !hash.has('written')) hashes.delete(key);
            return 0;
        },
    };
}

const registryWith = (redis: unknown): BotRegistry => Object.assign(new BotRegistry('test'), { redis }) as BotRegistry;

describe('where a part of a carried guest chat goes', () => {
    it('keeps the first chat claimed and the written mark, whichever server asks later', async () => {
        const redis = fakeRedis();
        const one = registryWith(redis);
        const two = registryWith(redis);
        expect(await one.getCarriedIn('k')).toBeNull();
        expect(await one.claimCarry('k', '!first:x')).toBe('!first:x');
        expect(await two.claimCarry('k', '!second:x')).toBe('!first:x');
        expect(await two.getCarriedIn('k')).toEqual({ roomId: '!first:x', written: false });
        await one.markCarried('k');
        expect(await two.claimCarry('k', '!second:x')).toBe('!first:x');
        expect(await two.getCarriedIn('k')).toEqual({ roomId: '!first:x', written: true });
        // Longer than a device keeps an unacknowledged chat around
        expect([...redis.lasting.values()]).toEqual([365 * 24 * 60 * 60 * 1000]);
    });

    it.each([
        ['the shared store', () => fakeRedis()],
        ['no shared store', () => undefined],
    ])('expires only an old, unwritten claim that no send has renewed, with %s', async (_name, store) => {
        const registry = registryWith(store());
        await registry.claimCarry('k', '!first:x');
        expect(await registry.staleCarry('k', 60_000)).toBeNull();
        const claimedAt = (await registry.staleCarry('k', 0))!;
        expect(await registry.expireCarry('k', claimedAt - 1)).toBe(false);
        expect(await registry.expireCarry('k', claimedAt)).toBe(true);
        expect(await registry.getCarriedIn('k')).toBeNull();
        await registry.claimCarry('k', '!second:x');
        await registry.markCarried('k');
        expect(await registry.staleCarry('k', 0)).toBeNull();
    });

    it.each([
        ['the shared store', () => fakeRedis()],
        ['no shared store', () => undefined],
    ])('drops a claim only when every send made under it was certainly not taken, with %s', async (_name, store) => {
        const registry = registryWith(store());
        await registry.claimCarry('k', '!first:x');
        await registry.claimCarry('k', '!first:x');
        // Another chat is told where the part is, and nothing is counted for it
        expect(await registry.claimCarry('k', '!second:x')).toBe('!first:x');
        await registry.releaseCarry('k');
        expect(await registry.getCarriedIn('k')).toEqual({ roomId: '!first:x', written: false });
        await registry.releaseCarry('k');
        expect(await registry.getCarriedIn('k')).toBeNull();
        expect(await registry.claimCarry('k', '!second:x')).toBe('!second:x');
        await registry.markCarried('k');
        await registry.releaseCarry('k');
        expect(await registry.getCarriedIn('k')).toEqual({ roomId: '!second:x', written: true });
    });
});
