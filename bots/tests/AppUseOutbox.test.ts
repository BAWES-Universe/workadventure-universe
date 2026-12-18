import { describe, expect, it, vi } from 'vitest';
import { AppUseOutbox, SAVE_APP_RECEIPT, type AppReceiptRedis } from '../server/AppUseOutbox';
import { DELETE_IF_UNCHANGED } from '../server/ComputerEvidenceStore';

const ids = ['bot', 'server', 'call'] as const;
const field = JSON.stringify(ids);
const confirmed = { ownUse: true, outcome: 'ok' } as const;

class Store implements AppReceiptRedis {
    rows = new Map<string, string>();
    async eval(script: string, options: { keys: string[]; arguments: string[] }) {
        const [id, value] = options.arguments;
        const old = this.rows.get(id);
        if (script === SAVE_APP_RECEIPT) {
            if (!old || old === 'unknown') this.rows.set(id, value);
            return this.rows.get(id);
        }
        if (script !== DELETE_IF_UNCHANGED) throw new Error('Unexpected script');
        return old === value && this.rows.delete(id) ? 1 : 0;
    }
    async *hScanIterator() {
        for (const [field, value] of this.rows) yield { field, value };
    }
}

describe('own App outcome delivery', () => {
    it('saves before sending and recovers after restart with the same IDs and only the outcome', async () => {
        const store = new Store();
        const first = new AppUseOutbox(() => store, async () => {
            expect([...store.rows]).toEqual([[field, 'ok']]);
            return false;
        });
        expect(first.settle.available?.()).toBe(true);
        expect(await first.settle(...ids, confirmed)).toBe(false);
        const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
        const restarted = new AppUseOutbox(() => store, send);
        await restarted.resume();
        expect(store.rows.get(field)).toBe('ok');
        await restarted.resume();
        await restarted.resume();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledWith(...ids, confirmed);
        expect(store.rows.size).toBe(0);
    });

    it('preserves a later confirmed reply when a pending acknowledgement arrives late', async () => {
        const store = new Store();
        const report = new AppUseOutbox(() => store, async () => {
            await new AppUseOutbox(() => store, async () => false).settle(...ids, confirmed);
            return true;
        });
        expect(await report.settle(...ids, { ownUse: true, outcome: 'unknown' })).toBe(true);
        expect(store.rows.get(field)).toBe('ok');
        await report.settle(...ids, { ownUse: true, outcome: 'failed' });
        expect(store.rows.get(field)).toBe('ok');
    });

    it('keeps a result across a temporary store disconnect and reconnects on a later pass', async () => {
        let client: Store | null = null;
        const send = vi.fn().mockResolvedValue(false);
        const queue = new AppUseOutbox(() => client, send);
        expect(queue.settle.available?.()).toBe(false);
        await queue.settle(...ids, { ownUse: true, outcome: 'failed' });
        client = new Store();
        await queue.resume();
        expect(client.rows.get(field)).toBe('failed');
        send.mockResolvedValue(true);
        await Promise.all([queue.resume(), queue.resume()]);
        expect(client.rows.size).toBe(0);
        expect(send).toHaveBeenCalledTimes(3);
    });

    it('keeps shared jobs separate and skips damaged rows without losing a good one', async () => {
        const store = new Store();
        const send = vi.fn().mockResolvedValue(false);
        const queue = new AppUseOutbox(() => store, send);
        await queue.settle(...ids, 'done');
        expect(store.rows.size).toBe(0);
        store.rows.set('bad', 'ok');
        store.rows.set(JSON.stringify(['another', 'server', 'call']), 'wrong');
        store.rows.set(field, 'unknown');
        send.mockResolvedValue(true);
        await queue.resume();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenLastCalledWith(...ids, { ownUse: true, outcome: 'unknown' });
        expect(store.rows.has(field)).toBe(false);
    });
});
