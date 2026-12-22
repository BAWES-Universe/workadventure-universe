/**
 * Review round on game #2343 (CodeRabbit 6429463404): each test below fails without the fix it names.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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
function world(start: number, systemClock = false) {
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
        worker: () => new QuietHolds(new HeldStore(() => redis), async () => 'Asia/Kuwait', systemClock ? () => Date.now() : () => now),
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

describe('review round 2 (CodeRabbit 6429983800)', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps every reset the store did not take, however many there are (finding 1)', async () => {
        const w = world(at('12:30'));
        const q = w.worker();
        const items = Array.from({ length: 60 }, (_, index) => 'item-' + index);
        for (const itemId of items) expect(await q.before(notice('12:00', itemId))).toBe('say');
        w.down(true);
        for (const itemId of items) await q.completed(run('12:05', { itemId }));
        w.down(false);
        // The first reset is the oldest of sixty: it must still be made before this newer wait of the same item is judged
        expect(await q.before(notice('13:00', 'item-0'))).toBe('say');
        expect(await q.before(notice('13:00', 'item-59'))).toBe('say');
    });

    it('keeps a marker until 31 idle days after the last visit, not after the last time the visit was written (finding 2)', async () => {
        const w = world(at('12:00'));
        const q = w.worker();
        expect(await q.before(notice('12:00'))).toBe('say');
        // A visit 50 minutes later is not written (once an hour at most), but it is the last visit
        w.set(at('12:50'));
        expect(await q.before({ ...notice('12:00'), waitId: new Date(at('12:50')).toISOString() })).toBe('quiet');
        // 31 days less 20 minutes after that visit: still counted
        w.set(at('12:30', 31));
        expect(await q.before({ ...notice('12:00'), waitId: new Date(at('12:30', 31)).toISOString() })).toBe('quiet');
    });

    it('renews the lease while the send goes on, and lets go of a holder that never comes back (finding 3)', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(at('02:10'));
        const w = world(0, true);
        const q = w.worker();
        await q.before(notice('02:10'));
        vi.setSystemTime(at('09:02'));
        const leased = await q.take(chat);
        expect(leased).toBeDefined();
        // A send that stalls for two and a half minutes: nobody else may take the same summary meanwhile
        await vi.advanceTimersByTimeAsync(150000);
        expect(await w.worker().take(chat)).toBeUndefined();
        await leased!.finish(true);
        expect(vi.getTimerCount()).toBe(0);
        expect(await w.worker().take(chat)).toBeUndefined();
    });

    it('stops renewing for a holder that never settles', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(at('02:10'));
        const w = world(0, true);
        const q = w.worker();
        await q.before(notice('02:10'));
        vi.setSystemTime(at('09:02'));
        expect(await q.take(chat)).toBeDefined();
        await vi.advanceTimersByTimeAsync(12 * 60000);
        expect(vi.getTimerCount()).toBe(0);
        expect((await w.worker().take(chat))?.line).toContain('2:10 AM');
    });

    it('sends the notices as before on a server that was never given a shared store (architecture B)', async () => {
        const noStore = (expected: boolean) =>
            new QuietHolds(
                new HeldStore(() => null),
                async () => 'Asia/Kuwait',
                () => at('02:10'),
                () => expected
            );
        expect(await noStore(false).before(notice('02:10'))).toBe('say');
        expect(await noStore(false).take(chat, 'brick-run:1')).toBeUndefined();
        // A store that was meant to be there and is down is an outage: the notice waits for it
        expect(await noStore(true).before(notice('02:10'))).toBe('retry');
    });
});

describe('review round 3 (CodeRabbit 6430515678): what Orbit is told never waits on the store', () => {
    /** A summary line whose settlement in the store stays open until the test lets it go. */
    function slowSettlement() {
        let release: () => void = () => undefined;
        const finish = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
        const quietHolds = {
            take: vi.fn(async () => ({ line: 'At 2:10 AM I had to pause checks, so I didn’t wake you. ', finish })),
            completed: vi.fn(async () => undefined),
            before: vi.fn(),
        };
        return { quietHolds, finish, release: () => release() };
    }
    const base = {
        ...chat,
        itemId: 'check',
        userId: 'owner',
        words: 'drink water',
        late: false,
        dueAt: new Date(at('09:00')).toISOString(),
        timeZone: 'Asia/Kuwait',
        runId: 'run-1',
        attempt: 1,
        deliveredEventId: null,
        deliveredReport: null,
    };

    it('tells Orbit that a reminder went out while its summary line is still being settled (architecture 2)', async () => {
        const { quietHolds, finish, release } = slowSettlement();
        const reminder = { ...base, kind: 'reminder' } as unknown as DueRun;
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [reminder] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => ({})),
            keepDelivered: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn().mockResolvedValue({ ok: true, eventId: '$e' });
        const ticking = new BrickRunner(api, { say }, { warn: () => undefined }).tick();
        await vi.waitFor(() => expect(api.report).toHaveBeenCalled());
        expect(api.keepDelivered).toHaveBeenCalledWith('run-1', '$e');
        expect(finish).toHaveBeenCalledWith(true);
        // The round still waits for the settlement before it ends
        let ended = false;
        void ticking.then(() => (ended = true));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(ended).toBe(false);
        release();
        await ticking;
    });

    it('tells Orbit that a goal question went out while its summary line is still being settled (architecture 2)', async () => {
        const { quietHolds, finish, release } = slowSettlement();
        const goal = { ...base, kind: 'goal', condition: 'It is done', outcome: null, steps: [], statusLine: null, fresh: false } as unknown as DueRun;
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [goal] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => ({ askPerson: true })),
            keepDelivered: vi.fn(async () => true),
            keepAsked: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn().mockResolvedValue({ ok: true, eventId: '$q' });
        const model = { run: async () => ({ kind: 'result', result: { kind: 'ask', ask: 'unsure', message: 'Is it done?', progress: {} } }) };
        const runner = new BrickRunner(api, { say }, { warn: () => undefined }, model as never);
        await runner.tick();
        await vi.waitFor(() => expect(api.keepAsked).toHaveBeenCalled());
        expect(finish).toHaveBeenCalledWith(true);
        let ended = false;
        void runner.idle().then(() => (ended = true));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(ended).toBe(false);
        release();
        await runner.idle();
    });
});

