/**
 * The receipt of a message that went out and that Orbit did not keep yet (Opus delta read of #2282 head 12932097: M1, L1, L2, L3).
 * Every id, name and word below is MADE UP.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BrickRunner, dueRunOf, type BrickRunnerApi, type DueRun, type TaskOutcome } from '../server/BrickRunner';
import { RECEIPT_PREFIX, RECEIPT_TTL_SECONDS, RedisReceipts, receiptOf, type PendingReceipt } from '../server/BrickReceipts';
import { CheckReads } from '../server/BrickCheckReads';
import { decideCheck } from '../server/BrickCheckDecision';
import { MAX_RAISED } from '../server/BrickCheckRecords';
import { readFinish } from '../server/BrickTaskRun';
import type { EvidenceRedis } from '../server/ComputerEvidenceStore';
import { brickSpeaker } from '../server/BrickSpeaker';
import { offerMatches, offerOf, offerShown } from '../server/BrickCheckRecords';

const at = '2026-12-06T08:00:00.000Z';
const dueAt = '2026-12-07T08:00:00.000Z';
const run = (over: Partial<Parameters<typeof dueRunOf>[0]> = {}) => dueRunOf({
    kind: 'watch', runId: 'occ-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:example.test', timeZone: 'UTC',
    words: 'Check the bills', attempt: 1, dueAt, checkpoint: { lastCompleteAt: at, told: [] }, ...over,
})!;
const failed = (ref: string) => ({ source: 'billing', ref, state: 'failed' });

/** A tiny Redis: hashes, expiry seconds, and a scan that returns everything on the first page. */
function fakeRedis() {
    const hashes = new Map<string, Record<string, string>>();
    const ttl = new Map<string, number>();
    const redis: EvidenceRedis = {
        hGetAll: async (key) => ({ ...(hashes.get(key) ?? {}) }),
        hSet: async (key, field, value) => { hashes.set(key, { ...(hashes.get(key) ?? {}), [field]: value }); },
        hDel: async (key, fields) => {
            const row = { ...(hashes.get(key) ?? {}) };
            for (const field of Array.isArray(fields) ? fields : [fields]) delete row[field];
            if (Object.keys(row).length) hashes.set(key, row); else hashes.delete(key);
        },
        eval: async () => null,
        expire: async (key, seconds) => { ttl.set(key, seconds); },
        scan: async (_cursor, { MATCH }) => ({ cursor: 0, keys: [...hashes.keys()].filter((key) => key.startsWith(MATCH.replace('*', ''))) }),
    };
    return { redis, hashes, ttl };
}

function api(kept: boolean[]): BrickRunnerApi {
    let n = 0;
    return {
        claimDue: vi.fn(async () => ({ runs: [], held: [] })),
        checkRun: vi.fn(async () => ({ ok: true as const })),
        keepDelivered: vi.fn(async () => kept[Math.min(n++, kept.length - 1)]),
        report: vi.fn(async () => ({ tellPerson: false })),
        keepTold: vi.fn(),
        keepHeldTold: vi.fn(),
        keepAsked: vi.fn(async () => true),
    };
}
const tell: TaskOutcome = {
    kind: 'result',
    result: { kind: 'tell', message: 'A payment failed.', needsYou: false, progress: {}, records: { raised: [failed('inv_00042')], held: [], complete: true } },
};
const ask: TaskOutcome = {
    kind: 'result',
    result: { kind: 'ask', ask: 'unsure', message: 'Is it done?', progress: {}, records: { raised: [failed('inv_00042')], held: [], complete: false }, names: ['Gas'] },
};
const kept = { outcome: 'waiting' as const, result: 'Is it done?', raised: [failed('inv_00042')] };

