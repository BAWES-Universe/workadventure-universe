import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppUseOutbox, SAVE_APP_RECEIPT, type AppReceiptRedis } from '../server/AppUseOutbox';
import { DELETE_IF_UNCHANGED } from '../server/ComputerEvidenceStore';

const ids = ['bot', 'server', 'call'] as const;
const field = JSON.stringify(ids);
const confirmed = { ownUse: true, outcome: 'ok' } as const;
const attemptId = '00000000-0000-4000-8000-000000000001';
const silent = () => new Promise<never>(() => undefined);

class Store implements AppReceiptRedis {
    rows = new Map<string, string>();
    stalledScript?: string;
    stalledScanStep?: number;
    async eval(script: string, options: { keys: string[]; arguments: string[] }) {
        if (script === this.stalledScript) return silent();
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
        let step = 0;
        for (const [field, value] of this.rows) {
            if (step++ === this.stalledScanStep) await silent();
            yield { field, value };
        }
    }
}

describe('own App outcome delivery', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('reports after a stalled save and retains the receipt in memory when Orbit is down too', async () => {
        vi.useFakeTimers();
        const store = new Store();
        store.stalledScript = SAVE_APP_RECEIPT;
        const send = vi.fn().mockResolvedValue(false);
        const queue = new AppUseOutbox(() => store, send, 100);
        const result = queue.settle(...ids, confirmed);
        await vi.advanceTimersByTimeAsync(99);
        expect(send).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(await result).toBe(false);
        expect(send).toHaveBeenCalledWith(...ids, confirmed);
        expect(store.rows.size).toBe(0);
        store.stalledScript = undefined;
        await queue.resume();
        expect(store.rows.get(field)).toBe('ok');
        send.mockResolvedValue(true);
        await queue.resume();
        expect(store.rows.size).toBe(0);
        expect(send).toHaveBeenCalledTimes(3);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps an acknowledged report successful when cleanup stalls and safely retries the stored row', async () => {
        vi.useFakeTimers();
        const store = new Store();
        store.stalledScript = DELETE_IF_UNCHANGED;
        const send = vi.fn().mockResolvedValue(true);
        const queue = new AppUseOutbox(() => store, send, 100);
        const result = queue.settle(...ids, confirmed);
        await vi.advanceTimersByTimeAsync(100);
        expect(await result).toBe(true);
        expect(store.rows.get(field)).toBe('ok');
        store.stalledScript = undefined;
        await queue.resume();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenLastCalledWith(...ids, confirmed);
        expect(store.rows.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([0, 1])('bounds scan step %i and lets the next replay deliver remaining receipts', async (step) => {
        vi.useFakeTimers();
        const store = new Store();
        store.rows.set(field, 'ok');
        store.rows.set(JSON.stringify(['bot', 'server', 'next']), 'failed');
        store.stalledScanStep = step;
        const send = vi.fn().mockResolvedValue(true);
        const queue = new AppUseOutbox(() => store, send, 100);
        const replay = queue.resume();
        await vi.advanceTimersByTimeAsync(100);
        await replay;
        expect(send).toHaveBeenCalledTimes(step);
        expect(store.rows.size).toBe(2 - step);
        store.stalledScanStep = undefined;
        await queue.resume();
        expect(send).toHaveBeenCalledTimes(2);
        expect(store.rows.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps a withdrawal scoped to its exact attempt across restart, separate from an actual result', async () => {
        const store = new Store();
        const queue = new AppUseOutbox(() => store, async () => false);
        const withdrawal = { ownUse: true, outcome: 'failed', attemptId } as const;
        await queue.settle(...ids, withdrawal);
        await queue.settle(...ids, confirmed);
        expect([...store.rows]).toEqual([[JSON.stringify([...ids, attemptId]), 'failed'], [field, 'ok']]);
        const send = vi.fn().mockResolvedValue(true);
        await new AppUseOutbox(() => store, send).resume();
        expect(send).toHaveBeenNthCalledWith(1, ...ids, withdrawal);
        expect(send).toHaveBeenNthCalledWith(2, ...ids, confirmed);
        expect(store.rows.size).toBe(0);
    });

    it('rejects invalid IDs before saving or sending and skips invalid stored receipts', async () => {
        const store = new Store();
        const send = vi.fn().mockResolvedValue(true);
        const queue = new AppUseOutbox(() => store, send);
        for (const bad of ['', ' ', ' padded', '..', 'x\ny', 'x'.repeat(201)]) {
            expect(await queue.settle('bot', 'server', bad, confirmed)).toBe(false);
            store.rows.set(JSON.stringify(['bot', 'server', bad]), 'ok');
        }
        expect(await queue.settle('..', 'server', 'call', confirmed)).toBe(false);
        expect(await queue.settle('bot', '.', 'call', confirmed)).toBe(false);
        expect(await queue.settle(...ids, { ...confirmed, attemptId })).toBe(false);
        expect(await queue.settle(...ids, { ownUse: true, outcome: 'failed', attemptId: 'invalid' })).toBe(false);
        store.rows.set(JSON.stringify([...ids, attemptId]), 'unknown');
        store.rows.set(JSON.stringify([...ids, 'invalid']), 'failed');
        await queue.resume();
        expect(send).not.toHaveBeenCalled();
        expect(await queue.settle('bot', 'server', 'x'.repeat(200), confirmed)).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
    });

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
