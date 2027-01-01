import { describe, expect, it, vi } from 'vitest';
import { HeldStore, QuietHolds, quietAt } from '../server/QuietHolds';
import { BrickRunner, type BrickRunnerApi, type HeldNotice, type DueRun } from '../server/BrickRunner';

const chat = { brickId: 'brick', matrixUserId: '@one:matrix.test' };
const at = (time: string) => Date.parse('2026-12-19T' + time + ':00+03:00');
const notice = (time: string, itemId = 'check'): HeldNotice => ({
    ...chat,
    itemId,
    userId: 'owner',
    timeZone: 'UTC',
    kind: 'watch',
    words: 'secret task',
    waitId: new Date(at(time)).toISOString(),
    resumesAt: new Date(at('21:45')).toISOString(),
});
const result = { ...chat, itemId: 'check', kind: 'watch', dueAt: new Date(at('09:02')).toISOString() } as DueRun;

function setup(hour: string) {
    let now = at(hour);
    const db = new Map<string, string>();
    const redis = {
        eval: vi.fn(async (_script: string, { keys: [k], arguments: a }: { keys: string[]; arguments: string[] }) => {
            const old = db.get(k) ?? '';
            if (!a.length) return old;
            if (old !== a[0]) return 0;
            if (a[1]) db.set(k, a[1]);
            else db.delete(k);
            return 1;
        }),
    };
    const worker = () =>
        new QuietHolds(
            new HeldStore(() => redis),
            async () => 'Asia/Kuwait',
            () => now
        );
    const quietHolds = worker();
    return {
        worker,
        quietHolds,
        time: (hour: string) => {
            now = at(hour);
        },
        db,
    };
}
describe('one pause, no overnight send', () => {
    it('uses the owner’s clock, with the drawn evening and morning examples and local DST', () => {
        expect(['21:23', '22:00', '02:10', '08:18', '09:00'].map((time) => quietAt(at(time), 'Asia/Kuwait'))).toEqual([
            false,
            true,
            true,
            true,
            false,
        ]);
        expect(quietAt(Date.parse('2026-06-01T13:10:00Z'), 'America/New_York')).toBe(false);
        expect(quietAt(Date.parse('2026-12-01T13:10:00Z'), 'America/New_York')).toBe(true);
    });
    it('five waits give one message and a different item gets its own', async () => {
        const { quietHolds } = setup('13:00');
        const held = ['12:00', '12:10', '12:20', '12:30', '12:40'].map((t) => notice(t));
        held.push(notice('12:50', 'other'));
        const keepHeldTold = vi.fn();
        const say = vi.fn().mockResolvedValue({ eventId: 'event' });
        const api = { quietHolds, keepHeldTold, claimDue: async () => ({ held, runs: [] }) } as unknown as BrickRunnerApi;
        await new BrickRunner(api, { say }).tick();
        expect(say).toHaveBeenCalledTimes(2);
        expect(keepHeldTold).toHaveBeenCalledTimes(6);
    });
    it('says "no usage at all" after "used up" with no run between, and the other way round', async () => {
        const { quietHolds } = setup('13:00');
        expect(await quietHolds.before(notice('12:00'))).toBe('say');
        expect(await quietHolds.before({ ...notice('12:30'), noUsage: true })).toBe('say');
        expect(await quietHolds.before({ ...notice('12:40'), noUsage: true })).toBe('quiet');
        expect(await quietHolds.before(notice('12:50'))).toBe('say');
    });
    it('never confirms a "no usage at all" notice at night: Orbit keeps it and it is said in the daytime', async () => {
        const { worker, time } = setup('02:10');
        const none: HeldNotice = { ...notice('02:10'), noUsage: true };
        const keepHeldTold = vi.fn();
        const say = vi.fn().mockResolvedValue({ eventId: 'event' });
        const tick = async () => {
            const api = { quietHolds: worker(), keepHeldTold, claimDue: async () => ({ held: [none], runs: [] }) };
            await new BrickRunner(api as unknown as BrickRunnerApi, { say }).tick();
        };
        await tick();
        expect(say).not.toHaveBeenCalled();
        expect(keepHeldTold).not.toHaveBeenCalled();
        time('09:02');
        await tick();
        expect(say).toHaveBeenCalledTimes(1);
        expect(say.mock.calls[0][2]).toContain('no Universe AI usage');
        expect(keepHeldTold).toHaveBeenCalledTimes(1);
    });
    it('coalesces overnight waits across workers, never sends on a morning timer and folds only into this chat', async () => {
        const { worker, time, db } = setup('02:10');
        const q = worker();
        expect(await q.before(notice('02:10'))).toBe('quiet');
        time('08:18');
        expect(await worker().before(notice('08:18', 'other'))).toBe('quiet');
        expect(await q.take(chat)).toBeUndefined();
        expect(JSON.stringify([...db])).not.toContain('secret task');
        time('09:02');
        expect(await worker().take({ ...chat, matrixUserId: '@two:matrix.test' })).toBeUndefined();
        await worker().completed(result);
        const both = await Promise.all([worker().take(chat), worker().take(chat)]);
        expect(both.filter(Boolean)).toHaveLength(1);
        const first = both.find(Boolean)!;
        expect(first.line).toContain('2:10 AM');
        await first.finish(false);
        const retried = await worker().take(chat);
        expect(retried?.line).toBe(first.line);
        await retried?.finish(true);
        expect(await worker().take(chat)).toBeUndefined();
        time('10:00');
        expect(await worker().before(notice('10:00'))).toBe('say');
        expect(await worker().before(notice('10:00', 'other'))).toBe('quiet');
    });
    it('keeps a newer wait when an older run is confirmed, and leaves unavailable storage to Orbit’s retry', async () => {
        const { quietHolds: q } = setup('12:00');
        expect(await q.before(notice('11:00'))).toBe('say');
        await q.completed(result);
        expect(await q.before(notice('12:00'))).toBe('quiet');
        const offline = new QuietHolds(new HeldStore(() => null), async () => null);
        expect(await offline.before(notice('02:10'))).toBe('retry');
        expect(await offline.take(chat)).toBeUndefined();
    });
    it('does not duplicate a grouped Step 11 recovery or intercept Apps and gifts', async () => {
        const { quietHolds: q, time } = setup('02:10');
        expect(await q.before({ ...notice('02:10'), type: 'held', waitId: 'held.abc', product: 'goals' })).toBe('quiet');
        expect(await q.before({ ...notice('02:10'), type: 'held', waitId: 'held.def', product: 'apps' })).toBe('say');
        expect(await q.before({ ...notice('02:10'), type: 'gift', waitId: 'gift' })).toBe('say');
        time('09:02');
        const line = await q.take(chat);
        await line?.finish(true);
        expect(await q.before({ ...notice('02:10'), type: 'back', waitId: 'back.abc', product: 'goals' })).toBe('quiet');
        expect(await q.take(chat)).toBeUndefined();
    });
});
