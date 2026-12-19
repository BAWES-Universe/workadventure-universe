import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_USE_INTENT, AppUseOutbox, SAVE_APP_RECEIPT, type AppReceiptRedis } from '../server/AppUseOutbox';
import { DELETE_IF_UNCHANGED } from '../server/ComputerEvidenceStore';

const ids = ['bot', 'server', 'call'] as const;
const field = JSON.stringify(ids);
const confirmed = { ownUse: true, outcome: 'ok' } as const;
const attemptId = '00000000-0000-4000-8000-000000000001';
const attempt = [...ids, attemptId] as const;
const intent = JSON.stringify(attempt);
const withdrawal = { ownUse: true, outcome: 'failed', attemptId } as const;
const silent = () => new Promise<never>(() => undefined);

class Store implements AppReceiptRedis {
    rows = new Map<string, string>();
    now = 10_000;
    stalledScript?: string;
    stalledScanStep?: number;
    async eval(script: string, options: { keys: string[]; arguments: string[] }) {
        if (script === this.stalledScript) return silent();
        const [id, value, arg] = options.arguments;
        const old = this.rows.get(id);
        if (script === APP_USE_INTENT) {
            if (value === 'prepare') {
                if (old || this.rows.has(arg)) return 0;
                this.rows.set(id, 'prepared:' + (this.now + 30_000));
                return 1;
            }
            if (!old?.startsWith('prepared:')) return 0;
            const deadline = Number(old.slice('prepared:'.length));
            if (value === 'cancel') this.rows.delete(id);
            else if (value === 'dispatch' && this.now < deadline && !this.rows.has(arg)) {
                this.rows.set(arg, 'unknown');
                this.rows.delete(id);
            } else if (value === 'expire' && this.now >= deadline && old === arg) this.rows.set(id, 'failed');
            else return 0;
            return 1;
        }
        if (script === SAVE_APP_RECEIPT) {
            if (!old || old === 'unknown' || (old.startsWith('prepared:') && value === 'failed')) this.rows.set(id, value);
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

    it('refuses admission without a writable store or valid IDs and bounds a silent prepare', async () => {
        vi.useFakeTimers();
        const send = vi.fn();
        expect(await new AppUseOutbox(() => null, send).settle.prepare!(...attempt)).toBe(false);
        const store = new Store();
        const queue = new AppUseOutbox(() => store, send, 100);
        const write = vi.spyOn(store, 'eval').mockRejectedValueOnce(new Error('readonly'));
        expect(await queue.settle.prepare!(...ids, 'bad')).toBe(false);
        expect(await queue.settle.prepare!('bot', 'server', 'x'.repeat(201), attemptId)).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(await queue.settle.prepare!(...attempt)).toBe(false);
        store.stalledScript = APP_USE_INTENT;
        const admission = queue.settle.prepare!(...attempt);
        await vi.advanceTimersByTimeAsync(100);
        expect(await admission).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        expect(send).not.toHaveBeenCalled();
    });

    it('recovers a lost permission request by its exact attempt without delaying other receipts', async () => {
        const store = new Store();
        const send = vi.fn().mockResolvedValue(true);
        const first = new AppUseOutbox(() => store, send);
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        store.now += 29_999;
        expect(await first.settle.prepare!(...attempt)).toBe(false);
        const other = ['bot', 'server', 'another'] as const;
        store.rows.set(JSON.stringify(other), 'ok');
        const restarted = new AppUseOutbox(() => store, send);
        await restarted.resume();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(...other, confirmed);
        store.now++;
        expect(await first.settle.dispatch!(...attempt)).toBe(false);
        await Promise.all([first.resume(), restarted.resume()]);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenLastCalledWith(...ids, withdrawal);
        expect(store.rows.size).toBe(0);
    });

    it.each(['timeout', 'throw'])('continues scanning after an expiry check %s and recovers the intent on retry', async (fault) => {
        vi.useFakeTimers();
        const store = new Store();
        const send = vi.fn().mockResolvedValue(true);
        const queue = new AppUseOutbox(() => store, send, 100);
        expect(await queue.settle.prepare!(...attempt)).toBe(true);
        const pending = store.rows.get(intent);
        store.now += 60_000;
        const other = ['bot', 'server', 'another'] as const;
        store.rows.set(JSON.stringify(other), 'ok');
        vi.spyOn(store, 'eval').mockImplementationOnce(() => {
            if (fault === 'timeout') return silent();
            throw new Error('expiry unavailable');
        });
        const scan = queue.resume();
        await vi.advanceTimersByTimeAsync(100);
        await scan;
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(...other, confirmed);
        expect([...store.rows]).toEqual([[intent, pending]]);
        await queue.resume();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenLastCalledWith(...ids, withdrawal);
        expect(store.rows.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('cannot withdraw an action dispatched after another replica scanned the intent', async () => {
        const store = new Store();
        const send = vi.fn().mockResolvedValue(true);
        const first = new AppUseOutbox(() => store, send);
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        const scanned = [...store.rows];
        expect(await first.settle.dispatch!(...ids, '00000000-0000-4000-8000-000000000002')).toBe(false);
        expect(await first.settle.dispatch!(...attempt)).toBe(true);
        expect(await first.settle.dispatch!(...attempt)).toBe(false);
        await first.settle.cancel!(...attempt);
        store.now += 60_000;
        const stale: AppReceiptRedis = {
            eval: store.eval.bind(store),
            async *hScanIterator() {
                for (const [field, value] of scanned) yield { field, value };
            },
        };
        await new AppUseOutbox(() => stale, send).resume();
        expect(send).not.toHaveBeenCalled();
        expect([...store.rows]).toEqual([[field, 'unknown']]);
        await new AppUseOutbox(() => store, send).resume();
        expect(send).toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'unknown' });
        expect(store.rows.size).toBe(0);
    });

    it('cancels only the unconsumed intent and preserves an unacknowledged immediate withdrawal', async () => {
        const store = new Store();
        const send = vi.fn().mockResolvedValue(false);
        const first = new AppUseOutbox(() => store, send);
        const second = [...ids, '00000000-0000-4000-8000-000000000002'] as const;
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        expect(await first.settle.prepare!(...second)).toBe(true);
        await first.settle.cancel!(...second);
        expect(await first.settle.dispatch!(...second)).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(await first.settle(...ids, withdrawal)).toBe(false);
        await first.settle.cancel!(...attempt);
        expect(await first.settle.dispatch!(...attempt)).toBe(false);
        expect([...store.rows]).toEqual([[intent, 'failed']]);
        send.mockResolvedValue(true);
        await new AppUseOutbox(() => store, send).resume();
        expect(send).toHaveBeenLastCalledWith(...ids, withdrawal);
        expect(store.rows.size).toBe(0);
    });

    it('refuses a late dispatch without replacing an already confirmed result', async () => {
        const store = new Store();
        const first = new AppUseOutbox(() => store, async () => false);
        const second = [...ids, '00000000-0000-4000-8000-000000000002'] as const;
        expect(await first.settle.prepare!(...attempt)).toBe(true);
        expect(await first.settle.prepare!(...second)).toBe(true);
        expect(await first.settle.dispatch!(...attempt)).toBe(true);
        await first.settle(...ids, confirmed);
        expect(store.rows.get(JSON.stringify(second))).toMatch(/^prepared:\d+$/);
        expect(await first.settle.dispatch!(...second)).toBe(false);
        await first.settle.cancel!(...second);
        expect([...store.rows]).toEqual([[field, 'ok']]);
    });

    it('treats the two spellings of one UUID as a single authorization', async () => {
        const store = new Store();
        const queue = new AppUseOutbox(() => store, async () => false);
        const mixed = 'abcdef00-0000-4000-8000-00000000000A';
        expect(await queue.settle.prepare!(...ids, mixed)).toBe(true);
        expect(await queue.settle.prepare!(...ids, mixed.toUpperCase())).toBe(false);
        expect(await queue.settle.dispatch!(...ids, mixed.toLowerCase())).toBe(true);
        expect([...store.rows]).toEqual([[field, 'unknown']]);
    });

    it.each(['prepare', 'dispatch'] as const)('denies a lost %s reply even if the Redis write committed', async (mode) => {
        vi.useFakeTimers();
        const store = new Store();
        const send = vi.fn().mockResolvedValue(false);
        const queue = new AppUseOutbox(() => store, send, 100);
        if (mode === 'dispatch') expect(await queue.settle.prepare!(...attempt)).toBe(true);
        const write = store.eval.bind(store);
        vi.spyOn(store, 'eval').mockImplementationOnce(async (script, options) => {
            await write(script, options);
            return silent();
        });
        const permission = queue.settle[mode]!(...attempt);
        await vi.advanceTimersByTimeAsync(100);
        expect(await permission).toBe(false);
        expect(send).not.toHaveBeenCalled();
        if (mode === 'dispatch') {
            // No permission to execute. The caller withdraws that attempt, and the withdrawal takes the leftover
            // `unknown` of the dispatch that committed late with it: no App ran, so that must never reach Orbit first.
            expect(await queue.settle(...ids, withdrawal)).toBe(false);
            expect(store.rows.get(field)).toBeUndefined();
            expect(store.rows.get(intent)).toBe('failed');
        }
        store.now += 60_000;
        send.mockResolvedValue(true);
        await new AppUseOutbox(() => store, send).resume();
        expect(send).toHaveBeenCalledWith(...ids, withdrawal);
        // Only the withdrawal ever reaches Orbit (once from the caller, once from the scan): never the `unknown` of a dispatch that did not run
        expect(send).not.toHaveBeenCalledWith(...ids, { ownUse: true, outcome: 'unknown' });
        if (mode === 'prepare') expect(send).toHaveBeenCalledTimes(1);
        expect(store.rows.size).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps a confirmed or in-flight result of the call when a withdrawal of another attempt is saved', async () => {
        const store = new Store();
        const queue = new AppUseOutbox(() => store, async () => false);
        const other = '00000000-0000-4000-8000-000000000002';
        expect(await queue.settle.prepare!(...attempt)).toBe(true);
        expect(await queue.settle.dispatch!(...attempt)).toBe(true);
        await queue.settle(...ids, confirmed);
        expect(store.rows.get(field)).toBe('ok');
        // A withdrawal only removes a leftover that still says `unknown`: a confirmed result stays
        await queue.settle(...ids, { ownUse: true, outcome: 'failed', attemptId: other });
        expect(store.rows.get(field)).toBe('ok');
    });

    it('refuses to prepare an attempt whose withdrawal is still kept in memory, even when the store is back', async () => {
        const store = new Store();
        let up = false;
        const queue = new AppUseOutbox(() => (up ? store : null), async () => false);
        // The store is down: the withdrawal of this attempt is held in memory
        expect(await queue.settle(...ids, withdrawal)).toBe(false);
        up = true;
        expect(await queue.settle.prepare!(...attempt)).toBe(false);
        expect(store.rows.size).toBe(0);
        // After the withdrawal reached the store and Orbit, the field is free again for no one: the attempt id was spent
        await queue.resume();
        expect(await queue.settle.prepare!(...ids, '00000000-0000-4000-8000-000000000003')).toBe(true);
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
