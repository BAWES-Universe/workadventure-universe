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

/** The goal stays open and its person is asked, with `why` under the model's words. */
const asked = (why: string) => expect.objectContaining({ kind: 'result', result: expect.objectContaining({ kind: 'ask', ask: 'unsure', message: expect.stringContaining(`\n${why}`) }) });
const UNMATCHED = 'I could not match every item to its original reference.';
const REVERSED = 'The payment was reversed.';
const CHANGED = 'The payment status changed.';

describe('a goal against a later receipt', () => {
    const page = { receipts: [{ id: 'inv_00042', status: 'paid', date: '2026-12-20' }, { id: 'inv_00042', status: 'reversed', date: '2026-12-22' }] };
    const reached = (raised: unknown[]) => ({ result: 'reached', message: 'Invoice paid.', evidence: 'Receipt inv_00042', raised, complete: true });
    const goal = { kind: 'goal' as const };

    it('shows the model the later receipt, and does not close when it insists on the old state', async () => {
        const { outcome, answers } = await ends(page, [reached([thing('inv_00042', 'paid')]), reached([thing('inv_00042', 'paid')])], goal);
        expect(answers[0]).toContain('inv_00042 is now reversed');
        expect(outcome).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('does not close when the model only drops the reference it was shown about', async () => {
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), reached([])], goal);
        expect(outcome).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('asks the person when the model only changes the state it lists and keeps its claim', async () => {
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), reached([thing('inv_00042', 'reversed')])], goal);
        expect(outcome).toEqual(asked(REVERSED));
    });

    it('asks the person when the first answer already claims payment over a reversed receipt', async () => {
        const { outcome, answers } = await ends(page, [reached([thing('inv_00042', 'reversed')])], goal);
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toEqual(asked(REVERSED));
    });

    it.each(['reversed', 'failed', 'due'])('asks the person when the model itself lists a thing as %s with no receipt read', async (state) => {
        const { outcome } = await ends({ content: 'Order V-77812 is on file.' }, [reached([thing('V-77812', state)])], goal);
        expect(outcome).toEqual(asked(state === 'reversed' ? REVERSED : CHANGED));
    });

    it('keeps the question and its added line within what a message holds', async () => {
        const long = { ...reached([thing('inv_00042', 'reversed')]), message: 'Paid. '.repeat(400) };
        const { outcome } = await ends(page, [long, long], goal);
        if (outcome.kind !== 'result' || outcome.result.kind !== 'ask') throw new Error('not asked');
        expect(outcome.result.message.length).toBeLessThanOrEqual(1200);
        expect(outcome.result.message.endsWith(REVERSED)).toBe(true);
    });

    it('does not close a goal that read nothing at all', async () => {
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(FINISH_CHECK_TOOL, { result: 'reached', message: 'Invoice paid.', evidence: 'It is paid' });
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({}),
        });
        expect(await runner.run(run(goal), async () => true)).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('lets the model change its mind', async () => {
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), { result: 'tell_them', message: 'The payment was reversed.', raised: [thing('inv_00042', 'reversed')], complete: true }], goal);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'tell' } });
    });

    it('takes an id a web page shows in its text, which has no id fields', async () => {
        const web = { title: 'Visa', content: 'Your visa V-77812 was issued.' };
        const { outcome, answers } = await ends(web, [{ ...reached([thing('V-77812')]), evidence: 'Visa V-77812' }], goal);
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });

    it('asks once about a reference that is nowhere in what it read, then asks the person', async () => {
        const web = { title: 'Visa', content: 'Your visa was issued.' };
        const finish = reached([thing('V-77812')]);
        const { outcome, answers } = await ends(web, [finish, finish], goal);
        expect(answers[0]).toContain('not in anything you read');
        expect(outcome).toEqual(asked(UNMATCHED));
    });

    it('closes when the model leaves out the reference that was nowhere, over the page it read', async () => {
        const web = { title: 'Visa', content: 'Your visa was issued.' };
        const { outcome } = await ends(web, [reached([thing('V-77812')]), reached([])].map((finish) => ({ ...finish, evidence: 'The visa page' })), goal);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });
});

