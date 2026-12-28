/**
 * A goal never closes against a later receipt, a long message never loses news that then counts as told, and a run handed out again after a
 * restart still reports everything it saw. Every id, state and word below is MADE UP.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import type { Checkpoint } from '../server/BrickCheckRecords';
import { BrickRunner, dueRunOf, type BrickRunnerApi, type DueRun, type TaskOutcome } from '../server/BrickRunner';
import { ModelTaskRunner, type TaskBrick } from '../server/BrickTaskModel';
import { FINISH_CHECK_TOOL, READ_PAGE_TOOL } from '../server/BrickTaskRun';

const INCOMPLETE = "I couldn't check everything this time.";

const run = (over: Partial<DueRun> = {}): DueRun => ({
    runId: 'run-1',
    itemId: 'item-1',
    brickId: 'brick-1',
    userId: 'sara-uuid',
    matrixUserId: '@sara:matrix.test',
    kind: 'watch',
    words: 'Tell me about my shipments',
    condition: null,
    outcome: null,
    steps: [],
    statusLine: null,
    timeZone: 'Asia/Kuwait',
    dueAt: '2026-12-07T09:00:00.000Z',
    late: false,
    fresh: false,
    attempt: 1,
    deliveredEventId: null,
    deliveredReport: null,
    ...over,
});

const brick: TaskBrick = { name: 'Brick', instructions: 'You are Brick.', providerId: 'universe-ai', deleted: false };

/** A model that ends the check with each of `finishes` in turn until one is accepted. */
async function ends(page: unknown, finishes: Array<Record<string, unknown>>, over: Partial<DueRun> = {}) {
    const answers: string[] = [];
    const runner = new ModelTaskRunner({
        ai: {
            runBrickTask: vi.fn(async (opts: any) => {
                await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/invoices' });
                for (const finish of finishes) {
                    const answer = await opts.runTool(FINISH_CHECK_TOOL, finish);
                    answers.push(answer);
                    if (!answer.includes('"error"')) return { ended: 'final' };
                }
                return { ended: 'steps' };
            }),
        } as never,
        brick: async () => brick,
        readPage: async () => page as Record<string, unknown>,
    });
    const outcome = await runner.run(run(over), async () => true);
    return { outcome, answers };
}

const thing = (ref: string, state?: string) => ({ source: 'billing', ref, ...(state ? { state } : {}) });

/** The goal stays open and its person is asked, in the model's own words. */
const asked = (message: string) => ({ kind: 'result', result: expect.objectContaining({ kind: 'ask', ask: 'unsure', askAgain: true, message }) });

describe('a goal the check finds reached', () => {
    const goal = { kind: 'goal' as const };
    const reached = (raised: unknown[] = []) => ({ result: 'reached', message: 'Your visa is issued.', evidence: 'The visa page', raised, complete: true });

    it.each([
        ['a web page', { title: 'Visa', content: 'Your visa was issued.' }, []],
        ['an App record that says done', { rows: [{ id: 'V-77812', status: 'approved' }] }, [thing('V-77812', 'approved')]],
        ['an App record that says otherwise', { rows: [{ id: 'V-77812', status: 'rejected' }] }, [thing('V-77812', 'issued')]],
    ])('asks the person, never closing on its own, over %s', async (_name, page, raised) => {
        const { outcome, answers } = await ends(page, [reached(raised)], goal);
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toEqual(asked('Your visa is issued.'));
    });

    it('does not even ask when it read nothing at all', async () => {
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(FINISH_CHECK_TOOL, reached());
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({}),
        });
        expect(await runner.run(run(goal), async () => true)).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });
});

