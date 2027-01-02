import { describe, expect, it, vi } from 'vitest';
import { HeldStore, HeldOnce } from '../server/HeldOnce';
import { BrickRunner, type BrickRunnerApi, type HeldNotice, type DueRun } from '../server/BrickRunner';

const chat = { brickId: 'brick', matrixUserId: '@one:matrix.test' };
const at = (time: string) => Date.parse('2026-12-19T' + time + ':00+03:00');
const notice = (time: string, itemId = 'check'): HeldNotice => ({
    ...chat,
    itemId,
    userId: 'owner',
    timeZone: 'Asia/Kuwait',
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
    const worker = () => new HeldOnce(new HeldStore(() => redis), () => now);
    return {
        worker,
        heldOnce: worker(),
        time: (hour: string) => {
            now = at(hour);
        },
        db,
    };
}
describe('a paused goal or task is said once for that pause', () => {
    it('five waits give one message and a different item gets its own', async () => {
        const { heldOnce, db } = setup('13:00');
        const held = ['12:00', '12:10', '12:20', '12:30', '12:40'].map((t) => notice(t));
        held.push(notice('12:50', 'other'));
        const keepHeldTold = vi.fn();
        const say = vi.fn().mockResolvedValue({ eventId: 'event' });
        const api = { heldOnce, keepHeldTold, claimDue: async () => ({ held, runs: [] }) } as unknown as BrickRunnerApi;
        await new BrickRunner(api, { say }).tick();
        expect(say).toHaveBeenCalledTimes(2);
        expect(keepHeldTold).toHaveBeenCalledTimes(6);
        expect(JSON.stringify([...db])).not.toContain('secret task');
    });

    it('is said when it happens, at night too: no hour is built in', async () => {
        for (const noUsage of [false, true]) {
            const { worker } = setup('02:10');
            const keepHeldTold = vi.fn();
            const say = vi.fn().mockResolvedValue({ eventId: 'event' });
            const api = { heldOnce: worker(), keepHeldTold, claimDue: async () => ({ held: [{ ...notice('02:10'), noUsage }], runs: [] }) };
            await new BrickRunner(api as unknown as BrickRunnerApi, { say }).tick();
            expect(say).toHaveBeenCalledTimes(1);
            expect(keepHeldTold).toHaveBeenCalledTimes(1);
        }
    });

    it('says "no usage at all" after "used up" with no run between, and the other way round', async () => {
        const { heldOnce } = setup('13:00');
        expect(await heldOnce.before(notice('12:00'))).toBe('say');
        expect(await heldOnce.before({ ...notice('12:30'), noUsage: true })).toBe('say');
        expect(await heldOnce.before({ ...notice('12:40'), noUsage: true })).toBe('quiet');
        expect(await heldOnce.before(notice('12:50'))).toBe('say');
    });

    it('starts a new pause after a run, keeps a newer wait when an older run is confirmed, and leaves unavailable storage to Orbit’s retry', async () => {
        const { heldOnce } = setup('12:00');
        expect(await heldOnce.before(notice('11:00'))).toBe('say');
        // A run that was due before this pause began says nothing about it
        await heldOnce.completed(result);
        expect(await heldOnce.before(notice('12:00'))).toBe('quiet');
        await heldOnce.completed({ ...result, dueAt: new Date(at('11:30')).toISOString() });
        expect(await heldOnce.before(notice('13:00'))).toBe('say');
        const offline = new HeldOnce(new HeldStore(() => null));
        expect(await offline.before(notice('02:10'))).toBe('retry');
    });

    it('leaves gifts, other products and grouped waits as they are', async () => {
        const { heldOnce } = setup('13:00');
        for (const extra of [
            { type: 'held', waitId: 'held.abc', product: 'goals' },
            { type: 'held', waitId: 'held.def', product: 'apps' },
            { type: 'gift', waitId: 'gift' },
        ]) {
            expect(await heldOnce.before({ ...notice('12:00'), ...extra })).toBe('say');
            expect(await heldOnce.before({ ...notice('12:00'), ...extra })).toBe('say');
        }
    });
});