describe('receipts that are harder to compare', () => {
    const goal = { kind: 'goal' as const };
    const reached = (raised: unknown[], evidence = 'Receipt') => ({ result: 'reached', message: 'Invoice paid.', evidence, raised, complete: true });
    const receipt = (status: string, date: string, id = 'inv_00042') => ({ id, status, date });
    const closed = expect.objectContaining({ result: expect.objectContaining({ kind: 'reached' }) });
    const not = { kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } };

    it('closes when a still newer receipt, read after the dispute, says paid again', async () => {
        const pages = [
            { receipts: [receipt('paid', '2026-12-20'), receipt('reversed', '2026-12-22')] },
            { receipts: [receipt('paid', '2026-12-23')] },
        ];
        const answers: string[] = [];
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/a' });
                    answers.push(await opts.runTool(FINISH_CHECK_TOOL, reached([thing('inv_00042', 'paid')])));
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/b' });
                    answers.push(await opts.runTool(FINISH_CHECK_TOOL, reached([thing('inv_00042', 'paid')])));
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => pages[answers.length] as Record<string, unknown>,
        });
        expect(await runner.run(run(goal), async () => true)).toEqual(closed);
        expect(answers[0]).toContain('now reversed');
    });

    it.each([
        ['no state at all', reached([thing('inv_00042')])],
        ['a word the receipts do not use', reached([thing('inv_00042', 'confirmed')])],
        ['only the evidence naming it', reached([], 'Receipt inv_00042 shows it')],
    ])('does not close over a reversed receipt with %s', async (_name, finish) => {
        const page = { receipts: [receipt('paid', '2026-12-20'), receipt('reversed', '2026-12-22')] };
        const { outcome, answers } = await ends(page, [finish, finish], goal);
        expect(answers[0]).toContain('inv_00042 is now reversed');
        expect(outcome).toEqual(not);
    });

    it.each([[['paid', 'failed']], [['reversed', 'paid']]])('asks to look again, naming no later one, when receipts of one time disagree (%s)', async (states) => {
        const page = { receipts: states.map((state) => receipt(state, '2026-12-20')) };
        const finish = reached([thing('inv_00042', 'paid')]);
        const { outcome, answers } = await ends(page, [finish, finish], goal);
        expect(answers[0]).toContain('from the same time that disagree');
        expect(answers[0]).not.toContain('is now');
        expect(outcome).toEqual(asked(CHANGED));
    });

    it('takes "settled" as paid', async () => {
        const page = { receipts: [receipt('settled', '2026-12-20')] };
        const { outcome, answers } = await ends(page, [reached([thing('inv_00042', 'paid')])], goal);
        expect(answers).toHaveLength(1);
        expect(outcome).toEqual(closed);
    });
});