describe('a found goal that could not be read whole, or against a later receipt', () => {
    const goal = { kind: 'goal' as const };
    const reached = (raised: unknown[] = []) => ({ result: 'reached', message: 'Your invoice is paid.', evidence: 'The receipt', raised, complete: true });

    it('asks, and says it could not check everything, when the App answered in pages', async () => {
        const page = { rows: [{ id: 'V-77812', status: 'paid' }], nextPageToken: 'more' };
        for (const raised of [[], [thing('V-77812', 'paid')]]) {
            const { outcome } = await ends(page, [reached(raised)], goal);
            expect(outcome).toEqual(asked(`Your invoice is paid.\n${INCOMPLETE}`));
        }
    });

    it('says under the question what the latest receipt says', async () => {
        const page = { receipts: [{ id: 'inv_00042', status: 'reversed', date: '2026-12-22' }] };
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), reached([thing('inv_00042', 'paid')])], goal);
        expect(outcome).toEqual(asked('Your invoice is paid.\nThe payment was reversed.'));
    });
});

describe('the line under a found goal’s question', () => {
    const receipts = (a: string, b: string) => ({ receipts: [{ id: 'inv_00042', status: a, date: '2026-12-22' }, { id: 'inv_00043', status: b, date: '2026-12-22' }] });
    const finish = (held: string) => ({ result: 'reached', message: 'Your invoice is paid.', evidence: 'The receipt', raised: [thing('inv_00042', 'paid')], held: [thing('inv_00043', held)], complete: true });

    it.each([['reversed', 'paid', 'due', 'Your invoice is paid.\nThe payment was reversed.'], ['paid', 'reversed', 'paid', 'Your invoice is paid.']])(
        'speaks of the thing asked about (%s), not of another it held back (%s)',
        async (mine, other, said_, message) => {
            const { outcome } = await ends(receipts(mine, other), [finish(said_), finish(said_)], { kind: 'goal' });
            expect(outcome).toEqual(asked(message));
        }
    );
});

describe('a line under the question that pushes the news off the end', () => {
    it('records nothing as told from those words, and writes the things under them', async () => {
        const page = { receipts: [{ id: 'inv_00042', status: 'reversed', date: '2026-12-22' }] };
        const words = 'x'.repeat(1175) + ' Shipment arrived.';
        const finish = { result: 'reached', message: words, evidence: 'The receipt', raised: [{ ...thing('inv_00042', 'paid'), detail: 'Invoice 42.' }], complete: true };
        const { outcome } = await ends(page, [finish, finish], { kind: 'goal' });
        if (outcome.kind !== 'result' || outcome.result.kind !== 'ask') throw new Error('not asked');
        expect(outcome.result.message.length).toBeLessThanOrEqual(1200);
        expect(outcome.result.message.endsWith('\nThe payment was reversed.')).toBe(true);
        expect(outcome.result.records).toMatchObject({ raised: [], complete: false });
    });
});

describe('receipts with and without a time', () => {
    const inOrder = (...rows: Array<Record<string, unknown>>) => ({ receipts: rows.map((row) => ({ id: 'inv_00042', ...row })) });
    const paid = { status: 'paid', date: '2026-12-20' };
    const reversed = { status: 'reversed', date: '2026-12-22' };
    const unplaced = { status: 'reversed' };
    const finish = { result: 'reached', message: 'Your invoice is paid.', evidence: 'The receipt', raised: [thing('inv_00042', 'paid')], complete: true };

    it.each([
        ['the undated one first', inOrder(paid, unplaced, reversed)],
        ['the undated one last', inOrder(paid, reversed, unplaced)],
    ])('takes the latest dated state when an undated one agrees with it, %s', async (_name, page) => {
        const { outcome } = await ends(page, [finish, finish], { kind: 'goal' });
        expect(outcome).toEqual(asked('Your invoice is paid.\nThe payment was reversed.'));
    });

    it('does not put the first payment time over a later change of state', async () => {
        const page = inOrder(
            { status: 'paid', paid_at: '2026-12-20', created_at: '2026-12-20' },
            { status: 'reversed', paid_at: '2026-12-20', updated_at: '2026-12-22', created_at: '2026-12-22' }
        );
        const { outcome } = await ends(page, [finish, finish], { kind: 'goal' });
        expect(outcome).toEqual(asked('Your invoice is paid.\nThe payment was reversed.'));
    });
});

