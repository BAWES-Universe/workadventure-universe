/**
 * One test for each CodeRabbit finding on #2282 (head 8a4efdef). Each of them fails on that head. Every id, name and word below is MADE UP.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BrickRunner, dueRunOf, type BrickRunnerApi, type DueRun, type TaskOutcome } from '../server/BrickRunner';
import { CheckReads } from '../server/BrickCheckReads';
import { decideCheck } from '../server/BrickCheckDecision';
import { AdminApiService } from '../server/AdminApiService';
import { MAX_RAISED, refsOf, type Checkpoint, type RaisedRef } from '../server/BrickCheckRecords';
import { ModelTaskRunner, type TaskBrick } from '../server/BrickTaskModel';
import { FINISH_CHECK_TOOL, READ_PAGE_TOOL, readFinish } from '../server/BrickTaskRun';

const at = '2026-12-06T08:00:00.000Z';
const dueAt = '2026-12-07T08:00:00.000Z';
const run = (over: Partial<Parameters<typeof dueRunOf>[0]> = {}) => dueRunOf({
    kind: 'watch', runId: 'occ-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:example.test', timeZone: 'UTC',
    words: 'Check the bills', attempt: 1, dueAt, checkpoint: { lastCompleteAt: at, told: [] }, ...over,
})!;
const told = (ref: string, state = 'failed'): Checkpoint['told'][number] => ({ source: 'billing', ref, state, toldState: state, toldAt: at, settlement: 'open', remindAt: null });
const failed = (ref: string, over: Record<string, unknown> = {}) => ({ source: 'billing', ref, state: 'failed', ...over });
const brick: TaskBrick = { name: 'Brick', instructions: '', providerId: 'test', deleted: false };

function decide(task: DueRun, args: Record<string, unknown>, pages: string[]) {
    const reads = new CheckReads();
    for (const page of pages) reads.add(page);
    const parsed = readFinish(args, task.kind);
    if ('error' in parsed) throw new Error(parsed.error);
    return decideCheck(task, parsed.result, reads, args, false);
}

describe('the references a check keeps', () => {
    it('lets a thing already kept take its later state when the list is full of other things', () => {
        const rows = [
            { source: 'billing', ref: 'inv_00001', state: 'failed' },
            ...Array.from({ length: MAX_RAISED - 1 }, (_, i) => ({ source: 'billing', ref: 'inv_1' + String(i).padStart(4, '0'), state: 'failed' })),
            { source: 'billing', ref: 'inv_00001', state: 'paid' },
            { source: 'billing', ref: 'inv_99999', state: 'failed' },
        ];
        const kept = refsOf(rows);
        expect(kept).toHaveLength(MAX_RAISED);
        expect(kept.find((one) => one.ref === 'inv_00001')?.state).toBe('paid');
        expect(kept.some((one) => one.ref === 'inv_99999')).toBe(false);
    });
});

describe('what the reads show', () => {
    it('finds an id in the page text the production reader puts under content', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ url: 'https://billing.example', title: 'Bills', content: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'failed' }] }), truncated: false }));
        expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'failed' }])).toHaveLength(1);
        // Page prose is never mined for ids
        const prose = new CheckReads();
        prose.add(JSON.stringify({ url: 'https://billing.example', content: 'Your invoice inv_00042 failed. Thank you.', truncated: false }));
        expect(prose.verify([{ source: 'billing', ref: 'inv_00042', state: 'failed' }])).toHaveLength(0);
    });

    it('is complete once the last page that a page token led to was read, and not before', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042' }], nextPageToken: 'page-two' }), 'billing', { query: 'unpaid' });
        expect(reads.incomplete).toBe(true);
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00043' }] }), 'billing', { query: 'unpaid', pageToken: 'page-two' });
        expect(reads.incomplete).toBe(false);
        // A token nobody followed, a token followed in another App, and a follow-up that failed all stay open
        const open = new CheckReads();
        open.add(JSON.stringify({ nextPageToken: 'page-two' }), 'billing', {});
        open.add(JSON.stringify({ invoices: [] }), 'other', { pageToken: 'page-two' });
        expect(open.incomplete).toBe(true);
        open.add(JSON.stringify({ error: 'read failed' }), 'billing', { pageToken: 'page-two' });
        expect(open.incomplete).toBe(true);
        // A failure stays a failure however many pages follow
        const failedRead = new CheckReads();
        failedRead.add(JSON.stringify({ error: 'read failed' }), 'billing', {});
        failedRead.add(JSON.stringify({ invoices: [] }), 'billing', {});
        expect(failedRead.incomplete).toBe(true);
    });

    it('finishes quietly when a watch read two pages and found nothing new', async () => {
        const task = run({ checkpoint: { lastCompleteAt: at, told: [] } });
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [], nextPageToken: 't2' }), 'billing', {});
        reads.add(JSON.stringify({ invoices: [] }), 'billing', { pageToken: 't2' });
        const args = { result: 'nothing_new', complete: true };
        const parsed = readFinish(args, 'watch');
        if ('error' in parsed) throw new Error(parsed.error);
        expect(decideCheck(task, parsed.result, reads, args, false)).toMatchObject({ kind: 'nothing_new', records: { complete: true } });
    });

    it('does not take the same id in a second list as a receipt lookup', () => {
        const reads = new CheckReads();
        const bill = [{ source: 'billing', ref: 'inv_1001', state: 'unpaid' }];
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'unpaid' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        // The same query again, with the id turning up once more in its list
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'unpaid' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        // A different list that happens to hold the id, asked for nothing about it
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_1001' }] }), 'billing', { query: 'all invoices' });
        expect(reads.needsReceiptLookup(bill)).toBe(true);
        // A receipt search made for that invoice passes, even with no match
        reads.add(JSON.stringify({ receipts: [] }), 'billing', { query: 'receipt for inv_1001' });
        expect(reads.needsReceiptLookup(bill)).toBe(false);
    });
});

describe('what a check decides', () => {
    it('lets a goal whose date passed ask on the date, with no read to show for it', () => {
        const goal = run({ kind: 'goal' });
        const ask = { result: 'ask_them', ask: 'date_passed', message: 'The date you cared about passed. Keep going?' };
        expect(decide(goal, ask, [])).toMatchObject({ kind: 'ask', ask: 'date_passed' });
        // A question that needs evidence still does not get past a check that read nothing
        expect(decide(goal, { ...ask, ask: 'unsure' }, [])).toMatchObject({ kind: 'cannot' });
    });

    it('does not stay quiet when one of the named things could not be read as a reference', () => {
        const task = run({ checkpoint: { lastCompleteAt: at, told: [told('inv_00042')] } });
        const page = JSON.stringify({ invoices: [{ id: 'inv_00042' }] });
        const repeat = failed('inv_00042');
        const quiet = decide(task, { result: 'tell_them', message: 'A payment failed.', raised: [repeat], complete: true }, [page]);
        expect(quiet.kind).toBe('nothing_new');
        const dropped = decide(task, { result: 'tell_them', message: 'A payment failed.', raised: [repeat, { source: 'billing', ref: 'Postline invoice for March' }], complete: true }, [page]);
        expect(dropped.kind).toBe('tell');
        expect(dropped).toMatchObject({ records: { complete: false } });
    });

    it('records only the items that fit whole in the message', () => {
        const refs = Array.from({ length: 6 }, (_, i) => 'inv_2000' + i);
        const task = run({ checkpoint: { lastCompleteAt: at, told: [told('inv_00042')] } });
        const page = JSON.stringify({ invoices: [...refs, 'inv_00042'].map((id) => ({ id })) });
        const detail = (i: number) => String(i).repeat(1) + ' ' + 'x'.repeat(280);
        const raised = [failed('inv_00042'), ...refs.map((ref, i) => failed(ref, { detail: detail(i) }))];
        const outcome = decide(task, { result: 'tell_them', message: 'Payments failed.', raised, complete: true }, [page]);
        if (outcome.kind !== 'tell') throw new Error('expected a message');
        const carried = (outcome.records?.raised ?? []).length;
        expect(outcome.message.length).toBeLessThanOrEqual(1200);
        expect(carried).toBeGreaterThan(0);
        expect(carried).toBeLessThan(refs.length);
        // Each recorded thing has its own whole line in the message, and the ones left out are not recorded as told
        for (let i = 0; i < carried; i++) expect(outcome.message).toContain(detail(i));
        for (let i = carried; i < refs.length; i++) expect(outcome.message).not.toContain(detail(i));
        expect(outcome.names).toHaveLength(carried);
        expect(outcome.records?.complete).toBe(false);
    });

    it('keeps the partial-read warning in a message that has to cut items', () => {
        const refs = Array.from({ length: 6 }, (_, i) => 'inv_3000' + i);
        const task = run({ checkpoint: { lastCompleteAt: at, told: [] } });
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: refs.map((id) => ({ id })), truncated: true }));
        const raised = refs.map((ref) => failed(ref, { detail: 'y'.repeat(290) }));
        const args = { result: 'tell_them', message: 'Payments failed.', raised, complete: true };
        const parsed = readFinish(args, 'watch');
        if ('error' in parsed) throw new Error(parsed.error);
        const outcome = decideCheck(task, parsed.result, reads, args, false);
        if (outcome.kind !== 'tell') throw new Error('expected a message');
        expect(outcome.message).toContain("I couldn't check everything this time.");
        expect(outcome.message.length).toBeLessThanOrEqual(1200);
    });
});

describe('a goal that names a thing a later receipt changes', () => {
    it('is told to write again, then goes out with the newest state', async () => {
        const answers: string[] = [];
        const goal = run({ kind: 'goal', checkpoint: { lastCompleteAt: at, told: [] } });
        const page = { content: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'paid', timestamp: '2026-12-07T05:00:00Z' }] }), truncated: false };
        const model = new ModelTaskRunner({
            ai: { runBrickTask: async ({ runTool }) => {
                await runTool(READ_PAGE_TOOL, { url: 'https://billing.example' });
                const stale = { result: 'reached', message: 'Payment failed.', evidence: 'The invoice failed.', raised: [failed('inv_00042')], complete: true };
                answers.push(await runTool(FINISH_CHECK_TOOL, stale));
                answers.push(await runTool(FINISH_CHECK_TOOL, { ...stale, message: 'It was paid.', evidence: 'A later receipt shows paid.', raised: [{ ...failed('inv_00042'), state: 'paid' }] }));
                return { ended: 'final' };
            } },
            brick: async () => brick,
            readPage: async () => page,
        });
        const outcome = await model.run(goal, async () => true);
        expect(answers[0]).toContain('newest state');
        expect(answers[1]).toContain('"ok":true');
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'ask', ask: 'unsure', askAgain: true, message: 'It was paid.', records: { raised: [expect.objectContaining({ state: 'paid' })] } } });
    });
});

describe('a message that went out and whose receipt Orbit did not keep', () => {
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

    it('is offered the same receipt and report again without a second model run or a second message', async () => {
        const task = run({ checkpoint: { lastCompleteAt: at, told: [] } });
        const api1 = api([false, true]);
        vi.mocked(api1.claimDue).mockResolvedValue({ runs: [task], held: [] });
        const model = vi.fn(async (): Promise<TaskOutcome> => tell);
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$first' }));
        const runner = new BrickRunner(api1, { say }, { warn: vi.fn() }, { run: model });
        await runner.tick();
        await runner.idle();
        expect(say).toHaveBeenCalledTimes(1);
        expect(api1.report).not.toHaveBeenCalled();
        // Handed out again: another model run could word it differently, so none is made
        vi.mocked(model).mockResolvedValue({ kind: 'result', result: { kind: 'tell', message: 'A different words.', needsYou: false, progress: {}, records: { raised: [failed('inv_00099')], held: [], complete: true } } });
        await runner.tick();
        await runner.idle();
        expect(model).toHaveBeenCalledTimes(1);
        expect(say).toHaveBeenCalledTimes(1);
        expect(vi.mocked(api1.keepDelivered).mock.calls.map((call) => call.slice(1))).toEqual([
            ['$first', expect.objectContaining({ result: 'A payment failed.', raised: [failed('inv_00042')] })],
            ['$first', expect.objectContaining({ result: 'A payment failed.', raised: [failed('inv_00042')] })],
        ]);
        expect(api1.report).toHaveBeenCalledWith('occ-1', expect.objectContaining({ result: 'A payment failed.', raised: [failed('inv_00042')] }));
    });

    it('keeps the occurrence id stable when another attempt words the same tracked message differently', async () => {
        const task = run({ checkpoint: { lastCompleteAt: at, told: [] } });
        const sent: string[] = [];
        for (const message of ['A payment failed.', 'Words that differ.']) {
            const api2 = api([true]);
            vi.mocked(api2.claimDue).mockResolvedValue({ runs: [task], held: [] });
            const say = vi.fn(async (_b: string, _u: string, _t: string, transactionId: string) => { sent.push(transactionId); return { ok: true as const, eventId: '$e' }; });
            const outcome: TaskOutcome = { kind: 'result', result: { ...(tell as { result: object }).result, message } as never };
            const runner = new BrickRunner(api2, { say } as never, { warn: vi.fn() }, { run: async () => outcome });
            await runner.tick();
            await runner.idle();
        }
        expect(sent).toEqual(['brick-run:occ-1', 'brick-run:occ-1']);
    });

    it('keeps a goal question without its receipt asked only until Orbit has the receipt, and never asks twice', async () => {
        const goal = run({ kind: 'goal', checkpoint: { lastCompleteAt: at, told: [] } });
        const api3 = api([false, true]);
        vi.mocked(api3.claimDue).mockResolvedValueOnce({ runs: [goal], held: [] });
        vi.mocked(api3.report).mockResolvedValue({ tellPerson: false, askPerson: 'unsure' } as never);
        const ask: TaskOutcome = {
            kind: 'result',
            result: { kind: 'ask', ask: 'unsure', message: 'Is it done?', progress: {}, records: { raised: [failed('inv_00042')], held: [], complete: false }, names: ['Gas'] },
        };
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$question' }));
        const runner = new BrickRunner(api3, { say }, { warn: vi.fn() }, { run: async () => ask });
        await runner.tick();
        await runner.idle();
        expect(api3.keepDelivered).toHaveBeenCalledTimes(1);
        expect(api3.keepAsked).not.toHaveBeenCalled();
        await runner.tick();
        expect(api3.keepDelivered).toHaveBeenCalledTimes(2);
        expect(api3.keepAsked).toHaveBeenCalledTimes(1);
        await runner.tick();
        expect(api3.keepDelivered).toHaveBeenCalledTimes(2);
        expect(say).toHaveBeenCalledTimes(1);
    });
});


describe('what the evidence may claim', () => {
    const bill = { source: 'billing', ref: 'inv_00042', state: 'failed' };

    it('never names an App for a thing only a web page showed', () => {
        const app = 'f38a7c58-7ec7-49e9-9262-9d770b64ca65';
        const web = new CheckReads();
        web.add(JSON.stringify({ content: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'failed' }] }) }));
        // A page word for a page is fine; an App's own id shape for the same page is not
        expect(web.verify([bill])).toHaveLength(1);
        expect(web.verify([{ ...bill, source: app }])).toHaveLength(0);
        // Nor is the id of an App that answered other reads of this run
        const mixed = new CheckReads();
        mixed.add(JSON.stringify({ invoices: [{ id: 'other_1001' }] }), 'billing', {});
        mixed.add(JSON.stringify({ content: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'failed' }] }) }));
        expect(mixed.verify([bill])).toHaveLength(0);
        expect(mixed.verify([{ ...bill, source: 'page' }])).toHaveLength(1);
    });

    it('takes the state the source shows over the model’s word, and keeps the word when the source shows none or two', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'declined' }, { id: 'inv_00043' }, { id: 'inv_00044', status: 'open' }, { id: 'inv_00044', status: 'closed' }] }));
        const [one] = reads.verify([{ ...bill }]);
        expect(one.actual.state).toBe('declined');
        expect(reads.verify([{ source: 'billing', ref: 'inv_00043', state: 'failed' }])[0].actual.state).toBe('failed');
        expect(reads.verify([{ source: 'billing', ref: 'inv_00044', state: 'late' }])[0].actual.state).toBe('late');
    });
});

describe('receipts carry what Orbit needs to bind a reply', () => {
    it('does not call a tracked delivery kept when only the event alone was accepted', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const orbit = new AdminApiService('http://orbit.test', 'admin-token');
        const call = vi.fn(async (_method: string, _path: string, body: unknown) => {
            if ((body as Record<string, unknown>).report) throw Object.assign(new Error('Invalid input data'), { response: { status: 400 } });
            return {};
        });
        (orbit as unknown as { brickCall: typeof call }).brickCall = call;
        const report = { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')], held: [failed('inv_00044')], complete: true };
        expect(await orbit.keepItemDelivered('run-1', '$e1', report)).toBe(false);
        // The same report once without held and complete (an older Orbit), never the event alone
        expect(call).toHaveBeenCalledTimes(2);
        expect(call.mock.calls[0][2]).toEqual({ eventId: '$e1', report });
        expect(call.mock.calls[1][2]).toEqual({ eventId: '$e1', report: { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')] } });
        // A report that names nothing still falls back to where the message went
        call.mockClear();
        expect(await orbit.keepItemDelivered('run-1', '$e1', { outcome: 'spoke', result: 'Hello.' })).toBe(true);
        expect(call).toHaveBeenCalledTimes(2);
    });

    it('keeps the receipt with an older Orbit that refuses held and complete, by sending the report without them once', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const orbit = new AdminApiService('http://orbit.test', 'admin-token');
        const call = vi.fn(async (_method: string, _path: string, body: unknown) => {
            const sent = (body as { report?: Record<string, unknown> }).report;
            if (sent && ('held' in sent || 'complete' in sent)) throw Object.assign(new Error('Unrecognized keys'), { response: { status: 400 } });
            return {};
        });
        (orbit as unknown as { brickCall: typeof call }).brickCall = call;
        expect(await orbit.keepItemDelivered('run-1', '$e1', { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')], held: [], complete: true })).toBe(true);
        expect(call).toHaveBeenCalledTimes(2);
        expect(call.mock.calls[1][2]).toEqual({ eventId: '$e1', report: { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')] } });
    });

    it('reports what was held and that the look was complete when the run is handed out again after a restart', async () => {
        const kept = { outcome: 'spoke', result: 'A payment failed.', raised: [failed('inv_00042')], held: [failed('inv_00044')], complete: true };
        const task = dueRunOf({ ...run(), deliveredEventId: '$first', deliveredReport: kept, attempt: 2 } as never)!;
        expect(task.deliveredReport).toMatchObject({ held: [failed('inv_00044')], complete: true });
        const reports = vi.fn(async () => ({ tellPerson: false }));
        const api: BrickRunnerApi = {
            claimDue: vi.fn(async () => ({ runs: [task], held: [] })), checkRun: vi.fn(async () => ({ ok: true as const })),
            keepDelivered: vi.fn(async () => true), report: reports, keepTold: vi.fn(), keepHeldTold: vi.fn(),
        };
        const model = vi.fn();
        const runner = new BrickRunner(api, { say: vi.fn() }, { warn: vi.fn() }, { run: model });
        await runner.tick();
        await runner.idle();
        expect(model).not.toHaveBeenCalled();
        expect(reports).toHaveBeenCalledWith('occ-1', expect.objectContaining({ state: 'done', attempt: 2, held: [failed('inv_00044')], complete: true }));
    });
});

// A guard that keeps this file honest about the type it shares with the runner.
const _unused: RaisedRef | null = null;
void _unused;
