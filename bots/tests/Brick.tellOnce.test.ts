/**
 * A check tells once (mock "tell once" 6 Dec, step 2, game half): it is handed the ids of what it already told, it names what it found by id, a message
 * that is only about things already told in that same state is not said, and a thing that changed is told once. Every id, state and word below is MADE UP.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { MAX_TOLD_IN_PROMPT, allRepeats, checkpointLines, checkpointOf, isRepeat, onlySeen, recordsOf, refsOf, type Checkpoint, type RaisedRef } from '../server/BrickCheckRecords';
import { BrickRunner, dueRunOf, type BrickRunnerApi, type BrickTaskModel, type DueRun, type RunReport, type TaskOutcome } from '../server/BrickRunner';
import { ModelTaskRunner, type TaskBrick } from '../server/BrickTaskModel';
import { FINISH_CHECK_TOOL, READ_PAGE_TOOL, readFinish, taskPrompt, taskToolDefinitions } from '../server/BrickTaskRun';

const run = (over: Partial<DueRun> = {}): DueRun => ({
    runId: 'run-1',
    itemId: 'item-1',
    brickId: 'brick-1',
    userId: 'sara-uuid',
    matrixUserId: '@sara:matrix.test',
    kind: 'watch',
    words: 'Tell me when a payment fails',
    condition: 'A payment failed',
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

const told = (ref: string, toldState: string | null, over: Partial<Checkpoint['told'][number]> = {}) => ({
    source: 'billing',
    ref,
    state: toldState ?? 'failed',
    toldState,
    toldAt: toldState ? '2026-12-06T08:00:00.000Z' : null,
    ...over,
});
const point = (...kept: Checkpoint['told']): Checkpoint => ({ lastCompleteAt: '2026-12-06T07:55:00.000Z', told: kept });

describe('the ids a check names', () => {
    it('keeps only well formed ones: an id is not a subject, a sentence or a link, and a thing is listed once', () => {
        const refs = refsOf([
            { source: 'billing', ref: 'inv_00042', state: 'failed' },
            { source: 'billing', ref: 'inv_00042', state: 'paid' },
            { source: 'billing', ref: 'Your payment to Postline failed' },
            { source: 'billing', ref: 'https://billing.example/inv/42' },
            { source: 'Billing Desk', ref: 'inv_00043' },
            { source: 'billing', ref: 'inv_00044', state: 'Failed Badly' },
            { source: 'billing', ref: '' },
            'inv_00045',
            null,
        ]);
        expect(refs).toEqual([{ source: 'billing', ref: 'inv_00042', state: 'paid' }]);
        expect(refsOf('nothing')).toEqual([]);
        expect(refsOf(Array.from({ length: 200 }, (_, i) => ({ source: 'billing', ref: `inv_${String(10_000 + i)}` }))).length).toBe(50);
    });

    it('counts an id only when the run’s own tools gave it back as written', () => {
        const refs: RaisedRef[] = [{ source: 'billing', ref: 'inv_00042' }, { source: 'billing', ref: 'inv_99999' }, { source: 'billing', ref: '42' }];
        expect(onlySeen(refs, '{"invoices":[{"id":"inv_00042","status":"failed"},{"id":"42"}]}')).toEqual([{ source: 'billing', ref: 'inv_00042' }]);
    });

    it('reads what Orbit hands out, and nothing from an Orbit that hands none', () => {
        expect(checkpointOf(undefined)).toBeNull();
        expect(checkpointOf('x')).toBeNull();
        const read = checkpointOf({
            lastCompleteAt: '2026-12-06T07:55:00.000Z',
            told: [told('inv_00042', 'failed'), told('inv_00043', null), { source: 'billing', ref: 'a subject line', state: 'x' }, 'x'],
        });
        expect(read?.lastCompleteAt).toBe('2026-12-06T07:55:00.000Z');
        expect(read?.told.map((one) => one.ref)).toEqual(['inv_00042', 'inv_00043']);
        expect(checkpointOf({ lastCompleteAt: 'not a time', told: [] })).toEqual({ lastCompleteAt: null, told: [] });
        expect(dueRunOf({ ...run(), checkpoint: { lastCompleteAt: null, told: [told('inv_00042', 'failed')] } })?.checkpoint?.told).toHaveLength(1);
        expect(dueRunOf(run())).not.toHaveProperty('checkpoint');
    });
});

describe('a long told list', () => {
    it('is judged whole for repeats, though the prompt lists no more than it should', () => {
        const told = Array.from({ length: 80 }, (_, n) => ({ source: 'billing', ref: `inv_${String(n).padStart(5, '0')}`, state: 'failed', toldState: 'failed', toldAt: '2026-11-12T06:00:00Z' }));
        const point = checkpointOf({ lastCompleteAt: null, told });
        expect(point?.told).toHaveLength(80);
        // the 70th is past what the prompt lists, and is still a repeat
        expect(isRepeat(point, { source: 'billing', ref: 'inv_00070', state: 'failed' })).toBe(true);
        const listed = checkpointLines(point, (at) => at).filter((line) => line.startsWith('- '));
        expect(listed).toHaveLength(MAX_TOLD_IN_PROMPT);
    });
});

describe('what counts as a repeat', () => {
    const checkpoint = point(told('inv_00042', 'failed'), told('inv_00043', null), told('inv_00044', 'failed'));

    it('is a thing the person was told in the very state it has now, and nothing else', () => {
        expect(isRepeat(checkpoint, { source: 'billing', ref: 'inv_00042', state: 'failed' })).toBe(true);
        // Even a state string is not a delivery without a delivery time.
        expect(isRepeat(point(told('inv_00042', 'failed', { toldAt: null })), { source: 'billing', ref: 'inv_00042', state: 'failed' })).toBe(false);
        // changed: a failed payment that was paid
        expect(isRepeat(checkpoint, { source: 'billing', ref: 'inv_00042', state: 'paid' })).toBe(false);
        // seen but never told
        expect(isRepeat(checkpoint, { source: 'billing', ref: 'inv_00043', state: 'failed' })).toBe(false);
        // new
        expect(isRepeat(checkpoint, { source: 'billing', ref: 'inv_00045', state: 'failed' })).toBe(false);
        // the same id from another source is another thing
        expect(isRepeat(checkpoint, { source: 'mail', ref: 'inv_00042', state: 'failed' })).toBe(false);
        expect(isRepeat(null, { source: 'billing', ref: 'inv_00042', state: 'failed' })).toBe(false);
    });

    it('is a message of repeats only when it has things and every one is a repeat', () => {
        const a: RaisedRef = { source: 'billing', ref: 'inv_00042', state: 'failed' };
        const b: RaisedRef = { source: 'billing', ref: 'inv_00044', state: 'failed' };
        expect(allRepeats(checkpoint, [a, b])).toBe(true);
        expect(allRepeats(checkpoint, [a, { ...b, state: 'paid' }])).toBe(false);
        expect(allRepeats(checkpoint, [a, { source: 'billing', ref: 'inv_00050', state: 'failed' }])).toBe(false);
        expect(allRepeats(checkpoint, [])).toBe(false);
        expect(allRepeats(null, [a])).toBe(false);
    });
});

describe('what the model is told', () => {
    const now = new Date('2026-12-07T06:00:00Z');
    const brick = { name: 'Brick', instructions: 'You are Brick.' };

    it('hands it the ids and states that were told, and when the last complete look began, never a word of what they were about', () => {
        const prompt = taskPrompt(run({ checkpoint: point(told('inv_00042', 'failed'), told('inv_00043', null)) }), brick, now, { apps: true });
        expect(prompt).toContain('billing inv_00042 (failed)');
        // seen but never told is not "told"
        expect(prompt).not.toContain('inv_00043');
        expect(prompt).toContain('Your last complete look at this started');
        expect(prompt).toContain('Tell them only what is NEW or CHANGED');
        expect(prompt).toContain('copied exactly from what a tool returned');
        expect(prompt).toContain('their own words ask for a full report');
    });

    it('says plainly when nothing was told yet or no look was complete, and a check with no checkpoint is told what it always was', () => {
        const first = taskPrompt(run({ checkpoint: { lastCompleteAt: null, told: [] } }), brick, now);
        expect(first).toContain('Nothing from this check has been told to your person yet.');
        expect(first).toContain('No earlier check of this looked at everything');
        const older = taskPrompt(run(), brick, now);
        expect(older).not.toContain('NEW or CHANGED');
        expect(older).not.toContain('last complete look');
    });

    it('offers the three new fields on finish_check', () => {
        const finish = taskToolDefinitions().find((tool) => tool.function.name === FINISH_CHECK_TOOL)!;
        const props = (finish.function.parameters as { properties: Record<string, unknown> }).properties;
        expect(Object.keys(props)).toEqual(expect.arrayContaining(['raised', 'held', 'complete']));
        // a state is always named, so a thing is judged a repeat on what the person was told and what it is now
        for (const field of ['raised', 'held']) {
            expect((props[field] as { items: { required: string[] } }).items.required).toEqual(['source', 'ref', 'state']);
        }
        expect(checkpointLines(point(told('inv_00042', 'failed')), () => 'on Monday').join('\n')).not.toMatch(/Postline|subject/i);
    });

    it('reads the three new fields, and a result with none keeps the shape it always had', () => {
        const plain = readFinish({ result: 'tell_them', message: 'A payment failed.' }, 'watch');
        expect(plain).toEqual({ ok: true, result: { kind: 'tell', message: 'A payment failed.', needsYou: false, progress: {} } });
        const withIds = readFinish({ result: 'tell_them', message: 'A payment failed.', raised: [{ source: 'billing', ref: 'inv_00042', state: 'failed' }], held: [{ source: 'billing', ref: 'inv_00044' }], complete: true }, 'watch');
        expect(withIds).toMatchObject({ ok: true, result: { kind: 'tell', records: { raised: [{ source: 'billing', ref: 'inv_00042', state: 'failed' }], held: [{ source: 'billing', ref: 'inv_00044' }], complete: true } } });
        expect(readFinish({ result: 'cannot', reason: 'No access' }, 'watch')).toEqual({ ok: true, result: { kind: 'cannot', reason: 'No access' } });
        expect(recordsOf({})).toEqual({ raised: [], held: [], complete: false });
    });
});

describe('a check that was told it already said it stays quiet', () => {
    const brick: TaskBrick = { name: 'Brick', instructions: 'You are Brick.', providerId: 'universe-ai', deleted: false };
    const page = JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'failed' }, { id: 'inv_00044', status: 'failed' }, { id: 'inv_00050', status: 'failed' }] });

    function modelEnds(finish: Record<string, unknown>, checkpoint: Checkpoint | null, kind: DueRun['kind'] = 'watch', read = page) {
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/invoices' });
                    await opts.runTool(FINISH_CHECK_TOOL, finish);
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => JSON.parse(read),
            now: () => new Date('2026-12-07T06:00:00Z'),
        });
        return runner.run(run({ kind, ...(checkpoint ? { checkpoint } : {}) }), async () => true);
    }
    const tell = (raised: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({ result: 'tell_them', message: 'A payment failed.', raised, complete: true, ...extra });
    const failed = (ref: string, state = 'failed') => ({ source: 'billing', ref, state });
    const checkpoint = point(told('inv_00042', 'failed'), told('inv_00044', 'failed'));

    it('says nothing when every thing it would say was told in that same state, and keeps them as seen again', async () => {
        const outcome = await modelEnds(tell([failed('inv_00042'), failed('inv_00044')]), checkpoint);
        expect(outcome).toEqual({
            kind: 'result',
            result: { kind: 'nothing_new', progress: {}, records: { raised: [], held: [failed('inv_00042'), failed('inv_00044')], complete: true } },
        });
    });

    it('says it when one thing is new, or when a thing changed', async () => {
        const fresh = await modelEnds(tell([failed('inv_00042'), failed('inv_00050')]), checkpoint);
        expect(fresh).toMatchObject({ kind: 'result', result: { kind: 'tell', records: { held: [failed('inv_00042')], raised: [failed('inv_00050')] } } });
        const paidPage = JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'paid' }, { id: 'inv_00044', status: 'failed' }] });
        const changed = await modelEnds(tell([failed('inv_00042', 'paid')]), checkpoint, 'watch', paidPage);
        expect(changed).toMatchObject({ kind: 'result', result: { kind: 'tell', records: { raised: [failed('inv_00042', 'paid')] } } });
    });

    it('says it when the person was never told, or the check has no checkpoint at all', async () => {
        const seenOnly = point(told('inv_00042', null));
        expect(await modelEnds(tell([failed('inv_00042')]), seenOnly)).toMatchObject({ result: { kind: 'tell' } });
        expect(await modelEnds(tell([failed('inv_00042')]), null)).toMatchObject({ result: { kind: 'tell' } });
    });

    it('always delivers a briefing, and a goal that found its outcome is asked about, not held back', async () => {
        const briefing = await modelEnds(tell([failed('inv_00042')]), checkpoint, 'schedule');
        expect(briefing).toMatchObject({ result: { kind: 'tell' } });
        const reached = await modelEnds({ result: 'reached', message: 'Paid.', evidence: 'Receipt inv_00042 shows paid', raised: [failed('inv_00042', 'paid')] }, point(told('inv_00042', 'paid')), 'goal', page.replace('"failed"', '"paid"'));
        expect(reached).toMatchObject({ result: { kind: 'ask', ask: 'unsure' } });
    });

    it('a goal is silent about repeats too', async () => {
        const outcome = await modelEnds(tell([failed('inv_00042')], { status_line: 'Waiting on the bank' }), checkpoint, 'goal');
        expect(outcome).toMatchObject({ result: { kind: 'nothing_new', progress: { statusLine: 'Waiting on the bank' } } });
    });

    it('does not take a thing named without a state for a repeat of one told as failed: it is told as what it now is', async () => {
        const outcome = await modelEnds(tell([{ source: 'billing', ref: 'inv_00042' }]), checkpoint);
        expect(outcome).toMatchObject({ result: { kind: 'tell' } });
    });

    it('drops an id the run never saw, and a message that named one is never taken for only repeats', async () => {
        // inv_00042 is a repeat, inv_77777 was not in the tools' answers as written (it may be a new thing the model copied badly): the id is left
        // out of the records, but the message is NOT silenced, because it may be about that thing
        const outcome = await modelEnds(tell([failed('inv_00042'), failed('inv_77777')]), checkpoint);
        expect(outcome).toMatchObject({ result: { kind: 'tell', records: { raised: [], held: [failed('inv_00042')], complete: false } } });
        const invented = await modelEnds(tell([failed('inv_77777')]), checkpoint);
        expect(invented).toMatchObject({ result: { kind: 'tell' } });
        // The check spoke, but it cannot advance the complete-read watermark on an unverified result.
        expect((invented as { result: { records?: unknown } }).result.records).toEqual({ raised: [], held: [], complete: false });
    });
});

describe('what a check reports about what it told', () => {
    function setUp(model: BrickTaskModel['run']) {
        const reports: Array<{ runId: string; report: RunReport }> = [];
        const api: BrickRunnerApi = {
            claimDue: vi.fn(async () => ({ runs: [run({ checkpoint: point() })], held: [], failed: [] })),
            checkRun: vi.fn(async () => ({ ok: true as const })),
            keepDelivered: vi.fn(async () => true),
            keepTold: vi.fn(async () => true),
            keepHeldTold: vi.fn(async () => true),
            keepAsked: vi.fn(async () => true),
            report: vi.fn(async (runId, report) => {
                reports.push({ runId, report });
                return { tellPerson: false };
            }),
        };
        const say = vi.fn(async () => ({ ok: true as const, eventId: '$e1' }));
        const runner = new BrickRunner(api, { say } as never, { warn: vi.fn() }, { run: model });
        return { runner, api, say, reports };
    }
    const records = { raised: [{ source: 'billing', ref: 'inv_00042', state: 'failed' }], held: [{ source: 'billing', ref: 'inv_00044', state: 'failed' }], complete: true };

    it('keeps what the message carried with its delivery, and reports what the run saw, left out and whether it was complete', async () => {
        const outcome: TaskOutcome = { kind: 'result', result: { kind: 'tell', message: 'A payment failed.', needsYou: false, progress: {}, records } };
        const { runner, api, reports } = setUp(async () => outcome);
        await runner.tick();
        await runner.idle();
        expect(api.keepDelivered).toHaveBeenCalledWith('run-1', '$e1', { outcome: 'spoke', result: 'A payment failed.', raised: records.raised, held: records.held, complete: true });
        expect(reports[0].report).toMatchObject({ state: 'done', outcome: 'spoke', raised: records.raised, held: records.held, complete: true });
    });

    it('reports a quiet check with what it left out and that it looked at everything', async () => {
        const quiet: TaskOutcome = { kind: 'result', result: { kind: 'nothing_new', progress: {}, records: { raised: [], held: records.held, complete: true } } };
        const { runner, say, reports } = setUp(async () => quiet);
        await runner.tick();
        await runner.idle();
        expect(say).not.toHaveBeenCalled();
        expect(reports[0].report).toEqual({ attempt: 1, state: 'done', outcome: 'quiet', result: 'Nothing new', held: records.held, complete: true });
    });

    it('reports a check that named nothing exactly as before', async () => {
        const plain: TaskOutcome = { kind: 'result', result: { kind: 'tell', message: 'Hello.', needsYou: false, progress: {} } };
        const { runner, api, reports } = setUp(async () => plain);
        await runner.tick();
        await runner.idle();
        expect(api.keepDelivered).toHaveBeenCalledWith('run-1', '$e1', { outcome: 'spoke', result: 'Hello.' });
        expect(reports[0].report).toEqual({ attempt: 1, state: 'done', outcome: 'spoke', result: 'Hello.' });
    });
});

// --- the new rule against the old one, on made-up cases, before it speaks for anyone ----------------------------------------------------------

describe('the new rule against telling everything, on made-up cases', () => {
    type Case = { name: string; kind: DueRun['kind']; told: Checkpoint['told']; raised: RaisedRef[]; says: boolean };
    const failed = (ref: string, state = 'failed'): RaisedRef => ({ source: 'billing', ref, state });
    const cases: Case[] = [
        { name: 'the same failed payment again', kind: 'watch', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001')], says: false },
        { name: 'two failed payments, both told', kind: 'watch', told: [told('inv_1001', 'failed'), told('inv_1002', 'failed')], raised: [failed('inv_1001'), failed('inv_1002')], says: false },
        { name: 'one told, one new', kind: 'watch', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001'), failed('inv_1002')], says: true },
        { name: 'told as failed, now paid', kind: 'watch', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001', 'paid')], says: true },
        { name: 'seen before but never told', kind: 'watch', told: [told('inv_1001', null)], raised: [failed('inv_1001')], says: true },
        { name: 'nothing told yet', kind: 'watch', told: [], raised: [failed('inv_1001')], says: true },
        { name: 'a briefing with only told things', kind: 'schedule', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001')], says: true },
        { name: 'a goal with only told things', kind: 'goal', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001')], says: false },
        { name: 'a goal whose thing changed', kind: 'goal', told: [told('inv_1001', 'failed')], raised: [failed('inv_1001', 'paid')], says: true },
        { name: 'a message that names no thing', kind: 'watch', told: [told('inv_1001', 'failed')], raised: [], says: true },
    ];
    const brick: TaskBrick = { name: 'Brick', instructions: '', providerId: 'universe-ai', deleted: false };

    it.each(cases)('$name', async ({ kind, told: kept, raised, says }) => {
        const runner = new ModelTaskRunner({
            ai: {
                runBrickTask: vi.fn(async (opts: any) => {
                    await opts.runTool(READ_PAGE_TOOL, { url: 'https://billing.example/invoices' });
                    await opts.runTool(FINISH_CHECK_TOOL, { result: 'tell_them', message: 'Something to say.', raised });
                    return { ended: 'final' };
                }),
            } as never,
            brick: async () => brick,
            readPage: async () => ({ ids: ['inv_1001', 'inv_1002'] }),
        });
        const outcome = await runner.run(run({ kind, checkpoint: point(...kept) }), async () => true);
        // The old rule says everything the model wrote; the new one differs only by being silent about things already told in that very state
        expect(outcome.kind === 'result' && outcome.result.kind === 'tell').toBe(says);
    });
});