describe('a receipt waiting in the shared store', () => {
    it('is found by another server, which then neither runs the model nor says the message a second time', async () => {
        const { redis } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const task = run();
        // The first server said it, Orbit did not keep the receipt, and the server went away
        const first = api([false]);
        vi.mocked(first.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const sayFirst = vi.fn(async () => ({ ok: true as const, eventId: '$first' }));
        const one = new BrickRunner(first, { say: sayFirst }, { warn: vi.fn() }, { run: async () => tell }, store);
        await one.tick();
        await one.idle();
        expect(sayFirst).toHaveBeenCalledTimes(1);
        // The run is handed out again, to another server that knows nothing of it
        const second = api([true]);
        vi.mocked(second.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const model = vi.fn(async (): Promise<TaskOutcome> => tell);
        const saySecond = vi.fn(async () => ({ ok: true as const, eventId: '$second' }));
        const two = new BrickRunner(second, { say: saySecond }, { warn: vi.fn() }, { run: model }, store);
        await two.tick();
        await two.idle();
        expect(model).not.toHaveBeenCalled();
        expect(saySecond).not.toHaveBeenCalled();
        expect(second.keepDelivered).toHaveBeenCalledWith('occ-1', '$first', expect.objectContaining({ result: 'A payment failed.', raised: [failed('inv_00042')] }));
        expect(second.report).toHaveBeenCalledWith('occ-1', expect.objectContaining({ state: 'done', result: 'A payment failed.' }));
    });

    it('is dropped from the store once Orbit has it', async () => {
        const { redis, hashes } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const task = run();
        const orbit = api([false, true]);
        vi.mocked(orbit.claimDue).mockResolvedValue({ runs: [task], held: [] });
        const runner = new BrickRunner(orbit, { say: vi.fn(async () => ({ ok: true as const, eventId: '$first' })) }, { warn: vi.fn() }, { run: async () => tell }, store);
        await runner.tick();
        await runner.idle();
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(true);
        await runner.tick();
        await runner.idle();
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(false);
    });

    it('is dropped when the run is handed out again with its event id kept by Orbit', async () => {
        const { redis, hashes } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        await store.put('occ-1', { eventId: '$first', kept: { outcome: 'spoke', result: 'A payment failed.' } });
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(true);
        const task = dueRunOf({ ...run(), deliveredEventId: '$first', deliveredReport: { outcome: 'spoke', result: 'A payment failed.' } } as never)!;
        const orbit = api([true]);
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const runner = new BrickRunner(orbit, { say: vi.fn() }, { warn: vi.fn() }, { run: vi.fn() }, store);
        await runner.tick();
        await runner.idle();
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(false);
    });

    it('is also dropped from memory when the run is handed out again with its event id', async () => {
        // No store: this server's own memory holds the receipt, and a hand-out that carries the event id settles it
        const task = run();
        const orbit = api([false]);
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$first' }));
        const model = vi.fn(async (): Promise<TaskOutcome> => tell);
        const runner = new BrickRunner(orbit, { say }, { warn: vi.fn() }, { run: model });
        await runner.tick();
        await runner.idle();
        const kept2 = dueRunOf({ ...run(), deliveredEventId: '$first', deliveredReport: { outcome: 'spoke', result: 'A payment failed.' } } as never)!;
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [kept2], held: [] });
        await runner.tick();
        await runner.idle();
        // Orbit has the event now. If the receipt stayed behind, a later hand-out without it would be offered that old receipt and never run the model
        vi.mocked(model).mockClear();
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [run({ attempt: 3 })], held: [] });
        vi.mocked(model).mockResolvedValue({ kind: 'result', result: { kind: 'tell', message: 'Another.', needsYou: false, progress: {}, records: { raised: [failed('inv_00077')], held: [], complete: true } } });
        await runner.tick();
        await runner.idle();
        expect(model).toHaveBeenCalledTimes(1);
    });
});

