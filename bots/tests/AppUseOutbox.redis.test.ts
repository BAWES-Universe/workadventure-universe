import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { expect, it, vi } from 'vitest';
import { AppUseOutbox, type AppReceiptRedis } from '../server/AppUseOutbox';

const url = process.env.BOTS_TEST_REDIS_URL;
const redisTest = it.runIf(!!url || process.env.BOTS_REQUIRE_REDIS === '1');

async function isolatedStore() {
    if (!url) throw new Error('BOTS_TEST_REDIS_URL required');
    const client = createClient({ url, socket: { reconnectStrategy: false } });
    client.on('error', () => undefined);
    await client.connect();
    // Confine both the scripts and the scan to this test's own hash.
    const key = 'test:app-receipts:' + randomUUID();
    const store: AppReceiptRedis = {
        eval: (script, options) => client.eval(script, { ...options, keys: [key] }),
        hScanIterator: (_key, options) => client.hScanIterator(key, options),
    };
    return {
        store, client, key,
        close: async () => {
            try {
                await client.del(key);
            } finally {
                await client.quit();
            }
        },
    };
}

redisTest('recovers an unacknowledged App receipt using Redis after a restart', async () => {
    const { store, client, key, close } = await isolatedStore();
    const ids = ['bot', 'server', randomUUID()] as const;
    const field = JSON.stringify(ids);
    try {
        const confirmed = { ownUse: true, outcome: 'ok' } as const;
        const first = new AppUseOutbox(() => store, async () => false);
        await first.settle(...ids, { ownUse: true, outcome: 'unknown' });
        await first.settle(...ids, confirmed);
        await first.settle(...ids, { ownUse: true, outcome: 'unknown' });
        expect(await client.hGet(key, field)).toBe('ok');

        const acknowledge = vi.fn().mockResolvedValue(true);
        const restarted = new AppUseOutbox(() => store, acknowledge);
        await restarted.resume();
        await restarted.resume();
        expect(acknowledge).toHaveBeenCalledTimes(1);
        expect(acknowledge).toHaveBeenCalledWith(...ids, confirmed);
        expect(await client.hLen(key)).toBe(0);
    } finally {
        await close();
    }
});

redisTest('atomically replaces one live intent with a recoverable dispatch and protects a later confirmed outcome', async () => {
    const { store, client, key, close } = await isolatedStore();
    try {
        const ids = ['bot', 'server', randomUUID()] as const;
        const attempt = [...ids, randomUUID()] as const;
        const second = [...ids, randomUUID()] as const;
        const send = vi.fn().mockResolvedValue(false);
        const first = new AppUseOutbox(() => store, send);
        const other = new AppUseOutbox(() => store, send);
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        expect(await other.settle.prepare!(...attempt)).toBe(false);
        expect(await other.settle.prepare!(...second)).toBe(true);
        await other.resume();
        expect(send).not.toHaveBeenCalled();
        const dispatches = await Promise.all([first.settle.dispatch!(...attempt), other.settle.dispatch!(...attempt)]);
        expect(dispatches.sort()).toEqual([false, true]);
        await other.settle.cancel!(...attempt);
        expect(await client.hLen(key)).toBe(2);
        expect(await client.hGet(key, JSON.stringify(ids))).toBe('unknown');
        await other.resume();
        expect(send).toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'unknown' });
        await first.settle(...ids, { ownUse: true, outcome: 'ok' });
        expect(await client.hGet(key, JSON.stringify(second))).toMatch(/^prepared:\d+$/);
        expect(await other.settle.dispatch!(...second)).toBe(false);
        expect(await client.hGet(key, JSON.stringify(ids))).toBe('ok');
    } finally {
        await close();
    }
});

redisTest('recovers only the expired authorization and keeps withdrawals across restart until acknowledged', async () => {
    const { store, client, key, close } = await isolatedStore();
    try {
        const ids = ['bot', 'server', randomUUID()] as const;
        const attemptId = randomUUID();
        const attempt = [...ids, attemptId] as const;
        const field = JSON.stringify(attempt);
        const second = [...ids, randomUUID()] as const;
        const send = vi.fn().mockResolvedValue(false);
        const first = new AppUseOutbox(() => store, send);
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        expect(await first.settle.prepare!(...second)).toBe(true);
        expect(await client.hGet(key, field)).toMatch(/^prepared:\d+$/);
        // Simulate the elapsed grant window without waiting on the CI runner's clock.
        await client.hSet(key, field, 'prepared:1');
        const restarted = new AppUseOutbox(() => store, send);
        const [dispatched] = await Promise.all([first.settle.dispatch!(...attempt), restarted.resume()]);
        expect(dispatched).toBe(false);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'failed', attemptId });
        await first.settle.cancel!(...attempt);
        expect(await client.hGet(key, field)).toBe('failed');
        await first.settle.cancel!(...second);
        expect(await client.hLen(key)).toBe(1);
        send.mockResolvedValue(true);
        await new AppUseOutbox(() => store, send).resume();
        expect(await client.hLen(key)).toBe(0);
        const immediate = randomUUID();
        expect(await first.settle.prepare!(...ids, immediate)).toBe(true);
        expect(await first.settle(...ids, { ownUse: true, outcome: 'failed', attemptId: immediate })).toBe(true);
        expect(await client.hLen(key)).toBe(0);
    } finally {
        await close();
    }
});

redisTest('refuses a new authorization while a receipt for the same call is still pending, and takes a leftover unknown of a withdrawn attempt', async () => {
    const { store, client, key, close } = await isolatedStore();
    try {
        const ids = ['bot', 'server', randomUUID()] as const;
        const first = [...ids, randomUUID()] as const;
        const second = [...ids, randomUUID()] as const;
        const send = vi.fn().mockResolvedValue(false);
        const outbox = new AppUseOutbox(() => store, send);
        // A receipt for the call is waiting: the Lua guard (not a fake) refuses another attempt for the same call
        expect(await outbox.settle.prepare!(...first)).toBe(true);
        expect(await outbox.settle.dispatch!(...first)).toBe(true);
        expect(await client.hGet(key, JSON.stringify(ids))).toBe('unknown');
        expect(await outbox.settle.prepare!(...second)).toBe(false);
        expect(await client.hExists(key, JSON.stringify(second))).toBe(false);
        // The dispatch of this attempt answered late, so the caller withdrew it: the leftover `unknown` goes with the withdrawal
        await outbox.settle(...ids, { ownUse: true, outcome: 'failed', attemptId: first[3] });
        expect(await client.hGet(key, JSON.stringify(ids))).toBeNull();
        expect(await client.hGet(key, JSON.stringify(first))).toBe('failed');
        send.mockResolvedValue(true);
        await new AppUseOutbox(() => store, send).resume();
        expect(send).not.toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'unknown' });
        expect(send).toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'failed', attemptId: first[3] });
        // A confirmed result of the call is never taken away by a withdrawal
        const done = ['bot', 'server', randomUUID()] as const;
        expect(await outbox.settle.prepare!(...done, randomUUID())).toBe(true);
        await client.hSet(key, JSON.stringify(done), 'ok');
        await outbox.settle(...done, { ownUse: true, outcome: 'failed', attemptId: randomUUID() });
        expect(await client.hGet(key, JSON.stringify(done))).toBe('ok');
    } finally {
        await close();
    }
});
