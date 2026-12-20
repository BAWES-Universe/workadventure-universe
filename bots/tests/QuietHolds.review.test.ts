/**
 * Review round on game #2343 (CodeRabbit 6429463404): each test below fails without the fix it names.
 */
import { describe, expect, it, vi } from 'vitest';
import { HeldStore, QuietHolds } from '../server/QuietHolds';
import { BrickRunner, type BrickRunnerApi, type DueRun, type HeldNotice } from '../server/BrickRunner';

const chat = { brickId: 'brick', matrixUserId: '@one:matrix.test' };
const DAY = 86400000;
const at = (time: string, days = 0) => Date.parse('2026-12-19T' + time + ':00+03:00') + days * DAY;
const notice = (time: string, itemId = 'check', days = 0): HeldNotice => ({
    ...chat,
    itemId,
    userId: 'owner',
    timeZone: 'UTC',
    kind: 'watch',
    words: 'secret task',
    waitId: new Date(at(time, days)).toISOString(),
    resumesAt: new Date(at('21:45', days)).toISOString(),
});
const run = (time: string, extra: Partial<DueRun> = {}) =>
    ({ ...chat, itemId: 'check', kind: 'watch', dueAt: new Date(at(time)).toISOString(), ...extra } as DueRun);

/** One shared store (the Redis of every worker), a clock the test moves, and a switch that takes the store away. */
function world(start: number) {
    let now = start;
    let down = false;
    const db = new Map<string, string>();
    const redis = {
        eval: vi.fn(async (_script: string, { keys: [k], arguments: a }: { keys: string[]; arguments: string[] }) => {
            if (down) throw new Error('Redis is down');
            const old = db.get(k) ?? '';
            if (!a.length) return old;
            if (old !== a[0]) return 0;
            if (a[1]) db.set(k, a[1]);
            else db.delete(k);
            return 1;
        }),
    };
    return {
        worker: () =>
            new QuietHolds(
                new HeldStore(() => redis),
                async () => 'Asia/Kuwait',
                () => now
            ),
        set: (time: number) => {
            now = time;
        },
        down: (value: boolean) => {
            down = value;
        },
    };
}

describe('a pause admitted while a sender holds the summary (architecture row)', () => {
    it('is kept for the next summary, not retired with the one already prepared', async () => {
        const w = world(at('02:10'));
        const q = w.worker();
        expect(await q.before(notice('02:10'))).toBe('quiet');
        w.set(at('09:02'));
        const leased = await q.take(chat);
        expect(leased?.line).toContain('2:10 AM');
        // Another item's overnight pause, tried again in the day, while the first sender has its words ready
        expect(await w.worker().before(notice('03:00', 'other'))).toBe('quiet');
        await leased!.finish(true);
        const next = await w.worker().take(chat);
        expect(next?.line).toContain('3:00 AM');
        await next!.finish(true);
        expect(await w.worker().take(chat)).toBeUndefined();
    });

    it('is covered by the summary when the sender gives it back, and told once', async () => {
        const w = world(at('02:10'));
        const q = w.worker();
        await q.before(notice('02:10'));
        w.set(at('09:02'));
        const leased = await q.take(chat);
        await w.worker().before(notice('03:00', 'other'));
        await leased!.finish(false);
        const again = await w.worker().take(chat);
        expect(again?.line).toContain('2:10 AM');
        await again!.finish(true);
        expect(await w.worker().take(chat)).toBeUndefined();
    });

    it('is covered by a summary taken after the first lease ran out, and a late sender retires nothing', async () => {
        const w = world(at('02:10'));
        const q = w.worker();
        await q.before(notice('02:10'));
        w.set(at('09:02'));
        const slow = await q.take(chat);
        await w.worker().before(notice('03:00', 'other'));
        w.set(at('09:04'));
        const second = await w.worker().take(chat);
        expect(second?.line).toContain('2:10 AM');
        await slow!.finish(true);
        expect((await w.worker().take(chat))?.line).toBeUndefined();
        await second!.finish(true);
        expect(await w.worker().take(chat)).toBeUndefined();
    });
});