describe('review round 4 (CodeRabbit 6431106648)', () => {
    const base = {
        ...chat,
        itemId: 'check',
        userId: 'owner',
        words: 'drink water',
        late: false,
        dueAt: new Date(at('09:00')).toISOString(),
        timeZone: 'Asia/Kuwait',
        runId: 'run-1',
        attempt: 1,
        deliveredEventId: null,
        deliveredReport: null,
    };
    const goal = () => ({ ...base, kind: 'goal', condition: 'It is done', outcome: null, steps: [], statusLine: null, fresh: false } as unknown as DueRun);
    const asking = { run: async () => ({ kind: 'result', result: { kind: 'ask', ask: 'unsure', message: 'Is it done?', progress: {} } }) };

    it('takes the summary line before Orbit grants the question, and does not wait for the store between the grant and the send (architecture 1)', async () => {
        const order: string[] = [];
        let releaseCompleted: () => void = () => undefined;
        const finish = vi.fn(async () => undefined);
        const quietHolds = {
            take: vi.fn(async () => {
                order.push('take');
                return { line: 'At 2:10 AM I had to pause checks, so I didn’t wake you. ', finish };
            }),
            completed: vi.fn(() => new Promise<void>((resolve) => (releaseCompleted = resolve))),
            before: vi.fn(),
        };
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [goal()] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => {
                order.push('report');
                return { askPerson: true };
            }),
            keepDelivered: vi.fn(async () => true),
            keepAsked: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn(async () => {
            order.push('say');
            return { ok: true, eventId: '$q' };
        });
        const runner = new BrickRunner(api, { say } as never, { warn: () => undefined }, asking as never);
        const ticking = runner.tick();
        // The store's slow settlement of the item never holds up the question or what Orbit is told after it
        await vi.waitFor(() => expect(api.keepAsked).toHaveBeenCalled());
        expect(order).toEqual(['take', 'report', 'say']);
        releaseCompleted();
        await ticking;
    });

    it('gives the summary line back when Orbit does not grant the question', async () => {
        const finish = vi.fn(async () => undefined);
        const quietHolds = { take: vi.fn(async () => ({ line: 'A line. ', finish })), completed: vi.fn(async () => undefined), before: vi.fn() };
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [goal()] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => ({ askPerson: false })),
        } as unknown as BrickRunnerApi;
        const say = vi.fn();
        const runner = new BrickRunner(api, { say }, { warn: () => undefined }, asking as never);
        await runner.tick();
        await runner.idle();
        expect(say).not.toHaveBeenCalled();
        expect(finish).toHaveBeenCalledWith(false);
        expect(finish).toHaveBeenCalledTimes(1);
    });

    it('gives the summary line back when Orbit does not take the report at all', async () => {
        const finish = vi.fn(async () => undefined);
        const quietHolds = { take: vi.fn(async () => ({ line: 'A line. ', finish })), completed: vi.fn(async () => undefined), before: vi.fn() };
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [goal()] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => null),
        } as unknown as BrickRunnerApi;
        const say = vi.fn();
        const runner = new BrickRunner(api, { say }, { warn: () => undefined }, asking as never);
        await runner.tick();
        await runner.idle();
        expect(say).not.toHaveBeenCalled();
        expect(finish).toHaveBeenCalledWith(false);
        expect(quietHolds.completed).not.toHaveBeenCalled();
    });

    it('does not say a result of a run that was paused or changed while the summary line was being taken (architecture 2)', async () => {
        const finish = vi.fn(async () => undefined);
        // Fine when the run was claimed, paused while the line is being taken
        let paused = false;
        const take = vi.fn(async () => {
            paused = true;
            return { line: 'A line. ', finish };
        });
        const quietHolds = { take, completed: vi.fn(async () => undefined), before: vi.fn() };
        const reminder = { ...base, kind: 'reminder' } as unknown as DueRun;
        const checkRun = vi.fn(async () => ({ ok: !paused }));
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [reminder] }),
            checkRun,
            report: vi.fn(async () => ({})),
            keepDelivered: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn();
        await new BrickRunner(api, { say }, { warn: () => undefined }).tick();
        expect(say).not.toHaveBeenCalled();
        expect(api.report).not.toHaveBeenCalled();
        expect(finish).toHaveBeenCalledWith(false);
    });

    it('asks Orbit once whether the run may speak (no second check)', async () => {
        const quietHolds = { take: vi.fn(async () => undefined), completed: vi.fn(async () => undefined), before: vi.fn() };
        const reminder = { ...base, kind: 'reminder' } as unknown as DueRun;
        const checkRun = vi.fn(async () => ({ ok: true }));
        const api = {
            quietHolds,
            claimDue: async () => ({ held: [], runs: [reminder] }),
            checkRun,
            report: vi.fn(async () => ({})),
            keepDelivered: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn().mockResolvedValue({ ok: true, eventId: '$e' });
        await new BrickRunner(api, { say }, { warn: () => undefined }).tick();
        expect(say).toHaveBeenCalledTimes(1);
        expect(checkRun).toHaveBeenCalledTimes(1);
    });
});