describe('a receipt is written down before Orbit is asked, and never outlives 24 hours from the first time', () => {
    it('is in the store when Orbit is asked to keep a tracked message, and gone once Orbit has it', async () => {
        const { redis, hashes } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const task = run();
        const orbit = api([true]);
        const during: boolean[] = [];
        vi.mocked(orbit.keepDelivered).mockImplementation(async () => { during.push(hashes.has(RECEIPT_PREFIX + 'occ-1')); return true; });
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const runner = new BrickRunner(orbit, { say: vi.fn(async () => ({ ok: true as const, eventId: '$first' })) }, { warn: vi.fn() }, { run: async () => tell }, store);
        await runner.tick();
        await runner.idle();
        expect(during).toEqual([true]);
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(false);
    });

    it('does the same for a goal question', async () => {
        const { redis, hashes } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const goal = run({ kind: 'goal' });
        const orbit = api([true]);
        const during: boolean[] = [];
        vi.mocked(orbit.keepDelivered).mockImplementation(async () => { during.push(hashes.has(RECEIPT_PREFIX + 'occ-1')); return true; });
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [goal], held: [] });
        vi.mocked(orbit.report).mockResolvedValue({ tellPerson: false, askPerson: 'unsure' } as never);
        const runner = new BrickRunner(orbit, { say: vi.fn(async () => ({ ok: true as const, eventId: '$question' })) }, { warn: vi.fn() }, { run: async () => ask }, store);
        await runner.tick();
        await runner.idle();
        expect(during).toEqual([true]);
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(false);
        expect(orbit.keepAsked).toHaveBeenCalledTimes(1);
    });

    it('keeps the time it was first kept: a failed retry does not give it another 24 hours, and one past them is let go', async () => {
        const { redis, hashes, ttl } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const orbit = api([false]);
        const warn = vi.fn();
        const runner = new BrickRunner(orbit, { say: vi.fn() }, { warn }, { run: vi.fn() }, store);
        const t0 = Date.parse('2026-12-17T10:00:00Z');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
        await store.put('goal-1', { eventId: '$q1', kept, asked: true, since: t0 });
        expect(ttl.get(RECEIPT_PREFIX + 'goal-1')).toBe(RECEIPT_TTL_SECONDS);
        clock.mockReturnValue(t0 + 10 * 3600 * 1000);
        await runner.tick();
        expect(orbit.keepDelivered).toHaveBeenCalledTimes(1);
        expect(ttl.get(RECEIPT_PREFIX + 'goal-1')).toBe(RECEIPT_TTL_SECONDS - 10 * 3600);
        clock.mockReturnValue(t0 + 25 * 3600 * 1000);
        await runner.tick();
        expect(orbit.keepDelivered).toHaveBeenCalledTimes(1);
        expect(hashes.has(RECEIPT_PREFIX + 'goal-1')).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('let go'));
        clock.mockRestore();
    });
});