describe('receipts that disagree and cannot be put in order', () => {
    const rows = (...list: Array<Record<string, unknown>>) => ({ receipts: list.map((row) => ({ id: 'inv_00042', ...row })) });
    const watch = (state: string) => ({ lastCompleteAt: null, told: [{ source: thing('inv_00042').source, ref: 'inv_00042', state, toldState: state, toldAt: '2026-12-20T00:00:00.000Z', settlement: 'open' as const, remindAt: null }] });
    const still = { result: 'nothing_new', held: [thing('inv_00042', 'paid')], complete: true };

    it('never holds back a dated reversal because a record with no time says paid', async () => {
        const { outcome } = await ends(rows({ status: 'paid' }, { status: 'reversed', date: '2026-12-22' }), [still, still], { kind: 'watch', checkpoint: watch('paid') });
        if (outcome.kind !== 'result' || outcome.result.kind !== 'tell') throw new Error('not told');
        expect(outcome.result.message).toBe('The payment was reversed.');
        expect(outcome.result.records).toMatchObject({ complete: false });
    });

    it('does not call the money fine on a dated paid when a record with no time says otherwise, nor the check complete', async () => {
        const { outcome } = await ends(rows({ status: 'reversed' }, { status: 'paid', date: '2026-12-22' }), [still], { kind: 'watch', checkpoint: watch('paid') });
        if (outcome.kind !== 'result' || !('records' in outcome.result)) throw new Error('no records');
        expect(outcome.result.records).toMatchObject({ held: [thing('inv_00042', 'paid')], complete: false });
    });
});

describe('money given back, under a found goal’s question', () => {
    it.each([['refunded', 'The payment was refunded.'], ['disputed', 'The payment is disputed.']])('says a payment was %s in those words', async (flag, line) => {
        const page = { receipts: [{ id: 'inv_00042', status: 'paid', [flag]: true, date: '2026-12-22' }] };
        const finish = { result: 'reached', message: 'Your invoice is paid.', evidence: 'The receipt', raised: [thing('inv_00042', 'paid')], complete: true };
        const { outcome } = await ends(page, [finish, finish], { kind: 'goal' });
        expect(outcome).toEqual(asked(`Your invoice is paid.\n${line}`));
    });
});