describe('review round 5 (CodeRabbit 6431765334)', () => {
    const LINE = 'At 2:10 AM I had to pause checks, so I didn’t wake you. ';
    const SEVERAL = 'I had to pause checks overnight, so I didn’t wake you. ';
    const base = {
        ...chat,
        itemId: 'check',
        userId: 'owner',
        words: 'drink water',
        late: false,
        dueAt: new Date(at('09:00')).toISOString(),
        timeZone: 'Asia/Kuwait',
        runId: 'run-1',
        attempt: 1,
        deliveredEventId: null,
        deliveredReport: null,
    };
    const reminder = () => ({ ...base, kind: 'reminder' } as unknown as DueRun);
    const goal = () => ({ ...base, kind: 'goal', condition: 'It is done', outcome: null, steps: [], statusLine: null, fresh: false } as unknown as DueRun);

    for (const [name, work, outcome] of [
        ['a reminder', reminder, undefined],
        ['a result', goal, { kind: 'message', message: 'Found it', progress: {} }],
        ['a goal question', goal, { kind: 'ask', ask: 'unsure', message: 'Is it done?', progress: {} }],
    ] as const) {
        it(`does not say ${name} of a run paused while the store was asked and had no line (inline and architecture 1)`, async () => {
            let paused = false;
            const take = vi.fn(async () => {
                paused = true;
                return undefined;
            });
            const api = {
                quietHolds: { take, completed: vi.fn(async () => undefined), before: vi.fn() },
                claimDue: async () => ({ held: [], runs: [work()] }),
                checkRun: vi.fn(async () => ({ ok: !paused })),
                report: vi.fn(async () => ({ askPerson: true })),
                keepDelivered: vi.fn(async () => true),
                keepAsked: vi.fn(async () => true),
            } as unknown as BrickRunnerApi;
            const say = vi.fn(async () => ({ ok: true, eventId: '$e' }));
            const model = { run: async () => ({ kind: 'result', result: outcome }) };
            const runner = new BrickRunner(api, { say } as never, { warn: () => undefined }, model as never);
            await runner.tick();
            await runner.idle();
            expect(take).toHaveBeenCalledTimes(1);
            expect(say).not.toHaveBeenCalled();
            expect(api.report).not.toHaveBeenCalled();
        });
    }

    it('keeps the receipt without waiting for the store to clear the item’s own notice', async () => {
        let release: () => void = () => undefined;
        const completed = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
        const api = {
            quietHolds: { take: vi.fn(async () => undefined), completed, before: vi.fn() },
            claimDue: async () => ({ held: [], runs: [reminder()] }),
            checkRun: async () => ({ ok: true }),
            report: vi.fn(async () => ({})),
            keepDelivered: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const say = vi.fn().mockResolvedValue({ ok: true, eventId: '$e' });
        const ticking = new BrickRunner(api, { say }, { warn: () => undefined }).tick();
        await vi.waitFor(() => expect(api.report).toHaveBeenCalled());
        expect(api.keepDelivered).toHaveBeenCalledWith('run-1', '$e');
        expect(completed).toHaveBeenCalled();
        release();
        await ticking;
    });

    /** A summary of one night is held by a sender, and a pause of the next night is admitted meanwhile. */
    async function twoNights() {
        const w = world(at('02:10'));
        await w.worker().before(notice('02:10'));
        w.set(at('09:02'));
        const leased = (await w.worker().take(chat))!;
        expect(leased.line).toBe(LINE);
        w.set(at('03:00', 1));
        expect(await w.worker().before(notice('03:00', 'other', 1))).toBe('quiet');
        w.set(at('09:02', 1));
        return { w, leased };
    }
    async function toldOnce(w: ReturnType<typeof world>) {
        const both = await w.worker().take(chat);
        expect(both?.line).toBe(SEVERAL);
        await both!.finish(true);
        expect(await w.worker().take(chat)).toBeUndefined();
    }

    it('covers a later night’s pause when the sender gave the summary back (architecture 2)', async () => {
        const { w, leased } = await twoNights();
        await leased.finish(false);
        await toldOnce(w);
    });

    it('covers a later night’s pause when the sender’s lease ran out (architecture 2)', async () => {
        const { w } = await twoNights();
        await toldOnce(w);
    });

    it('names no single time for pauses of two nights nobody has been told of', async () => {
        const w = world(at('02:10'));
        await w.worker().before(notice('02:10'));
        w.set(at('03:00', 1));
        await w.worker().before(notice('03:00', 'other', 1));
        w.set(at('09:02', 1));
        await toldOnce(w);
    });

    it('keeps the first time for an evening and the morning after it, which are one night', async () => {
        const w = world(at('23:00'));
        await w.worker().before(notice('23:00'));
        w.set(at('08:00', 1));
        await w.worker().before(notice('08:00', 'other', 1));
        w.set(at('09:02', 1));
        expect((await w.worker().take(chat))?.line).toContain('At 11:00 PM');
    });
});
