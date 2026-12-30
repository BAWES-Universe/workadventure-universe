import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from 'redis';
import { BotRegistry } from '../server/BotRegistry';
import { AppUseOutbox } from '../server/AppUseOutbox';

vi.mock('redis', () => ({ createClient: vi.fn() }));

const ids = ['bot', 'server', 'call'] as const;
const attempt = [...ids, '00000000-0000-4000-8000-000000000001'] as const;

function setup(db = 3) {
    const redis = Object.assign(new EventEmitter(), {
        isOpen: false, isReady: false,
        select: vi.fn().mockResolvedValue(undefined),
        eval: vi.fn().mockResolvedValue(1),
        hScan: vi.fn().mockResolvedValue({ cursor: 0, tuples: [{ field: JSON.stringify(ids), value: 'ok' }] }),
        connect: async () => {
            redis.isOpen = true;
            redis.emit('connect');
            redis.isReady = true;
            redis.emit('ready');
        },
        drop: () => {
            redis.isReady = false;
            redis.emit('reconnecting');
        },
    });
    vi.mocked(createClient).mockReturnValue(redis as never);
    const registry = new BotRegistry('test', { db });
    const send = vi.fn().mockResolvedValue(true);
    const queue = new AppUseOutbox(() => registry.appReceiptClient(), send);
    return { redis, registry, queue, send };
}

describe('App receipts use only the selected Redis database', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('keeps admission and replay paused during SELECT and after rejection without blocking startup or shared reports', async () => {
        const { redis, registry, queue, send } = setup();
        let reject!: (error: Error) => void;
        redis.select.mockReturnValueOnce(new Promise<void>((_, no) => { reject = no; }));
        await registry.connect();
        expect(redis.select).toHaveBeenCalledWith(3);
        expect(registry.appReceiptClient()).toBeNull();
        expect(await queue.settle.prepare!(...attempt)).toBe(false);
        await queue.resume();
        reject(new Error('selection denied'));
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.settle.available!()).toBe(false);
        expect(await queue.settle.prepare!(...attempt)).toBe(false);
        await queue.resume();
        expect(redis.eval).not.toHaveBeenCalled();
        expect(redis.hScan).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(await queue.settle(...ids, 'done')).toBe(true);
        expect(send).toHaveBeenCalledWith(...ids, 'done');
    });

    it('ignores a stale selection after a failed reconnect and recovers only after a fresh selection', async () => {
        const { redis, registry, queue, send } = setup(0);
        let finish!: () => void;
        redis.select.mockReturnValueOnce(new Promise<void>((yes) => { finish = yes; }))
            .mockRejectedValueOnce(new Error('selection denied'));
        await registry.connect();
        redis.drop();
        await redis.connect();
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(registry.appReceiptClient()).toBeNull();
        await queue.resume();
        expect(redis.hScan).not.toHaveBeenCalled();
        redis.drop();
        await redis.connect();
        expect(redis.select.mock.calls).toEqual([[0], [0], [0]]);
        expect(await queue.settle.prepare!(...attempt)).toBe(true);
        await queue.resume();
        expect(send).toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'ok' });
    });

    it('invalidates cached commands and cursors across reconnects even when the new selection succeeds', async () => {
        const { redis, registry } = setup();
        await registry.connect();
        const old = registry.appReceiptClient()!;
        const row = { field: 'receipt', value: 'ok' };
        redis.hScan.mockResolvedValueOnce({ cursor: 7, tuples: [row] });
        const scan = old.hScanIterator('receipts', { COUNT: 10 })[Symbol.asyncIterator]();
        expect(await scan.next()).toEqual({ done: false, value: row });
        redis.drop();
        expect(registry.appReceiptClient()).toBeNull();
        redis.select.mockRejectedValueOnce(new Error('selection denied'));
        await redis.connect();
        expect(registry.appReceiptClient()).toBeNull();
        await expect(old.eval('test', { keys: [], arguments: [] })).rejects.toThrow('unavailable');
        redis.drop();
        await redis.connect();
        expect(registry.appReceiptClient()).not.toBeNull();
        await expect(scan.next()).rejects.toThrow('unavailable');
        expect(redis.hScan).toHaveBeenCalledTimes(1);
        expect(redis.eval).not.toHaveBeenCalled();
    });

    it('never treats an invalid database number as a successful selection', async () => {
        const { redis, registry } = setup(Number.NaN);
        await registry.connect();
        expect(redis.select).not.toHaveBeenCalled();
        expect(registry.appReceiptClient()).toBeNull();
    });
});