describe('what a watch already told', () => {
    const receipt = (status: string, date: string, id = 'inv_00042') => ({ id, status, date });
    const told = (state: string) => ({ lastCompleteAt: null, told: [{ source: thing('inv_00042').source, ref: 'inv_00042', state, toldState: state, toldAt: '2026-12-20T00:00:00.000Z', settlement: 'open' as const, remindAt: null }] });

    it.each([['due', 'due', 'bill'], ['paid', 'settled', 'paid']])('does not tell again a thing told as %s when the receipt says %s and the model %s', async (was, receipts, said_) => {
        const page = { receipts: [receipt(receipts, '2026-12-20')] };
        const still = { result: 'nothing_new', held: [thing('inv_00042', said_)], complete: true };
        const { outcome } = await ends(page, [still], { kind: 'watch', checkpoint: told(was) });
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'nothing_new', records: { held: [thing('inv_00042', was)] } } });
    });

    it('holds a thing under the word on record when the receipt now says the same in another word', async () => {
        const page = { receipts: [receipt('settled', '2026-12-20')] };
        const still = { result: 'nothing_new', held: [thing('inv_00042', 'paid')], complete: true };
        const { outcome } = await ends(page, [still], { kind: 'watch', checkpoint: told('paid') });
        if (outcome.kind !== 'result') throw new Error('no result');
        expect('records' in outcome.result && outcome.result.records?.held).toEqual([thing('inv_00042', 'paid')]);
    });

    it('says it could not check, and does not fail, when the last round reports a bill it had not looked up again', async () => {
        const answers: string[] = [];
        const apps = { open: async () => ({ has: (name: string) => name === 'mail', call: async (_name: string, _args: unknown, from: (id: string) => void) => { from('billing'); return JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'unpaid', date: '2026-12-20' }] }); }, waiting: () => false, drafts: () => 0, showDrafts: async () => {}, definitions: [] }) };
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool('mail', {});
                    answers.push(await opts.runTool(FINISH_CHECK_TOOL, { result: 'tell_them', message: 'A bill.', raised: [thing('inv_00042', 'unpaid')], complete: true }, true));
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({}),
            apps: apps as never,
        });
        const outcome = await runner.run(run(), async () => true);
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('still shows the drafts of a look that ran out of steps before it finished', async () => {
        const showDrafts = vi.fn(async () => {});
        for (const ended of ['steps', 'no_tool']) {
            const apps = { open: async () => ({ has: () => true, call: async () => '{}', waiting: () => false, drafts: () => 7, showDrafts, definitions: [] }) };
            const runner = new ModelTaskRunner({ ai: { runBrickTask: vi.fn(async () => ({ ended })) } as never, brick: async () => brick, readPage: async () => ({}), apps: apps as never });
            const outcome = await runner.run(run(), async () => true);
            expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'nothing_new' } });
            if (outcome.kind !== 'result') throw new Error('no result');
            await outcome.drafts?.();
        }
        expect(showDrafts).toHaveBeenCalledTimes(2);
    });

    it('says there may be more when it could only finish on its last step with drafts written', async () => {
        const apps = { open: async () => ({ has: () => true, call: async () => '{}', waiting: () => false, drafts: () => 7, showDrafts: async () => {}, definitions: [] }) };
        const finishing = (last: boolean) => new ModelTaskRunner({
            ai: { runBrickTask: vi.fn(async (opts: any) => {
                expect(opts.closeOnLast()).toBe(true);
                await opts.runTool('finish_check', { result: 'nothing_new', complete: true }, last);
                return { ended: 'final' };
            }) } as never,
            brick: async () => brick, readPage: async () => ({}), apps: apps as never,
        });
        const cut = await finishing(true).run(run(), async () => true);
        expect(cut).toMatchObject({ kind: 'result', more: true });
        expect(JSON.stringify(cut)).not.toContain('"complete":true');
        const whole = await finishing(false).run(run(), async () => true);
        expect(whole).toMatchObject({ kind: 'result' });
        expect(whole).not.toHaveProperty('more');
    });

    it('takes a payment marked as given back as refunded, whatever status it keeps', async () => {
        const page = { receipts: [{ id: 'inv_00042', status: 'paid', refunded: true, date: '2026-12-22' }] };
        const still = { result: 'nothing_new', held: [thing('inv_00042', 'paid')], complete: true };
        const { outcome } = await ends(page, [still, still], { kind: 'watch', checkpoint: told('paid') });
        expect(JSON.stringify(outcome)).toContain('refunded');
    });
});

