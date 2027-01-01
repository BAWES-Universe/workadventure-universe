/**
 * Review round on game #2343 (CodeRabbit 6429463404): each test below fails without the fix it names.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeldStore, QuietHolds } from '../server/QuietHolds';
import { BrickRunner, type BrickRunnerApi, type DueRun, type HeldNotice } from '../server/BrickRunner';
import { DmReplyService } from '../server/DmReplyService';
import { ConversationMemory } from '../memory/ConversationMemory';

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
        worker: (items?: ConstructorParameters<typeof QuietHolds>[4]) =>
            new QuietHolds(new HeldStore(() => redis), async () => 'Asia/Kuwait', systemClock ? () => Date.now() : () => now, () => true, items),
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
    const LINE = 'At 2:10 AM I had to pause checks, so I didn’t wake you.\n\n';
    const SEVERAL = 'I had to pause checks overnight, so I didn’t wake you.\n\n';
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

describe('review round 6 (independent read of df479029)', () => {
    type Outcome = 'failed' | 'quiet';
    /** Orbit's items as the list gives them: `lastRunAt` moves when a run is reported, whichever server ran it. */
    function orbit(start: number) {
        const w = world(start);
        let now = start;
        const item = { id: 'check', lastRunAt: null as string | null };
        const items = vi.fn(async () => ({ ok: true as const, items: [item] }));
        const worker = () => w.worker(items);
        return {
            worker,
            items,
            ran: (time: number) => void (item.lastRunAt = new Date(time).toISOString()),
            set: (time: number) => {
                now = time;
                w.set(time);
            },
            now: () => now,
        };
    }
    const due = (extra: Partial<DueRun> = {}) =>
        ({
            ...run('17:00'),
            userId: 'owner',
            words: 'watch it',
            condition: 'something',
            outcome: null,
            steps: [],
            statusLine: null,
            timeZone: 'Asia/Kuwait',
            late: false,
            fresh: false,
            runId: 'run-1',
            attempt: 1,
            deliveredEventId: null,
            deliveredReport: null,
            ...extra,
        } as DueRun);

    it.each<[string, Outcome]>([
        ['failed', 'failed'],
        ['found nothing new, on a server that never touches the store', 'quiet'],
    ])('tells the next pause after a recovery run that %s (finding 1)', async (_name, outcome) => {
        const o = orbit(at('13:00'));
        const quietHolds = o.worker();
        expect(await quietHolds.before(notice('13:00'))).toBe('say');
        o.set(at('17:00'));
        const report = vi.fn(async () => {
            o.ran(o.now());
            return { tellPerson: false };
        });
        const api = {
            // An older server has no store of held notices at all: only Orbit hears of its run
            ...(outcome === 'failed' ? { quietHolds } : {}),
            claimDue: async () => ({ held: [], runs: [due()] }),
            checkRun: async () => ({ ok: true }),
            report,
        } as unknown as BrickRunnerApi;
        const result = outcome === 'failed' ? { kind: 'failed', error: 'The AI provider did not answer' } : { kind: 'result', result: { kind: 'nothing_new', progress: {} } };
        const runner = new BrickRunner(api, { say: vi.fn() } as never, { warn: () => undefined }, { run: async () => result } as never);
        await runner.tick();
        await runner.idle();
        expect(report).toHaveBeenCalledTimes(1);
        o.set(at('13:00', 1));
        expect(await o.worker().before(notice('13:00', 'check', 1))).toBe('say');
        // And that newer pause is one pause again until the check next runs
        o.set(at('14:00', 1));
        expect(await o.worker().before(notice('14:00', 'check', 1))).toBe('quiet');
    });

    it('stays one pause while the check has not run since it began (finding 1)', async () => {
        const o = orbit(at('13:00'));
        o.ran(at('12:00'));
        expect(await o.worker().before(notice('13:00'))).toBe('say');
        o.set(at('14:00'));
        expect(await o.worker().before(notice('14:00'))).toBe('quiet');
    });

    it('leaves a later wait to Orbit’s retry while the last run time cannot be read, and never holds back a first one (finding 1)', async () => {
        const o = orbit(at('13:00'));
        o.items.mockRejectedValue(new Error('Orbit is down'));
        expect(await o.worker().before(notice('13:00'))).toBe('say');
        o.set(at('14:00'));
        expect(await o.worker().before(notice('14:00'))).toBe('retry');
        o.items.mockResolvedValue({ ok: false } as never);
        expect(await o.worker().before(notice('14:00'))).toBe('retry');
    });

    async function toldAt(pauses: [string, number][], now: number) {
        const w = world(now);
        for (const [time, day] of pauses) {
            w.set(at(time, day));
            await w.worker().before(notice(time, `check-${day}-${time}`, day));
        }
        w.set(now);
        return (await w.worker().take(chat))?.line;
    }

    it('ends the line in a blank line, so the reply under it keeps its layout (finding 3)', async () => {
        expect(await toldAt([['02:10', 0]], at('09:02'))).toBe('At 2:10 AM I had to pause checks, so I didn’t wake you.\n\n');
    });

    it('dates a pause that is not last night’s (finding 4)', async () => {
        expect(await toldAt([['02:10', 0]], at('10:00', 3))).toBe('On Dec 19 at 2:10 AM I had to pause checks, so I didn’t wake you.\n\n');
        expect(await toldAt([['23:00', 0]], at('10:00', 1))).toContain('At 11:00 PM');
        expect(await toldAt([['23:00', 0]], at('10:00', 2))).toContain('On Dec 19 at 11:00 PM');
        expect(
            await toldAt(
                [
                    ['02:10', 0],
                    ['03:00', 1],
                ],
                at('10:00', 4)
            )
        ).toBe('I had to pause checks on earlier nights, so I didn’t wake you.\n\n');
    });

    it('remembers a held question and its answer for the follow-up, behind a reply under way (finding 5)', async () => {
        const person = { matrixUserId: chat.matrixUserId, uuid: 'uuid-one', name: 'One', isGuest: false };
        const memory = new ConversationMemory();
        let release: () => void = () => undefined;
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        Object.assign(service, {
            queues: new Map([['brick|' + person.matrixUserId, new Promise<void>((resolve) => (release = resolve))]]),
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['brick']),
            conversationMemory: memory,
        });
        const history = () =>
            (memory.getMemory('brick', service.playerIdFor(person.matrixUserId))?.conversationHistory ?? []).map((entry) => [entry.sender, entry.message]);
        service.keepExchange('brick', person, 'why didn’t it run?', 'My checks used up their share.');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(history()).toEqual([]);
        release();
        await vi.waitFor(() =>
            expect(history()).toEqual([
                ['person', 'why didn’t it run?'],
                ['bot', 'My checks used up their share.'],
            ])
        );
    });
});