describe('what a message carries to the chat', () => {
    it('hands the check field (and nothing else of the extras) through the speaker to the bridge', async () => {
        const speak = vi.fn(async () => ({ ok: true as const, eventId: '$e' }));
        const speaker = brickSpeaker({ speakInDirectChat: speak } as never);
        const check = { v: 1 as const, runId: 'occ-1', itemId: 'item-1', items: [{ name: 'Gas' }], told: 'gas' };
        expect(await speaker.say('brick-1', '@p:example.test', 'Hi', 'txn-1', { check })).toEqual({ ok: true, eventId: '$e' });
        expect(speak).toHaveBeenCalledWith('brick-1', '@p:example.test', 'Hi', 'txn-1', { check });
        const refused = brickSpeaker({ speakInDirectChat: vi.fn(async () => ({ ok: false as const, reason: 'refused' })) } as never);
        expect(await refused.say('brick-1', '@p', 'Hi', 'txn-1')).toEqual({ ok: false, reason: 'unsure' });
    });

    it('records the offer in the event for one thing, and for nothing else', async () => {
        const offer = { tool: 'set_reminder', text: 'Look for the receipt', detail: '2026-12-18 09:00' };
        const sent: Array<Record<string, unknown> | undefined> = [];
        const say = vi.fn(async (_b: string, _u: string, _t: string, _txn: string, extra?: Record<string, unknown>) => { sent.push(extra); return { ok: true as const, eventId: '$e' }; });
        const outcome = (raised: Array<ReturnType<typeof failed>>, withOffer: boolean): TaskOutcome => ({
            kind: 'result',
            result: { kind: 'tell', message: 'A payment failed. Shall I look for the receipt?', needsYou: false, progress: {}, records: { raised, held: [], complete: true }, ...(withOffer ? { offer } : {}) } as never,
        });
        for (const one of [outcome([failed('inv_00042')], true), outcome([failed('inv_00042'), failed('inv_00043')], true), outcome([failed('inv_00042')], false)]) {
            const orbit = api([true]);
            vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [run()], held: [] });
            const runner = new BrickRunner(orbit, { say } as never, { warn: vi.fn() }, { run: async () => one });
            await runner.tick();
            await runner.idle();
        }
        expect((sent[0]?.check as { offer?: unknown }).offer).toEqual(offer);
        expect((sent[1]?.check as { offer?: unknown }).offer).toBeUndefined();
        expect((sent[2]?.check as { offer?: unknown }).offer).toBeUndefined();
    });

    it('takes an offer only as one reminder or one watch with its key words, and nothing that holds a secret', () => {
        expect(offerOf({ tool: 'set_reminder', text: ' Look  for the receipt ', detail: '2026-12-18 09:00' })).toEqual({ tool: 'set_reminder', text: 'Look for the receipt', detail: '2026-12-18 09:00' });
        expect(offerOf({ tool: 'set_goal', text: 'Buy a laptop', detail: 'x' })).toBeUndefined();
        expect(offerOf({ tool: 'set_watch', text: 'The flight', detail: '' , hours: 6 })).toBeUndefined();
        expect(offerOf({ tool: 'set_watch', text: 'x'.repeat(201), detail: 'cheaper', hours: 6 })).toBeUndefined();
        expect(offerOf({ tool: 'set_watch', text: 'The flight, password: Ab1x9z', detail: 'cheaper', hours: 6 })).toBeUndefined();
        // A watch says how often it looks; a reminder has no such number
        expect(offerOf({ tool: 'set_watch', text: 'The flight', detail: 'cheaper' })).toBeUndefined();
        expect(offerOf({ tool: 'set_watch', text: 'The flight', detail: 'cheaper', hours: 0 })).toBeUndefined();
        expect(offerOf({ tool: 'set_reminder', text: 'The flight', detail: '2026-12-18 09:00', hours: 6 })).toBeUndefined();
        expect(offerOf([])).toBeUndefined();
    });

    it('matches the arguments of a tool to the offer: the same words, and nothing else chosen by the model', () => {
        const watch = offerOf({ tool: 'set_watch', text: 'The flight', detail: 'the price drops', hours: 6 })!;
        const args = { text: 'the FLIGHT', speak_when: 'The price  drops', repeat: 'every_hours', hours: 6 };
        expect(offerMatches(watch, 'set_watch', args)).toBe(true);
        expect(offerMatches(watch, 'set_reminder', { text: 'The flight', when: 'the price drops' })).toBe(false);
        expect(offerMatches(watch, 'set_watch', { ...args, speak_when: 'always' })).toBe(false);
        expect(offerMatches(watch, 'set_watch', { ...args, hours: 1 })).toBe(false);
        expect(offerMatches(watch, 'set_watch', { ...args, repeat: 'every_day' })).toBe(false);
        expect(offerMatches(watch, 'set_watch', { ...args, when: '2026-12-18 09:00' })).toBe(false);
        expect(offerMatches(watch, 'set_watch', { ...args, time_zone: 'Asia/Kuwait' })).toBe(false);
        const reminder = offerOf({ tool: 'set_reminder', text: 'Pick up the car', detail: '2026-12-18 09:00' })!;
        expect(offerMatches(reminder, 'set_reminder', { text: 'pick up the car', when: '2026-12-18 09:00' })).toBe(true);
        expect(offerMatches(reminder, 'set_reminder', { text: 'pick up the car', when: '2026-12-18 09:00', repeat: 'none' })).toBe(true);
        expect(offerMatches(reminder, 'set_reminder', { text: 'pick up the car', when: '2026-12-18 09:00', repeat: 'every_day' })).toBe(false);
        expect(offerMatches(reminder, 'set_reminder', { text: 'pick up the car', when: '2026-12-18 09:00', in_minutes: 5 })).toBe(false);
    });

    it('shows an offer only when the message says its words', () => {
        const watch = offerOf({ tool: 'set_watch', text: 'The flight', detail: 'the price drops', hours: 6 })!;
        expect(offerShown(watch, 'Shall I watch the flight and tell you when the price drops, looking every 6 hours?')).toBe(true);
        expect(offerShown(watch, 'Shall I watch the flight and tell you when the price drops?')).toBe(false);
        expect(offerShown(watch, 'Shall I watch the flight and tell you when the price drops, every 16 hours?')).toBe(false);
        expect(offerShown(watch, 'Shall I look for the receipt?')).toBe(false);
    });
});