describe('a long message', () => {
    const page = { shipments: [{ id: 'shp_00001' }, { id: 'shp_00002' }] };
    const open: Checkpoint = {
        lastCompleteAt: '2026-12-06T07:55:00.000Z',
        told: [{ source: 'billing', ref: 'shp_00001', state: 'seen', toldState: 'seen', toldAt: '2026-12-06T08:00:00.000Z' }],
    };
    const briefing = { kind: 'schedule' as const, checkpoint: open };
    const footer = 'Still open: Item from 11:00 AM';
    const fresh = { ...thing('shp_00002', 'seen'), name: 'Shipment', detail: 'Critical shipment arrived.' };
    const tell = (message: string, raised: unknown[]) => ({ result: 'tell_them', message, raised, complete: true });
    const words = (length: number) => 'x'.repeat(length);
    const said = (outcome: TaskOutcome) => {
        if (outcome.kind !== 'result' || outcome.result.kind !== 'tell') throw new Error(`not told: ${JSON.stringify(outcome)}`);
        return outcome.result;
    };

    it('says that news is left over when not every item fitted, so a watch is not ended by it', async () => {
        const long = (ref: string) => ({ ...thing(ref, 'seen'), name: 'Shipment', detail: 'y'.repeat(290) });
        const rows = Array.from({ length: 6 }, (_one, index) => long(`shp_1000${index}`));
        const many = { shipments: rows.map((row) => ({ id: row.ref })) };
        const { outcome } = await ends(many, [{ result: 'tell_them', message: words(2000), raised: rows, complete: true }, { result: 'tell_them', message: words(2000), raised: rows, complete: true }]);
        const result = said(outcome);
        expect(result.records?.raised.length).toBeLessThan(6);
        expect(result.records?.raised.length).toBeGreaterThan(0);
        expect(result.more).toBe(true);
    });

    it('keeps a watch on when a cut message could carry none of its new things, and lists them the next time, so it never repeats for good', async () => {
        const bare = Array.from({ length: 6 }, (_one, index) => thing(`shp_1000${index}`, 'seen'));
        const all = { shipments: bare.map((row) => ({ id: row.ref })) };
        const finish = [tell(words(2000), bare), tell(words(2000), bare)];
        const first = said((await ends(all, finish)).outcome);
        expect(first.records?.raised).toEqual([]);
        expect(first.more).toBe(true);
        const history = { lastRun: { at: '2026-12-07T07:00:00.000Z', outcome: 'partial' as const, complete: false }, lastMessage: { at: '2026-12-07T08:00:00.000Z', result: 'x' } };
        const again = said((await ends(all, finish, { history })).outcome);
        expect(again.records?.raised.map((one) => one.ref)).toEqual(bare.map((one) => one.ref));
        expect(again.message.endsWith('\nNew item · seen')).toBe(true);
        expect(again.message.length).toBeLessThanOrEqual(1200);
        expect(again).not.toHaveProperty('more');
    });

    it('keeps a watch on one more time when its cut message named nothing, and no longer', async () => {
        const finish = [tell(words(2000), []), tell(words(2000), [])];
        expect(said((await ends(page, finish)).outcome).more).toBe(true);
        const history = { lastRun: { at: '2026-12-07T07:00:00.000Z', outcome: 'partial' as const, complete: false }, lastMessage: { at: '2026-12-07T08:00:00.000Z', result: 'x' } };
        expect(said((await ends(page, finish, { history })).outcome)).not.toHaveProperty('more');
    });

    it('takes what was told out before the report’s limit, so things past it are still reached', async () => {
        const rows = Array.from({ length: 60 }, (_one, index) => ({ ...thing(`shp_2${String(index).padStart(4, '0')}`, 'seen'), name: 'Shipment', detail: `Box ${index}.` }));
        const all = { shipments: rows.map((row) => ({ id: row.ref })) };
        const told = rows.slice(0, 55).map(({ source, ref, state }) => ({ source, ref, state, toldState: state, toldAt: '2026-12-06T08:00:00.000Z' }));
        const { outcome } = await ends(all, [tell('Five more arrived.', rows), tell('Five more arrived.', rows)], { checkpoint: { lastCompleteAt: null, told } });
        const result = said(outcome);
        expect(result.records?.raised.map((one) => one.ref)).toEqual(rows.slice(55).map((row) => row.ref));
        expect(result).not.toHaveProperty('more');
    });

    const spoken = { lastRun: { at: '2026-12-07T08:00:00.000Z', outcome: 'partial' as const, complete: false }, lastMessage: { at: '2026-12-07T08:00:00.000Z', result: 'One shipment arrived.' } };

    it('does not keep a watch on twice over an App that always answers in pages', async () => {
        const read = { ...page, has_more: true };
        const second = said((await ends(read, [tell('Another shipment arrived.', [fresh])], { history: spoken })).outcome);
        expect(second).not.toHaveProperty('more');
    });

    it('takes a look that found nothing new as the one more look, not as a check that failed', async () => {
        const read = { ...page, has_more: true };
        const { outcome } = await ends(read, [{ result: 'nothing_new', held: [thing('shp_00001', 'seen')], complete: false }], { history: spoken, checkpoint: open });
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'nothing_new' } });
    });

    it.each([
        ['the check says it did not read everything', page, false],
        ['the App answer was paged', { ...page, has_more: true }, true],
    ])('keeps a watch on when %s', async (_name, read, complete) => {
        const result = said((await ends(read, [{ ...tell('One shipment arrived.', [fresh]), complete }])).outcome);
        expect(result.message).toContain(INCOMPLETE);
        expect(result.records?.raised).toEqual([thing('shp_00002', 'seen')]);
        expect(result.more).toBe(true);
    });

    it('records the lines written under a cut message as told, so the next check gets further and then stops', async () => {
        const rows = [fresh, thing('shp_00001', 'seen')].map((one) => ({ ...one }));
        const first = said((await ends(page, [tell(words(2000), rows), tell(words(2000), rows)])).outcome);
        expect(first.records?.raised).toEqual([thing('shp_00002', 'seen')]);
        expect(first.message).toContain('Critical shipment arrived.');
        expect(first.more).toBe(true);
        const after: Checkpoint = { lastCompleteAt: null, told: [{ source: 'billing', ref: 'shp_00002', state: 'seen', toldState: 'seen', toldAt: '2026-12-07T08:00:00.000Z' }] };
        const next = said((await ends(page, [tell(words(2000), rows), tell(words(2000), rows)], { checkpoint: after })).outcome);
        expect(next).not.toHaveProperty('more');
    });

    it('says that more is left when more things were listed than one report keeps', async () => {
        const rows = Array.from({ length: 51 }, (_one, index) => thing(`shp_${20000 + index}`, 'seen'));
        const { outcome } = await ends({ shipments: rows.map((row) => ({ id: row.ref })) }, [tell('New shipments.', rows)]);
        expect(said(outcome).more).toBe(true);
    });

    const shipment = (index: number) => ({ ...thing(`shp_${30000 + index}`, 'seen'), name: 'Shipment', detail: `Box ${index}.` });
    const toldOf = (rows: ReturnType<typeof shipment>[]): Checkpoint => ({ lastCompleteAt: null, told: rows.map(({ source, ref, state }) => ({ source, ref, state, toldState: state, toldAt: '2026-12-06T08:00:00.000Z' })) });
    const reading = (rows: ReturnType<typeof shipment>[]) => ({ shipments: rows.map((row) => ({ id: row.ref })) });

    it('reaches a new thing listed after a hundred that were already told', async () => {
        const rows = Array.from({ length: 101 }, (_one, index) => shipment(index));
        const finish = tell('One more arrived.', rows);
        const result = said((await ends(reading(rows), [finish, finish], { kind: 'watch', checkpoint: toldOf(rows.slice(0, 100)), history: spoken })).outcome);
        expect(result.records?.raised).toEqual([thing('shp_30100', 'seen')]);
        expect(result.message).toContain('Box 100.');
        expect(result).not.toHaveProperty('more');
    });

    it('does not end a watch on a list longer than it looks at, when nothing it looked at is new', async () => {
        const old = shipment(0);
        const rows = [...Array.from({ length: 5000 }, () => old), shipment(1)];
        const finish = tell('One more arrived.', rows);
        const { outcome } = await ends(reading(rows), [finish, finish], { kind: 'watch', checkpoint: toldOf([old]), history: spoken });
        expect(outcome).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('reaches a new thing listed after more told ones than Orbit hands back', async () => {
        const rows = Array.from({ length: 601 }, (_one, index) => shipment(index));
        const finish = tell('One more arrived.', rows);
        const result = said((await ends(reading(rows), [finish, finish], { kind: 'watch', checkpoint: toldOf(rows.slice(0, 600)), history: spoken })).outcome);
        expect(result.records?.raised).toEqual([thing('shp_30600', 'seen')]);
    });

    it.each([
        ['a new thing is listed as already told, past what one report keeps', 101, (rows: ReturnType<typeof shipment>[]) => ({ ...tell('One more arrived.', []), held: rows })],
        ['the id of the new thing was not read', 100, (rows: ReturnType<typeof shipment>[]) => tell('One more arrived.', rows)],
    ])('keeps a watch on when it could match nothing to say: %s', async (_name, readRows, finishing) => {
        const rows = Array.from({ length: 101 }, (_one, index) => shipment(index));
        const over = { kind: 'watch' as const, checkpoint: toldOf(rows.slice(0, 100)) };
        const finish = finishing(rows);
        const first = said((await ends(reading(rows.slice(0, readRows)), [finish, finish], over)).outcome);
        expect(first.message).toBe('I could not match every item to its original reference.');
        expect(first.more).toBe(true);
        const next = (await ends(reading(rows.slice(0, readRows)), [finish, finish], { ...over, history: spoken })).outcome;
        expect(next).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('says nothing is left over for a message that went out whole', async () => {
        const { outcome } = await ends(page, [tell('Your shipment arrived.', [fresh])]);
        expect(said(outcome)).not.toHaveProperty('more');
    });

    it('keeps the model’s words when they fit with the footer exactly', async () => {
        const message = words(1200 - footer.length - 1);
        const result = said((await ends(page, [tell(message, [fresh])], briefing)).outcome);
        expect(result.message).toBe(`${message}\n${footer}`);
    });

    it('records no complete look when a briefing stays too long, whatever lines go out', async () => {
        const long = tell(`${words(1300)} The office is closed tomorrow.`, [fresh]);
        const result = said((await ends(page, [long, long], briefing)).outcome);
        expect(result.records?.complete).toBe(false);
    });

    it('records no complete look when the words were cut and nothing was listed', async () => {
        const long = { result: 'tell_them', message: `${words(1300)} Server is down.`, complete: true };
        const result = said((await ends(page, [long, long])).outcome);
        expect(result.records?.complete).toBe(false);
    });

    it('writes what a watch’s cut words lost under them, since it ends once it speaks', async () => {
        const long = { result: 'tell_them', message: words(1300), raised: [fresh, thing('shp_00001', 'seen')], complete: true };
        const result = said((await ends(page, [long, long], { kind: 'watch', condition: 'It arrives' })).outcome);
        expect(result.message).toHaveLength(1200);
        expect(result.message.endsWith('\nCritical shipment arrived.')).toBe(true);
    });

    it('drops the footer and keeps every word when only the footer is over, one character over', async () => {
        const message = words(1200 - footer.length);
        const result = said((await ends(page, [tell(message, [fresh])], briefing)).outcome);
        expect(result.message).toBe(message);
        expect(result.records?.raised).toEqual([thing('shp_00002', 'seen')]);
    });

    it('asks once for a shorter message before anything is cut', async () => {
        const { outcome, answers } = await ends(page, [tell(words(1300), [fresh]), tell('All arrived.', [fresh])]);
        expect(answers[0]).toContain('longer than 1200 characters');
        expect(said(outcome).message).toBe('All arrived.');
    });

    it('keeps the words and records nothing as told when a new item has nothing to say for itself', async () => {
        const long = tell(words(1300), [thing('shp_00002', 'seen')]);
        const result = said((await ends(page, [long, long])).outcome);
        expect(result.message).toBe(words(1200));
        expect(result.records).toMatchObject({ raised: [], complete: false });
    });

    it('writes the things under the question of a found goal that is still too long, since they may close it on it', async () => {
        const long = { result: 'reached', message: `${words(1300)}`, evidence: 'Both arrived', raised: [fresh], complete: true };
        const { outcome } = await ends(page, [long, long], { kind: 'goal' });
        if (outcome.kind !== 'result' || outcome.result.kind !== 'ask') throw new Error('not asked');
        expect(outcome.result.message).toHaveLength(1200);
        expect(outcome.result.message.endsWith('\nCritical shipment arrived.')).toBe(true);
    });

    it('writes whole item lines when the model’s message stays longer than a message holds, footer or not', async () => {
        const long = tell(`${words(1300)} Critical shipment arrived.`, [fresh]);
        const result = said((await ends(page, [long, long])).outcome);
        expect(result.message).toBe('Critical shipment arrived.');
        expect(result.records?.raised).toEqual([thing('shp_00002', 'seen')]);
    });

    it('keeps the words and drops the footer when there is no new item', async () => {
        const message = words(1200);
        const result = said((await ends(page, [tell(message, [])], briefing)).outcome);
        expect(result.message).toBe(message);
    });

    it('records nothing as told from a question that was cut', async () => {
        const ask = { result: 'ask_them', ask: 'unsure', message: words(1300), raised: [fresh], complete: true };
        const { outcome } = await ends(page, [ask, ask], { kind: 'goal' });
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'ask', records: { raised: [], complete: false } } });
    });
});