describe('a transaction that was tried before (finding 3)', () => {
    it('never gets a line, because the client hands back the first message whatever the retry says', async () => {
        const w = world(at('09:02'));
        const q = w.worker();
        expect(await q.take(chat, 'brick-run:1')).toBeUndefined();
        // The first try went out plain; a pause is admitted; Orbit hands the run out again under the same transaction id
        expect(await q.before(notice('02:10'))).toBe('quiet');
        expect(await q.take(chat, 'brick-run:1')).toBeUndefined();
        expect((await q.take(chat, 'brick-run:2'))?.line).toContain('2:10 AM');
    });

    it('is not asked for a line again by this process when the store could not record the first try', async () => {
        const w = world(at('09:02'));
        const q = w.worker();
        w.down(true);
        expect(await q.take(chat, 'brick-run:1')).toBeUndefined();
        w.down(false);
        await q.before(notice('02:10'));
        expect(await q.take(chat, 'brick-run:1')).toBeUndefined();
        expect((await q.take(chat, 'brick-run:2'))?.line).toContain('2:10 AM');
    });

    it('is passed by the runner under the run’s own transaction id', async () => {
        const w = world(at('09:02'));
        const quietHolds = w.worker();
        const reminder = {
            ...chat,
            itemId: 'check',
            userId: 'owner',
            kind: 'reminder',
            words: 'drink water',
            late: false,
            dueAt: new Date(at('09:00')).toISOString(),
            timeZone: 'Asia/Kuwait',
            runId: 'run-1',
            attempt: 1,
            deliveredEventId: null,
            deliveredReport: null,
        } as unknown as DueRun;
        const say = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'unsure' }).mockResolvedValue({ ok: true, eventId: '$e' });
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [reminder] }),
            checkRun: async () => ({ ok: true }),
            report: async () => ({}),
            keepDelivered: async () => true,
        } as unknown as BrickRunnerApi;
        const runner = new BrickRunner(api, { say }, { warn: () => undefined });
        await runner.tick();
        // A pause is admitted after the first try; the second try says it again under the same id
        await w.worker().before(notice('02:10'));
        await runner.tick();
        expect(say).toHaveBeenCalledTimes(2);
        expect(say.mock.calls[1][2]).toBe('Reminder: drink water');
    });
});

describe('a marker counts 31 idle days, not 31 days of pause (finding 4)', () => {
    it('stays while the pause is visited and goes when nobody came for a month', async () => {
        const w = world(at('12:00'));
        const q = w.worker();
        expect(await q.before(notice('12:00'))).toBe('say');
        // A second wait id for the same item is kept quiet while the first one stands; each visit keeps the marker
        w.set(at('12:00', 20));
        expect(await q.before(notice('12:00', 'check', 20))).toBe('quiet');
        w.set(at('12:00', 40));
        expect(await q.before(notice('12:00', 'check', 40))).toBe('quiet');
        // Nobody came for 40 days: the marker is gone and the item says its wait again
        w.set(at('12:00', 80));
        expect(await q.before(notice('12:00', 'check', 80))).toBe('say');
    });
});

describe('changes the store did not take (finding 5)', () => {
    it('keeps a failed reset and makes it before judging a newer wait of the same item', async () => {
        const w = world(at('12:30'));
        const q = w.worker();
        expect(await q.before(notice('12:00'))).toBe('say');
        w.down(true);
        await q.completed(run('12:05'));
        w.down(false);
        // Without the reset the old marker would make this new wait "quiet": told with no message and no summary
        expect(await q.before(notice('13:00'))).toBe('say');
    });

    it('keeps a failed retirement of a sent summary, so the next sender does not say it again', async () => {
        const w = world(at('02:10'));
        const q = w.worker();
        await q.before(notice('02:10'));
        w.set(at('09:02'));
        const leased = await q.take(chat);
        w.down(true);
        await leased!.finish(true);
        w.down(false);
        // Its minute is over, so the lease would let another sender take the same line again
        w.set(at('09:04'));
        expect(await q.take(chat)).toBeUndefined();
    });
});
