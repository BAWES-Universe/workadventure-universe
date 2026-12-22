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
});