describe('a run handed out again after a restart', () => {
    const kept = {
        outcome: 'spoke' as const,
        result: 'A payment failed.',
        raised: [thing('inv_00042', 'failed')],
        held: [thing('inv_00044', 'failed')],
        complete: true,
    };

    it('reports what it left out and that it looked at everything', async () => {
        const due = dueRunOf({ ...run(), deliveredEventId: '$e1', deliveredReport: kept });
        expect(due?.deliveredReport).toEqual(kept);
        const report = vi.fn(async () => ({ tellPerson: false }));
        const api = { claimDue: async () => ({ runs: [due!], held: [], failed: [] }), checkRun: vi.fn(), report } as unknown as BrickRunnerApi;
        const runner = new BrickRunner(api, { say: vi.fn() } as never, { warn: vi.fn() }, { run: vi.fn() });
        await runner.tick();
        await runner.idle();
        expect(report).toHaveBeenCalledWith('run-1', { ...kept, attempt: 1, state: 'done' });
    });
});


describe('a run handed out again whose earlier words are what is in the chat', () => {
    async function retried(sameThings: boolean) {
        const due = dueRunOf({ ...run(), attempt: 2 })!;
        const report = vi.fn(async () => ({ tellPerson: false }));
        const keepDelivered = vi.fn(async () => true);
        const api = { claimDue: async () => ({ runs: [due], held: [], failed: [] }), checkRun: async () => ({ ok: true }), report, keepDelivered } as unknown as BrickRunnerApi;
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$old', earlier: { words: 'One payment failed.', sameThings } }));
        const records = { raised: [thing('inv_00042', 'failed')], held: [], complete: true };
        const model = { run: vi.fn(async () => ({ kind: 'result' as const, result: { kind: 'tell' as const, message: 'Two payments failed.', progress: {}, records } })) };
        const runner = new BrickRunner(api, { say } as never, { warn: vi.fn() }, model as never);
        await runner.tick();
        await runner.idle();
        expect(say).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'Two payments failed.', 'brick-run:run-1', expect.objectContaining({ again: true }));
        return { report, keepDelivered };
    }

    it('keeps none of its own as told or looked at, gives the words that are there, and keeps a watch on', async () => {
        const { report, keepDelivered } = await retried(false);
        const left = { outcome: 'spoke', result: 'One payment failed.', more: true };
        expect(keepDelivered).toHaveBeenCalledWith('run-1', '$old', left);
        expect(report).toHaveBeenCalledWith('run-1', { attempt: 2, state: 'done', ...left });
    });

    it('reports the words that are there also when Orbit takes the delivery only later', async () => {
        const due = dueRunOf({ ...run(), attempt: 2 })!;
        const report = vi.fn(async () => ({ tellPerson: false }));
        const keepDelivered = vi.fn(async () => true).mockResolvedValueOnce(false);
        const api = { claimDue: async () => ({ runs: [due], held: [], failed: [] }), checkRun: async () => ({ ok: true }), report, keepDelivered } as unknown as BrickRunnerApi;
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$old', earlier: { words: 'One payment failed.', sameThings: true } }));
        const records = { raised: [thing('inv_00042', 'failed')], held: [], complete: true };
        const model = { run: vi.fn(async () => ({ kind: 'result' as const, result: { kind: 'tell' as const, message: 'Two payments failed.', progress: {}, records } })) };
        const runner = new BrickRunner(api, { say } as never, { warn: vi.fn() }, model as never);
        for (let round = 0; round < 2; round += 1) {
            await runner.tick();
            await runner.idle();
        }
        expect(model.run).toHaveBeenCalledTimes(1);
        expect(report).toHaveBeenCalledWith('run-1', expect.objectContaining({ result: 'One payment failed.' }));
        expect(report).not.toHaveBeenCalledWith('run-1', expect.objectContaining({ result: 'Two payments failed.' }));
    });

    it('keeps them when that message told the very same things in other words', async () => {
        const { report } = await retried(true);
        expect(report).toHaveBeenCalledWith('run-1', expect.objectContaining({ result: 'One payment failed.', raised: [thing('inv_00042', 'failed')], complete: true }));
    });
});
