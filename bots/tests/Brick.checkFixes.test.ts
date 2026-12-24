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

    it('closes when the model takes the latest state on and the outcome still stands', async () => {
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), reached([thing('inv_00042', 'reversed')])], goal);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
    });

    it('lets the model change its mind', async () => {
        const { outcome } = await ends(page, [reached([thing('inv_00042', 'paid')]), { result: 'tell_them', message: 'The payment was reversed.', raised: [thing('inv_00042', 'reversed')], complete: true }], goal);
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'tell' } });
    });

    it('asks once about a reference it never read, then accepts: a web page gives no ids', async () => {
        const web = { title: 'Visa', content: 'Your visa V-77812 was issued.' };
        const finish = reached([thing('V-77812')]);
        const { outcome, answers } = await ends(web, [finish, finish], goal);
        expect(answers[0]).toContain('not in anything you read');
        expect(outcome).toMatchObject({ kind: 'result', result: { kind: 'reached' } });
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

    it('keeps the model’s words when they fit with the footer exactly', async () => {
        const message = words(1200 - footer.length - 1);
        const result = said((await ends(page, [tell(message, [fresh])], briefing)).outcome);
        expect(result.message).toBe(`${message}\n${footer}`);
    });

    it('writes whole item lines when the footer would push the news out, one character over', async () => {
        const message = words(1200 - footer.length);
        const result = said((await ends(page, [tell(message, [fresh])], briefing)).outcome);
        expect(result.message).toContain('Critical shipment arrived.');
        expect(result.message).toContain(footer);
        expect(result.records?.raised).toEqual([thing('shp_00002', 'seen')]);
    });

    it('does the same when the model’s message was longer than a message holds, footer or not', async () => {
        const message = `${words(1300)} Critical shipment arrived.`;
        const result = said((await ends(page, [tell(message, [fresh])])).outcome);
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
        const { outcome } = await ends(page, [ask], { kind: 'goal' });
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