describe('a receipt store that fails', () => {
    function brokenStore(over: Partial<EvidenceRedis>) {
        const { redis } = fakeRedis();
        return new RedisReceipts(() => ({ ...redis, ...over }), { warn: vi.fn() });
    }

    it('never lets a run that cannot read the store start the model or say the message', async () => {
        const store = brokenStore({ hGetAll: async () => { throw new Error('down'); } });
        const task = run({ attempt: 2 });
        const orbit = api([true]);
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const model = vi.fn(async (): Promise<TaskOutcome> => tell);
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$second' }));
        const runner = new BrickRunner(orbit, { say }, { warn: vi.fn() }, { run: model }, store);
        await runner.tick();
        await runner.idle();
        expect(model).not.toHaveBeenCalled();
        expect(say).not.toHaveBeenCalled();
        expect(orbit.report).not.toHaveBeenCalled();
    });

    it('puts a receipt the store could not keep again on a later round', async () => {
        const { redis, hashes } = fakeRedis();
        let down = true;
        const store = new RedisReceipts(() => ({ ...redis, hSet: async (key: string, field: string, value: string) => { if (down) throw new Error('down'); return redis.hSet(key, field, value); } }), { warn: vi.fn() });
        const task = run();
        const orbit = api([false]);
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [task], held: [] });
        const runner = new BrickRunner(orbit, { say: vi.fn(async () => ({ ok: true as const, eventId: '$first' })) }, { warn: vi.fn() }, { run: async () => tell }, store);
        await runner.tick();
        await runner.idle();
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(false);
        down = false;
        await runner.tick();
        expect(hashes.has(RECEIPT_PREFIX + 'occ-1')).toBe(true);
    });
});

describe('the receipts of goal questions, offered again each round', () => {
    function askerWithReceipts(count: number, kept: boolean[]) {
        const { redis } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const orbit = api(kept);
        const runner = new BrickRunner(orbit, { say: vi.fn() }, { warn: vi.fn() }, { run: vi.fn() }, store);
        return { store, orbit, runner, seed: () => Promise.all(Array.from({ length: count }, (_, i) => store.put(`goal-${String(i).padStart(2, '0')}`, { eventId: `$q${i}`, kept, asked: true } as never))) };
    }

    it('never marks a goal asked while Orbit has not kept its receipt', async () => {
        const { orbit, runner, store } = askerWithReceipts(1, [false]);
        await store.put('goal-1', { eventId: '$q1', kept, asked: true });
        await runner.tick();
        await runner.tick();
        expect(orbit.keepDelivered).toHaveBeenCalledTimes(2);
        expect(orbit.keepAsked).not.toHaveBeenCalled();
        // Orbit has it at last: asked is confirmed once, after the receipt
        vi.mocked(orbit.keepDelivered).mockResolvedValue(true);
        await runner.tick();
        expect(orbit.keepAsked).toHaveBeenCalledTimes(1);
        expect(vi.mocked(orbit.keepDelivered).mock.invocationCallOrder[2]).toBeLessThan(vi.mocked(orbit.keepAsked!).mock.invocationCallOrder[0]);
    });

    it('offers no more than ten a round, and a failing one goes to the back so the rest get their turn', async () => {
        const { orbit, runner, store } = askerWithReceipts(0, [false]);
        for (let i = 0; i < 25; i++) await store.put(`goal-${String(i).padStart(2, '0')}`, { eventId: `$q${i}`, kept, asked: true });
        await runner.tick();
        expect(orbit.keepDelivered).toHaveBeenCalledTimes(10);
        const firstRound = vi.mocked(orbit.keepDelivered).mock.calls.map((call) => call[0]);
        vi.mocked(orbit.keepDelivered).mockClear();
        await runner.tick();
        const secondRound = vi.mocked(orbit.keepDelivered).mock.calls.map((call) => call[0]);
        expect(secondRound).toHaveLength(10);
        // The ones that failed went behind the others: nobody is offered twice while one has not been offered at all
        expect(secondRound.filter((id) => firstRound.includes(id))).toEqual([]);
    });

    it('settles a receipt another server left behind, and then drops it', async () => {
        const { orbit, runner, store } = askerWithReceipts(0, [true]);
        await store.put('goal-1', { eventId: '$q1', kept, asked: true });
        await runner.tick();
        expect(orbit.keepDelivered).toHaveBeenCalledWith('goal-1', '$q1', kept);
        expect(orbit.keepAsked).toHaveBeenCalledWith('goal-1');
        expect(await store.get('goal-1')).toBeNull();
    });

    it('keeps the question out of the store as asked only when the receipt did not take (the goal runs it through the same path)', async () => {
        const { redis, hashes } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const goal = run({ kind: 'goal' });
        const orbit = api([false]);
        vi.mocked(orbit.claimDue).mockResolvedValueOnce({ runs: [goal], held: [] });
        vi.mocked(orbit.report).mockResolvedValue({ tellPerson: false, askPerson: 'unsure' } as never);
        const runner = new BrickRunner(orbit, { say: vi.fn(async () => ({ ok: true as const, eventId: '$question' })) }, { warn: vi.fn() }, { run: async () => ask }, store);
        await runner.tick();
        await runner.idle();
        expect(JSON.parse(hashes.get(RECEIPT_PREFIX + 'occ-1')!.v)).toMatchObject({ eventId: '$question', asked: true });
    });
});

