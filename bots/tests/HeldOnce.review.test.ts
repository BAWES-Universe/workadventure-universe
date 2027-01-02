/**
 * When a paused goal or task is said again, and the fixed answer to "why didn't it run?". From the review rounds on game #2343 and #2636: each test below
 * fails without the fix it names.
 */
import { describe, expect, it, vi } from 'vitest';
import { HeldStore, HeldOnce } from '../server/HeldOnce';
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
        worker: (items?: ConstructorParameters<typeof HeldOnce>[3]) =>
            new HeldOnce(new HeldStore(() => redis), () => now, () => true, items),
        set: (time: number) => {
            now = time;
        },
        down: (value: boolean) => {
            down = value;
        },
    };
}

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

describe('a reset the store did not take (finding 5)', () => {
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

    it('sends the notices as before on a server that was never given a shared store (architecture B)', async () => {
        const noStore = (expected: boolean) =>
            new HeldOnce(
                new HeldStore(() => null),
                () => at('02:10'),
                () => expected
            );
        expect(await noStore(false).before(notice('02:10'))).toBe('say');
        // A store that was meant to be there and is down is an outage: the notice waits for it
        expect(await noStore(true).before(notice('02:10'))).toBe('retry');
    });
});

describe('what Orbit is told never waits on the store', () => {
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

    it('keeps the receipt without waiting for the store to clear the item’s own notice', async () => {
        let release: () => void = () => undefined;
        const completed = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
        const api = {
            heldOnce: { completed, before: vi.fn() },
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
        const heldOnce = o.worker();
        expect(await heldOnce.before(notice('13:00'))).toBe('say');
        o.set(at('17:00'));
        const report = vi.fn(async () => {
            o.ran(o.now());
            return { tellPerson: false };
        });
        const api = {
            // An older server has no store of held notices at all: only Orbit hears of its run
            ...(outcome === 'failed' ? { heldOnce } : {}),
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

describe('an item Orbit cannot answer for (review round 7)', () => {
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
