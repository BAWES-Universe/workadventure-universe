import { describe, expect, it, vi } from 'vitest';
import { RedisToolCallsSettingStore, TOOL_CALLS_OFF_KEY, type ToolCallsRedis } from '../server/ToolCallsSettingStore';

function fakeRedis(): ToolCallsRedis & { hash: Record<string, string> } {
    const hash: Record<string, string> = {};
    return {
        hash,
        hExists: vi.fn(async (_key: string, field: string) => field in hash),
        hSet: vi.fn(async (_key: string, field: string, value: string) => void (hash[field] = value)),
        hDel: vi.fn(async (_key: string, fields: string | string[]) => void [fields].flat().forEach((field) => delete hash[field])),
    };
}

describe('the bots that have "Show app use" off, in the shared store (game #2173)', () => {
    it('keeps an off, forgets it when the bot is on again, and says which bots were off', async () => {
        const redis = fakeRedis();
        const store = new RedisToolCallsSettingStore(() => redis);
        expect(await store.remember('brick', false)).toBe(true);
        expect(redis.hSet).toHaveBeenCalledWith(TOOL_CALLS_OFF_KEY, 'brick', expect.any(String));
        expect(await store.wasOff('brick')).toBe(true);
        expect(await store.wasOff('other')).toBe(false);
        // Only the one bot's field is asked for, never the whole hash
        expect(redis.hExists).toHaveBeenCalledWith(TOOL_CALLS_OFF_KEY, 'other');
        expect(await store.remember('brick', true)).toBe(true);
        expect(await store.wasOff('brick')).toBe(false);
    });
    it('says it was not kept, and not known, when the store is down or fails', async () => {
        expect(await new RedisToolCallsSettingStore(() => null).remember('brick', false)).toBe(false);
        expect(await new RedisToolCallsSettingStore(() => null).wasOff('brick')).toBeUndefined();
        const broken = { ...fakeRedis(), hExists: vi.fn().mockRejectedValue(new Error('down')), hSet: vi.fn().mockRejectedValue(new Error('down')) };
        const store = new RedisToolCallsSettingStore(() => broken);
        expect(await store.remember('brick', false)).toBe(false);
        expect(await store.wasOff('brick')).toBeUndefined();
    });
    it('does not wait for a store that is up but does not answer', async () => {
        vi.useFakeTimers();
        const hanging = { ...fakeRedis(), hExists: vi.fn(() => new Promise<boolean>(() => {})), hSet: vi.fn(() => new Promise<unknown>(() => {})) };
        const store = new RedisToolCallsSettingStore(() => hanging, 1000);
        const known = store.wasOff('brick');
        const kept = store.remember('brick', false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await known).toBeUndefined();
        expect(await kept).toBe(false);
        vi.useRealTimers();
    });
});