describe('the receipt store', () => {
    it('keeps a receipt as the shape this server writes, with a technical expiry, and reads only that shape back', async () => {
        const { redis, hashes, ttl } = fakeRedis();
        const store = new RedisReceipts(() => redis);
        const one: PendingReceipt = { eventId: '$e', kept: { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')], held: [failed('inv_00044')], complete: true }, report: { attempt: 1, state: 'done', outcome: 'spoke', result: 'A payment failed.' } as never };
        await store.put('occ-1', one);
        expect(ttl.get(RECEIPT_PREFIX + 'occ-1')).toBe(RECEIPT_TTL_SECONDS);
        expect(await store.get('occ-1')).toEqual(one);
        hashes.set(RECEIPT_PREFIX + 'bad-1', { v: JSON.stringify({ eventId: 5, kept: {} }) });
        hashes.set(RECEIPT_PREFIX + 'bad-2', { v: 'not json' });
        expect(await store.get('bad-1')).toBeNull();
        expect(await store.get('bad-2')).toBeNull();
        expect((await store.some(10)).map(([id]) => id)).toEqual(['occ-1']);
        await store.delete('occ-1');
        expect(await store.get('occ-1')).toBeNull();
    });

    it('says nothing, and breaks nothing, without Redis or when Redis fails', async () => {
        const none = new RedisReceipts(() => null);
        await none.put('occ-1', { eventId: '$e', kept: { outcome: 'spoke', result: 'x' } });
        expect(await none.get('occ-1')).toBeNull();
        expect(await none.some(5)).toEqual([]);
        const warn = vi.fn();
        const broken = new RedisReceipts(() => ({ ...fakeRedis().redis, hSet: async () => { throw new Error('down'); }, hGetAll: async () => { throw new Error('down'); }, hDel: async () => { throw new Error('down'); } }), { warn });
        await broken.put('occ-1', { eventId: '$e', kept: { outcome: 'spoke', result: 'x' } });
        await broken.delete('occ-1');
        // A store that cannot be read is never "nothing waits"
        await expect(broken.get('occ-1')).rejects.toThrow('down');
        expect(await broken.put('occ-1', { eventId: '$e', kept: { outcome: 'spoke', result: 'x' } })).toBe(false);
        expect(warn).toHaveBeenCalledTimes(3);
    });

    it('refuses a record that is not a receipt', () => {
        expect(receiptOf(null)).toBeNull();
        expect(receiptOf([])).toBeNull();
        expect(receiptOf({ eventId: '', kept: { outcome: 'spoke', result: 'x' } })).toBeNull();
        expect(receiptOf({ eventId: '$e', kept: { outcome: 'other', result: 'x' } })).toBeNull();
        expect(receiptOf({ eventId: '$e', kept: { outcome: 'spoke', result: 'x' } })).toMatchObject({ eventId: '$e' });
    });
});

describe('the receipt lookup a later read must make', () => {
    it('is still needed when the first read already named the thing and the same read is made again', () => {
        const reads = new CheckReads();
        const bill = [{ source: 'billing', ref: 'inv_1001', state: 'unpaid' }];
        // A first read that already names the thing and asks about its receipt: the same read again is not a later one
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'receipt inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'receipt inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
    });
});

describe('what a later read must ask to count as a receipt lookup', () => {
    it('is not met by an invoice lookup of another kind, and is met by a payment-status or receipt lookup, even one that finds nothing', () => {
        const bill = [{ source: 'billing', ref: 'inv_1001', state: 'unpaid' }];
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'unpaid' });
        reads.add(JSON.stringify({ invoice: { id: 'inv_1001', pdf: 'x' } }), 'billing', { query: 'invoice inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        // An id that itself holds a word proves nothing
        const odd = new CheckReads();
        const payment = [{ source: 'billing', ref: 'payment_1001', state: 'failed' }];
        odd.add(JSON.stringify({ items: [{ id: 'payment_1001' }] }), 'billing', { query: 'unpaid' });
        odd.add(JSON.stringify({ item: { id: 'payment_1001' } }), 'billing', { query: 'payment_1001' });
        expect(odd.needsReceiptLookup(payment)).toBe(true);
        // "unpaid" is not "paid": another invoice search stays another invoice search
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'unpaid invoice inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        // An invoice status is not a payment status
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'invoice draft status inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        reads.add(JSON.stringify({ payments: [] }), 'billing', { query: 'payment status of inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(false);
    });
});

describe('a page that says there is more', () => {
    it('is complete when the token it gave was followed, and stays incomplete without a token to follow', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042' }], has_more: true, nextPageToken: 'page-two' }), 'billing', { query: 'unpaid' });
        expect(reads.incomplete).toBe(true);
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00043' }] }), 'billing', { query: 'unpaid', pageToken: 'page-two' });
        expect(reads.incomplete).toBe(false);
        // A token's value used for something else is not following the page
        const other = new CheckReads();
        other.add(JSON.stringify({ invoices: [], nextPageToken: 'page-two' }), 'billing', {});
        other.add(JSON.stringify({ invoices: [] }), 'billing', { query: 'page-two' });
        expect(other.incomplete).toBe(true);
        other.add(JSON.stringify({ invoices: [] }), 'billing', { cursor: 'page-two' });
        expect(other.incomplete).toBe(false);
        const none = new CheckReads();
        none.add(JSON.stringify({ invoices: [], hasMore: true }), 'billing', {});
        none.add(JSON.stringify({ invoices: [] }), 'billing', { pageToken: 'nothing' });
        expect(none.incomplete).toBe(true);
    });
});

describe('references dropped at the limit', () => {
    it('are never taken for repeats: a 51st distinct reference after fifty repeats is reported', () => {
        const rows = Array.from({ length: MAX_RAISED + 1 }, (_, i) => ({ source: 'billing', ref: 'inv_' + String(10000 + i), state: 'failed' }));
        const task = run({ kind: 'watch', checkpoint: { lastCompleteAt: at, told: rows.slice(0, MAX_RAISED).map((one) => ({ ...one, toldState: one.state, toldAt: at, settlement: 'open', remindAt: null })) } });
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: rows.map((one) => ({ id: one.ref })) }), 'billing', {});
        const args = { result: 'tell_them', message: 'All of them.', raised: rows };
        const parsed = readFinish(args, 'watch');
        if ('error' in parsed) throw new Error(parsed.error);
        expect(decideCheck(task, parsed.result, reads, args, false)).not.toMatchObject({ kind: 'nothing_new' });
    });
});

// Keeps the DueRun import honest.
const _task: DueRun | null = null;
void _task;