describe('review round 7 (threads on 68f0a1c0)', () => {
    it.each([
        ['does not list the item', []],
        ['gives a last run time nothing can read', [{ id: 'check', lastRunAt: 'not a time' }]],
    ])('leaves a later wait to Orbit’s retry when Orbit %s', async (_name, list) => {
        const w = world(at('13:00'));
        const items = async () => ({ ok: true as const, items: list });
        expect(await w.worker(items).before(notice('13:00'))).toBe('say');
        w.set(at('14:00'));
        expect(await w.worker(items).before(notice('14:00'))).toBe('retry');
    });

    /** The line told at `now` for pauses of different items at these moments, for an owner in New York. */
    async function toldInNewYork(pauses: string[], now: string) {
        let time = 0;
        const db = new Map<string, string>();
        const store = new HeldStore(() => ({
            eval: async (_script: string, { keys: [k], arguments: a }: { keys: string[]; arguments: string[] }) => {
                if (!a.length) return db.get(k) ?? '';
                db.set(k, a[1]);
                return 1;
            },
        }));
        const quietHolds = new QuietHolds(store, async () => 'America/New_York', () => time);
        for (const [index, pause] of pauses.entries()) {
            time = Date.parse(pause);
            await quietHolds.before({ ...notice('12:00', 'item-' + index), waitId: pause });
        }
        time = Date.parse(now);
        return (await quietHolds.take(chat))?.line;
    }

    it('keeps one night one night where the clocks go back', async () => {
        // 11 PM on Oct 31 (EDT) and 8:30 AM on Nov 1 (EST)
        expect(await toldInNewYork(['2026-11-01T03:00:00Z', '2026-11-01T13:30:00Z'], '2026-11-01T15:00:00Z')).toBe(
            'At 11:00 PM I had to pause checks, so I didn’t wake you.\n\n'
        );
    });

    it('dates a pause of two nights ago at any hour after the clocks go forward', async () => {
        // 2 AM on Mar 7 (EST), read at 9:30 AM and at 11 AM on Mar 8 (EDT)
        for (const now of ['2026-03-08T13:30:00Z', '2026-03-08T15:00:00Z']) {
            expect(await toldInNewYork(['2026-03-07T07:00:00Z'], now)).toContain('On Mar 7 at 2:00 AM');
        }
    });
});

describe('a held question and its fixed answer (review of 68f0a1c0)', () => {
    it('is read by words that come after it, not overtaken by a batch that was already waiting', async () => {
        const person = { matrixUserId: chat.matrixUserId, uuid: 'uuid-one', name: 'One', isGuest: false };
        const order: string[] = [];
        let release: () => void = () => undefined;
        const service = Object.create(DmReplyService.prototype) as DmReplyService;
        Object.assign(service, {
            queues: new Map(),
            waiting: new Map(),
            playerIds: new Map(),
            nextPlayerId: -1,
            loadedBots: new Set(['brick']),
            conversationMemory: new ConversationMemory(),
            keepPersonLine: () => void order.push('exchange'),
            replyNow: async (_bot: string, _person: unknown, text: string) => {
                if (text === 'first') await new Promise<void>((resolve) => (release = resolve));
                order.push(text);
                return null;
            },
        });
        const first = service.reply('brick', person, 'first');
        const second = service.reply('brick', person, 'second');
        service.keepExchange('brick', person, 'why didn’t it run?', 'My checks used up their share.');
        const third = service.reply('brick', person, 'third');
        await new Promise((resolve) => setTimeout(resolve, 0));
        release();
        await Promise.all([first, second, third]);
        expect(order).toEqual(['first', 'second', 'exchange', 'third']);
    });
});

