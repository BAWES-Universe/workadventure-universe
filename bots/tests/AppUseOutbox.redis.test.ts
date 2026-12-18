import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { expect, it, vi } from 'vitest';
import { AppUseOutbox, type AppReceiptRedis } from '../server/AppUseOutbox';

const url = process.env.BOTS_TEST_REDIS_URL;

it.runIf(!!url || process.env.BOTS_REQUIRE_REDIS === '1')('recovers an unacknowledged App receipt using Redis after a restart', async () => {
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
        await client.del(key);
        await client.quit();
    }
});