describe('what the second read found', () => {
    const goal = { kind: 'goal' as const };
    const reached = (raised: unknown[], evidence = 'Receipt') => ({ result: 'reached', message: 'Done.', evidence, raised, complete: true });
    const receipt = (status: string, date: string, id = 'inv_00042') => ({ id, status, date });
    const closed = expect.objectContaining({ result: expect.objectContaining({ kind: 'reached' }) });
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

    it('does not close when the only thing it could point to is dropped after its receipt was shown', async () => {
        const page = { receipts: [receipt('paid', '2026-12-20'), receipt('reversed', '2026-12-22')] };
        const { outcome } = await ends(page, [reached([], 'Receipt inv_00042'), reached([], 'Receipt')], goal);
        expect(outcome).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it.each([['paid', 'cannot'], ['reversed', 'ask']])('judges a listed id the records never take by its receipt too (listed as %s)', async (state, kind) => {
        const id = 'in_1NabcD2eZvKYlo2C';
        const page = { receipts: [receipt('paid', '2026-12-20', id), receipt('reversed', '2026-12-22', id)] };
        const finish = reached([thing(id, state)]);
        const { outcome } = await ends(page, [finish, finish], goal);
        expect(outcome).toMatchObject({ result: { kind } });
    });

    it('does not take a finish the model was never shown the receipt for, on the last round', async () => {
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/a' });
                    await opts.runTool(FINISH_CHECK_TOOL, reached([], 'Charge ch_3NabcD2eZvKYlo2C'), true);
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({ receipts: [receipt('reversed', '2026-12-22', 'ch_3NabcD2eZvKYlo2C')] }),
        });
        expect(await runner.run(run(goal), async () => true)).toEqual({ kind: 'result', result: { kind: 'cannot', reason: INCOMPLETE } });
    });

    it('asks the person about a refund under an id the records never take: it may be what they wanted', async () => {
        const id = 'ch_3NabcD2eZvKYlo2C';
        const page = { receipts: [receipt('reversed', '2026-12-22', id)] };
        const finish = reached([], `Refund ${id} arrived`);
        const { outcome, answers } = await ends(page, [finish, finish], goal);
        expect(answers[0]).toContain(`${id} is now reversed`);
        expect(outcome).toEqual(asked(REVERSED));
    });

    it('never takes an ordinary word for a reference', async () => {
        const page = { rows: [receipt('failed', '2026-12-20', 'production')] };
        const { outcome, answers } = await ends(page, [reached([], 'The production site answers again')], goal);
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toEqual(closed);
    });

    it('closes once another bill it had only mentioned is left out', async () => {
        const page = { receipts: [receipt('paid', '2026-12-20'), receipt('due', '2026-12-22', 'inv_00043')] };
        const { outcome, answers } = await ends(page, [reached([thing('inv_00042', 'paid')], 'inv_00043 is separate'), reached([thing('inv_00042', 'paid')], 'Paid')], goal);
        expect(answers[0]).toContain('inv_00043 is now due');
        expect(outcome).toEqual(closed);
    });

    it('says it could not check, and does not fail, when the last round reports a bill it had not looked up again', async () => {
        const answers: string[] = [];
        const apps = { open: async () => ({ has: (name: string) => name === 'mail', call: async (_name: string, _args: unknown, from: (id: string) => void) => { from('billing'); return JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'unpaid', date: '2026-12-20' }] }); }, waiting: () => false, definitions: [] }) };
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

    it('is asked nothing more on the last round', async () => {
        const answers: string[] = [];
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/a' });
                    answers.push(await opts.runTool(FINISH_CHECK_TOOL, reached([thing('V-00000')], 'x'.repeat(10)), true));
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({ content: 'Nothing here.' }),
        });
        await runner.run(run(goal), async () => true);
        expect(answers).toEqual(['{"ok":true}']);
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

    it('keeps a watch on one more time when its cut message could record nothing, and no longer', async () => {
        const bare = [thing('shp_00001', 'seen'), thing('shp_00002', 'seen')];
        const finish = [tell(words(2000), bare), tell(words(2000), bare)];
        const first = said((await ends(page, finish)).outcome);
        expect(first.records?.raised).toEqual([]);
        expect(first.more).toBe(true);
        // An ordinary run before that read only part of things is no reason to end it: it has said nothing yet
        const partly = { lastRun: { at: '2026-12-07T07:00:00.000Z', outcome: 'partial' as const, complete: false }, lastMessage: null };
        expect(said((await ends(page, finish, { history: partly })).outcome).more).toBe(true);
        const history = { lastRun: partly.lastRun, lastMessage: { at: '2026-12-07T08:00:00.000Z', result: 'x' } };
        expect(said((await ends(page, finish, { history })).outcome)).not.toHaveProperty('more');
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

    it('writes the things under the words of a reached goal that is still too long, since no later check will', async () => {
        const long = { result: 'reached', message: `${words(1300)}`, evidence: 'Both arrived', raised: [fresh], complete: true };
        const { outcome } = await ends(page, [long, long], { kind: 'goal' });
        if (outcome.kind !== 'result' || outcome.result.kind !== 'reached') throw new Error('not reached');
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

describe('a goal whose evidence is not plain', () => {
    const goal = { kind: 'goal' as const };
    const reached = (raised: unknown[], evidence = 'The payment record') => ({ result: 'reached', message: 'Invoice paid.', evidence, raised, complete: true });
    const twice = (finish: Record<string, unknown>) => [finish, finish];
    const open = (outcome: TaskOutcome) => expect(outcome).toMatchObject({ kind: 'result', result: { kind: expect.stringMatching(/^(ask|cannot)$/) } });

    it.each([
        ['an unpaid record with no date', { id: 'inv_00042', status: 'unpaid', due_date: '2026-12-20' }, 'paid'],
        ['a reversed record with no date', { id: 'inv_00042', status: 'Reversed' }, 'paid'],
        ['a failed record timed in seconds', { id: 'inv_00042', status: 'failed', created: 1766400000 }, 'paid'],
        ['a refunded record listed as paid', { id: 'inv_00042', status: 'refunded', date: '2026-12-22' }, 'paid'],
    ])('stays open over %s', async (_name, record, state) => {
        const { outcome } = await ends({ receipts: [record] }, twice(reached([thing('inv_00042', state)])), goal);
        open(outcome);
    });

    // A refund may be the very outcome: the person is asked, and the check is never reported as one that could not be done
    it.each(['refunded', 'partially_refunded', 'void', 'voided', 'declined', 'disputed', 'chargeback', 'overdue'])('asks about a thing listed as %s, as its receipt says', async (state) => {
        const page = { receipts: [{ id: 'INV-2041', status: state, date: '2026-12-22' }] };
        const finish = { result: 'reached', message: 'Refund issued.', evidence: 'INV-2041', raised: [thing('INV-2041', state)], complete: true };
        const { outcome, answers } = await ends(page, [finish, finish], { ...goal, words: 'Refund issued for INV-2041' });
        expect(answers).toEqual(['{"ok":true}']);
        expect(outcome).toEqual(asked(CHANGED));
    });

    it.each([
        ['open', 'paid'], ['uncollectible', 'paid'], ['pending', 'paid'], ['open', 'open'], ['pending', 'pending'],
        ['partially_paid', 'partially_paid'], ['canceled', 'canceled'],
    ])('stays open over an invoice the App gives as %s (listed as %s)', async (status, state) => {
        const { outcome } = await ends({ invoices: [{ id: 'inv_00042', status }] }, twice(reached([thing('inv_00042', state)])), goal);
        expect(outcome).toEqual(asked(CHANGED));
    });

    it.each(['paid', 'succeeded'])('stays open over a payment the App gives as %s and as given back', async (status) => {
        const page = { payments: [{ id: 'pay_00042', status, refunded: true, date: '2026-12-22' }] };
        const { outcome } = await ends(page, twice(reached([thing('pay_00042', 'paid')])), goal);
        open(outcome);
    });

    it('stays open over a web page that says the payment was reversed', async () => {
        const page = { title: 'Account', content: 'The payment for your order was reversed on 22 December.' };
        const { outcome } = await ends(page, twice(reached([])), goal);
        expect(outcome).toEqual(asked(REVERSED));
    });

    it('closes over an invoice the App gives as paid, however it writes the word', async () => {
        const { outcome } = await ends({ invoices: [{ id: 'inv_00042', status: 'Paid' }] }, [reached([thing('inv_00042', 'paid')])], goal);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });

    it('does not ask about a word that is not about money on a goal that is not', async () => {
        const finish = { result: 'reached', message: 'The ticket is filed.', evidence: 'Ticket T-90012', raised: [thing('T-90012', 'open')], complete: true };
        const { outcome } = await ends({ issues: [{ id: 'T-90012', status: 'open' }] }, [finish], { ...goal, words: 'File a ticket for the bug' });
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });

    it('asks when it points at nothing and a payment it read is not settled', async () => {
        const { outcome } = await ends({ receipts: [{ id: 'inv_00042', status: 'reversed', date: '2026-12-22' }] }, twice(reached([])), goal);
        expect(outcome).toEqual(asked(REVERSED));
    });

    it('asks about a reference written in the evidence that nothing it read has', async () => {
        const { outcome } = await ends({ note: 'All good.' }, twice(reached([], 'Receipt inv_99999')), goal);
        expect(outcome).toEqual(asked(UNMATCHED));
    });

    it('closes over a thing its person called off', async () => {
        const finish = { ...reached([thing('sub_00042', 'canceled')], 'The plan record'), message: 'The plan is cancelled.' };
        const { outcome } = await ends({ plans: [{ id: 'sub_00042', status: 'canceled' }] }, [finish], { ...goal, words: 'Cancel the plan' });
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });

    it('puts the question again only for something its person was not told of', async () => {
        const page = { receipts: [{ id: 'inv_00042', status: 'reversed', date: '2026-12-22' }] };
        const finish = twice(reached([thing('inv_00042', 'reversed')]));
        expect((await ends(page, finish, goal)).outcome).toMatchObject({ result: { kind: 'ask', askAgain: true } });
        const told: Checkpoint = { lastCompleteAt: null, told: [{ source: 'billing', ref: 'inv_00042', state: 'reversed', toldState: 'reversed', toldAt: '2026-12-22T08:00:00.000Z' }] };
        const again = (await ends(page, finish, { ...goal, checkpoint: told })).outcome;
        expect(again).toMatchObject({ result: { kind: 'ask' } });
        expect((again as { result: object }).result).not.toHaveProperty('askAgain');
    });
});
