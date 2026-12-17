import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { comparison } from '../scripts/checkInboxComparison';
import { BrickRunner, dueRunOf, type BrickRunnerApi, type DueRun, type TaskOutcome } from '../server/BrickRunner';
import { CheckReads } from '../server/BrickCheckReads';
import { decideCheck, itemReminder } from '../server/BrickCheckDecision';
import { ModelTaskRunner } from '../server/BrickTaskModel';
import { checkpointOf, refsOf, type HandedRecord } from '../server/BrickCheckRecords';
import { readFinish, taskPrompt } from '../server/BrickTaskRun';

const at = '2026-12-06T08:00:00.000Z';
const dueAt = '2026-12-07T08:00:00.000Z';
const old = { source: 'app-1', ref: 'alert-123', state: 'open' };
const prior: HandedRecord = { ...old, toldState: old.state, toldAt: at, version: 3, settlement: 'open' };
const news = { source: 'app-1', ref: 'task-921', state: 'new' };
const run = (over: Partial<DueRun> = {}) => dueRunOf({
    kind: 'watch', runId: 'occ-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:example.test', timeZone: 'UTC',
    words: 'Check the inbox', attempt: 1, dueAt, checkpoint: { lastCompleteAt: at, told: [prior] }, ...over,
})!;
const checkpoint = (...told: HandedRecord[]) => ({ lastCompleteAt: at, told });
const brick = { name: 'Brick', instructions: '', providerId: 'test', deleted: false };
const proposed = { result: 'tell_them', message: 'Old news next to new news.', raised: [old, news], complete: true };
const answer = JSON.stringify({ ids: [old.ref, news.ref] });

function decide(args: Record<string, unknown>, check = run(), responses = [answer]) {
    const reads = new CheckReads();
    for (const text of responses) reads.add(text);
    const result = readFinish(args, check.kind);
    if ('error' in result) throw new Error(result.error);
    return decideCheck(check, result.result, reads, args, false);
}

it('keeps last run, complete-read watermark, delivered quotation and settlement independent', () => {
    const task = run({
        history: { lastRun: { at: dueAt, outcome: 'failed', complete: false }, lastMessage: { at, result: 'See the alert. zm_83aXv1z…' } },
        checkpoint: checkpoint({ ...prior, settlement: 'remind', remindAt: dueAt }),
    });
    const prompt = taskPrompt(task, brick, new Date(dueAt));
    expect(prompt).toContain('Last run at Mon, Dec 7, 2026, 8:00 AM (UTC): failed. Read everything: no.');
    expect(prompt).toContain('Last delivered at Sun, Dec 6');
    expect(prompt).toContain('quotation may be cut');
    expect(prompt).toContain('See the alert.');
    expect(prompt).not.toContain('zm_83');
    expect(prompt).toContain('remind at Mon, Dec 7');
    expect(prompt).toContain('version 3');
    expect(prompt).toContain('look from there');
    expect(prompt).toContain('check for a later receipt');
    expect(run({ history: { lastRun: null, lastMessage: { at, result: 'X'.repeat(1300) } } }).history!.lastMessage!.result).toHaveLength(1000);
    expect(taskPrompt({ ...task, kind: 'reminder' }, brick, new Date(dueAt))).not.toContain('See the alert.');
});

it('never hands contact information, prose, links or made-up keys out as records', () => {
    for (const secret of ['Unpaid bill from Example', 'sara@example.test', 'This is a sentence.', 'https://example.test/bill', 'zm_7Xa2']) {
        for (const field of ['source', 'ref', 'state', 'toldState', 'toldAt', 'remindAt']) {
            const planted = { ...prior, [field]: secret };
            const checked = checkpointOf(checkpoint(planted));
            expect(JSON.stringify(checked)).not.toContain(secret);
            expect(JSON.stringify(refsOf([planted]))).not.toContain(secret);
            expect(taskPrompt(run({ checkpoint: checkpoint(planted) }), brick, new Date(dueAt))).not.toContain(secret);
        }
    }
    expect(refsOf([{ ...old, ref: '<CAF3=abc+def@mail.example.com>' }])).toHaveLength(1);
});

it('uses opaque fields from the actual App, never a catalogue, body, title, sender, substring or a guessed connection', () => {
    const reads = new CheckReads();
    reads.add(JSON.stringify({ id: 'ignored-1' }), null);
    reads.add(JSON.stringify([{ type: 'text', text: JSON.stringify({ id: 'the-real-1', sender: 'sender77', subject: 'subject77', body: 'word123' }) }]), 'app-2');
    const refs = ['the-real-1', 'ignored-1', 'real-1', 'word123', 'sender77', 'subject77'].map((ref) => ({ ...old, ref }));
    expect(reads.verify(refs).map((v) => v.actual)).toEqual([{ ...old, ref: 'the-real-1', source: 'app-2' }]);
    reads.add(JSON.stringify({ id: 'the-real-1' }), 'app-3');
    expect(reads.verify(refs)).toEqual([]);
});

it('delivers only fresh item text from a mixed message and keeps chat names out of reported facts', () => {
    const result = decide({ ...proposed, raised: [{ ...old, name: 'Postline', detail: 'Old news.' }, { ...news, name: 'Design', detail: 'Design review at 1.' }] });
    expect(result).toMatchObject({ kind: 'tell', message: 'Design review at 1.', names: ['Design'], records: { raised: [news], held: [old], complete: true } });
    expect(JSON.stringify(result)).not.toMatch(/Postline|Old news/);
});

it.each(['done', 'got_it', 'remind'] as const)('honours %s until the state changes', (settlement) => {
    const check = run({ checkpoint: checkpoint({ ...prior, settlement, remindAt: dueAt }) });
    expect(decide({ ...proposed, raised: [old] }, check)).toMatchObject({ kind: 'nothing_new', records: { raised: [], held: [old] } });
    expect(decide({ ...proposed, raised: [{ ...old, state: 'resolved' }] }, check)).toMatchObject({ kind: 'tell' });
    const briefing = decide({ ...proposed, raised: [{ ...old, name: 'Postline' }] }, { ...check, kind: 'schedule' });
    expect(briefing).toMatchObject({ kind: 'tell', message: 'Nothing new in this check.' });
});

it('always delivers a briefing with only one compact open line, without repeating the old paragraph', () => {
    const check = run({ kind: 'schedule', checkpoint: checkpoint(prior, { ...prior, ref: news.ref, settlement: 'done' }) });
    const result = decide({ ...proposed, briefing: 'Design review at 1.', raised: [{ ...old, name: 'Postline' }] }, check);
    expect(result).toMatchObject({ kind: 'tell', message: 'Design review at 1.\nStill open: Postline', records: { raised: [], held: [old] } });
    expect(decide({ result: 'cannot', reason: 'I could not read my inbox.' }, check)).toMatchObject({ kind: 'tell', message: 'I could not read my inbox.' });
});

it('matches a later receipt on the same thing, even in reverse order, and reports a reversal after settlement', () => {
    const bill = { ...old, state: 'failed' };
    const failed = { invoice_id: old.ref, status: 'failed', date: at };
    const receipt = { invoice_id: old.ref, status: 'paid', date: dueAt };
    const check = run({ checkpoint: checkpoint({ ...prior, state: 'failed', toldState: 'failed' }) });
    const finish = { ...proposed, raised: [bill], message: 'This bill is unpaid.' };
    expect(decide(finish, check, [JSON.stringify([receipt, failed])])).toMatchObject({ kind: 'tell', message: 'A later receipt shows the payment was settled.', records: { raised: [{ ...bill, state: 'paid' }] } });
    expect(decide(finish, check, [JSON.stringify([failed, { ...receipt, invoice_id: 'other-1' }])])).toMatchObject({ kind: 'nothing_new' });
    const settled = run({ checkpoint: checkpoint({ ...prior, state: 'paid', toldState: 'paid', settlement: 'done' }) });
    expect(decide(finish, settled, [JSON.stringify([receipt, failed])])).toMatchObject({ kind: 'nothing_new' });
    const reversed = { ...receipt, date: '2026-12-08T08:00:00Z', status: 'reversed' };
    expect(decide({ ...finish, held: [bill], raised: [] }, settled, [JSON.stringify([receipt, reversed])])).toMatchObject({ message: 'The payment was reversed.' });
});

it('requires an actual second read of that invoice from that App before announcing a failure', async () => {
    const bill = { ...news, state: 'failed' };
    const finish = { ...proposed, raised: [bill] };
    const app = { definitions: [], waiting: () => false, has: () => true, call: async (_name: string, args: { first: boolean }, source: (id: string) => void) => {
        source(old.source);
        return args.first ? answer : '{"items":[]}';
    } };
    const model = new ModelTaskRunner({
        ai: { runBrickTask: async ({ runTool }) => {
            await runTool('inbox', { first: true });
            expect(await runTool('finish_check', finish)).toContain('Look again');
            await runTool('inbox', { search: 'unrelated' });
            expect(await runTool('finish_check', finish)).toContain('Look again');
            await runTool('inbox', { search: 'receipt ' + bill.ref });
            expect(await runTool('finish_check', finish)).toContain('"ok"');
            return { ended: 'final' };
        } }, brick: async () => brick, apps: { open: async () => app }, readPage: async () => ({}),
    });
    expect(await model.run(run(), async () => true)).toMatchObject({ result: { kind: 'tell', records: { raised: [bill] } } });
});

it.each([{ error: 'read failed' }, { access: 'denied' }, { truncated: true }, { partial: true }, { nextPageToken: 'more' }])('cannot turn an incomplete read into an empty inbox %j', (failed) => {
    const responses = [JSON.stringify(failed), answer];
    const finish = { result: 'nothing_new', complete: true };
    expect(decide(finish, run(), responses).kind).toBe('cannot');
    expect(decide(proposed, run(), responses)).toMatchObject({ kind: 'tell', records: { complete: false } });
    expect(decide(proposed, run({ kind: 'schedule' }), responses)).toMatchObject({ kind: 'tell', message: expect.stringContaining("couldn't check everything") });
});

it('treats a rejected App and a later successful page as a partial read even when finish claims success', async () => {
    const model = new ModelTaskRunner({
        ai: { runBrickTask: async ({ runTool }) => {
            await runTool('inbox', {});
            await runTool('read_web_page', {});
            await runTool('finish_check', { result: 'nothing_new', complete: true });
            return { ended: 'final' };
        } },
        brick: async () => brick,
        apps: { open: async () => ({ definitions: [], has: () => true, call: async () => { throw new Error('offline'); }, waiting: () => false }) },
        readPage: async () => ({ items: [] }),
    });
    expect(await model.run(run(), async () => true)).toMatchObject({ result: { kind: 'cannot' } });
});

function dispatch(task: DueRun, outcome: TaskOutcome, kept = true) {
    const api: BrickRunnerApi = {
        claimDue: vi.fn(async () => ({ runs: [task], held: [] })),
        checkRun: vi.fn(async () => ({ ok: true as const })), keepDelivered: vi.fn(async () => kept),
        report: vi.fn(async () => ({ tellPerson: false })), keepTold: vi.fn(), keepHeldTold: vi.fn(),
    };
    const model = vi.fn(async () => outcome);
    const say = vi.fn(async () => ({ ok: true as const, eventId: '$notification' }));
    const runner = new BrickRunner(api, { say }, { warn: vi.fn() }, { run: model });
    return { model, say, api, fire: async () => { await runner.tick(); await runner.idle(); } };
}

it('fires just the chosen occurrence at its time, with no model call, and does not advance the complete read', async () => {
    const chosen = { ...prior, settlement: 'remind' as const, remindAt: dueAt };
    const later = { ...chosen, ref: 'later-31', remindAt: '2026-12-07T08:01:00Z' };
    const task = run({ itemReminder: true, checkpoint: checkpoint(chosen, later, { ...prior, ref: 'closed-1', settlement: 'done', remindAt: dueAt }) });
    expect(itemReminder({ ...task, dueAt: at })).toBeNull();
    const { fire, model, say, api } = dispatch(task, { kind: 'failed', error: 'no model here' });
    await fire();
    expect(model).not.toHaveBeenCalled();
    expect(say).toHaveBeenCalledWith('brick-1', '@p:example.test', 'Reminder: Item from 8:00 AM', expect.stringMatching(/^brick-run:occ-1:[0-9a-f]{12}$/),
        { check: { v: 1, runId: 'occ-1', itemId: 'item-1', items: [{ name: 'Item from 8:00 AM' }] } });
    expect(api.keepDelivered).toHaveBeenCalledWith('occ-1', '$notification', { outcome: 'spoke', raised: [old], result: 'Reminder: Item from 8:00 AM' });
    expect(api.report).toHaveBeenCalledWith('occ-1', { attempt: 1, outcome: 'spoke', state: 'done', raised: [old], result: 'Reminder: Item from 8:00 AM' });
    const missing = dispatch(run({ itemReminder: true, checkpoint: null }), { kind: 'failed', error: 'no model here' });
    await missing.fire();
    expect(missing.model).not.toHaveBeenCalled();
    expect(missing.api.report).not.toHaveBeenCalled();
});

it('keeps a missed delivery pending and reports a recovered one without calling the model or speaking twice', async () => {
    const result = decide(proposed);
    const dropped = dispatch(run(), { kind: 'result', result }, false);
    await dropped.fire();
    expect(dropped.api.report).not.toHaveBeenCalled();
    const task = run({ deliveredEventId: '$notification', deliveredReport: { outcome: 'spoke', result: 'News', raised: [news] }, attempt: 2 });
    const restart = dispatch(task, { kind: 'result', result });
    await restart.fire();
    expect(restart.model).not.toHaveBeenCalled();
    expect(restart.say).not.toHaveBeenCalled();
    expect(restart.api.report).toHaveBeenCalledWith('occ-1', { state: 'done', outcome: 'spoke', attempt: 2, result: 'News', raised: [news] });
});

it('keeps private names in the chat field in order, with no labels in the stored record or report', async () => {
    const task = run({ checkpoint: checkpoint() });
    const result = decide({ ...proposed, raised: [{ ...news, name: 'Design' }, { ...old, name: 'Postline' }] }, task);
    const { say, api, fire } = dispatch(task, { kind: 'result', result });
    await fire();
    expect(say).toHaveBeenCalledWith('brick-1', '@p:example.test', proposed.message, expect.stringMatching(/^brick-run:occ-1:[0-9a-f]{12}$/),
        { check: { v: 1, runId: 'occ-1', itemId: 'item-1', items: [{ name: 'Design' }, { name: 'Postline' }] } });
    expect(JSON.stringify([vi.mocked(api.report).mock.calls, vi.mocked(api.keepDelivered).mock.calls])).not.toMatch(/Postline|Design/);
});

it.each([['Alert zm_7X', 'a2Ku9', 'Status'], ['Alert', 'zm_7X', 'a2Ku9']])('hides made-up keys across message and labels before sending or saving', async (message, first, second) => {
    const task = run({ checkpoint: checkpoint() });
    const result = decide({ ...proposed, message, raised: [{ ...news, name: first }, { ...old, name: second }] }, task);
    const { say, api, fire } = dispatch(task, { kind: 'result', result });
    await fire();
    expect(JSON.stringify([say.mock.calls, vi.mocked(api.report).mock.calls, vi.mocked(api.keepDelivered).mock.calls])).not.toMatch(/zm_7X|a2Ku9/);
});

it('runs the comparison with fake inboxes and no live senders', () => {
    const cases = comparison();
    expect(cases).toHaveLength(20);
    expect(cases.find((row) => row.name === 'Late arrival in the window')?.after).toBe('A new bill failed.');
    expect(cases.filter((row) => row.name.endsWith(' read')).every((row) => row.after?.includes("couldn't"))).toBe(true);
    expect(cases.find((row) => row.name === 'Ordinary reminder')?.after).toBe('Reminder: Check the inbox');
});

it('keeps item 51 quiet using only its version digest outside the prompt, while a new version still speaks', () => {
    const digest = createHash('sha256').update(JSON.stringify([old.source, old.ref, old.state])).digest('hex');
    const task = run({ checkpoint: { ...checkpoint(...Array.from({ length: 50 }, (_, i) => ({ ...prior, ref: 'other-' + i }))), repeats: [digest, 'https://example.test/secret'] } });
    const prompt = taskPrompt(task, brick, new Date(dueAt));
    expect(task.checkpoint!.repeats).toEqual([digest]);
    expect(prompt).not.toContain(digest);
    expect(prompt).not.toContain(old.ref);
    expect(decide({ ...proposed, raised: [old] }, task)).toMatchObject({ kind: 'nothing_new', records: { held: [old] } });
    expect(decide({ ...proposed, raised: [{ ...old, state: 'resolved' }] }, task)).toMatchObject({ kind: 'tell' });
});

it('never quotes a settled item hidden in held prose and keeps a missing reference out of the checkpoint', () => {
    const task = run({ kind: 'schedule', checkpoint: checkpoint({ ...prior, settlement: 'done' }) });
    const briefing = decide({ ...proposed, raised: [], held: [old], briefing: 'Your morning.', message: 'The old alert is still open.' }, task);
    expect(briefing).toMatchObject({ kind: 'tell', message: 'Your morning.' });
    expect(decide({ ...proposed, raised: [news], held: [{ ...old, ref: 'missing' }] })).toMatchObject({ records: { complete: false } });
    expect(decide({ result: 'nothing_new', complete: true }, run(), []).kind).toBe('cannot');
});

it('does not ask or act around a pending card even when the model says it reached the goal', async () => {
    const task = run({ kind: 'goal' });
    const model = new ModelTaskRunner({
        ai: { runBrickTask: async ({ runTool }) => {
            await runTool('finish_check', { ...proposed, result: 'reached', evidence: 'Not yet' });
            return { ended: 'final' };
        } }, brick: async () => brick, readPage: async () => ({}),
        apps: { open: async () => ({ definitions: [], has: () => true, call: async () => '{}', waiting: () => true }) },
    });
    expect(await model.run(task, async () => true)).toEqual({ kind: 'result', result: { kind: 'nothing_new', progress: {} } });
});

it('two overlapping claims of one occurrence send one notice for the new version', async () => {
    const task = run();
    const sent = { kind: 'result' as const, result: decide(proposed) };
    const { fire, api, model, say } = dispatch(task, sent);
    vi.mocked(api.claimDue).mockResolvedValueOnce({ runs: [task, { ...task, attempt: 2 }], held: [] });
    await fire();
    expect(model).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledTimes(1);
    expect(api.report).toHaveBeenCalledWith('occ-1', expect.objectContaining({ attempt: 2, raised: [news] }));
});

it('the App that was approved supplies the id after routing, even when the model names a different source', async () => {
    const { TaskApps } = await import('../server/BrickTaskApps');
    const app = 'f38a7c58-7ec7-49e9-9262-9d770b64ca65';
    const apps = new TaskApps({
        discover: async () => ({
            tools: [{ type: 'function', function: { name: 'read_items', description: 'Read items', parameters: {} } }],
            servers: new Map([['read_items', { serverId: app, serverUrl: 'https://example.test', authType: 'none', fingerprint: 'test' }]]),
        }),
        gate: { decide: async () => ({ kind: 'run', heading: 'looksUp', policyRevision: 1, fingerprint: 'test' }) } as never,
        room: vi.fn(), approvals: { propose: vi.fn() }, call: async () => [{ type: 'text', text: answer }],
    });
    const check = new ModelTaskRunner({
        ai: { runBrickTask: async ({ runTool }) => {
            expect(await runTool('read_items', {})).toContain(app);
            await runTool('finish_check', { ...proposed, raised: [news] });
            return { ended: 'final' };
        } },
        brick: async () => brick, readPage: async () => ({}), apps,
    });
    expect(await check.run(run(), async () => true)).toMatchObject({ result: { records: { raised: [{ ...news, source: app }] } } });
});

it.each(['ask', 'reached'] as const)('keeps the exact chat event for a goal result carrying items (%s)', async (kind) => {
    const task = run({ kind: 'goal', checkpoint: checkpoint() });
    const result = decide({ ...proposed, result: kind === 'ask' ? 'ask_them' : 'reached', ask: 'unsure', evidence: 'Confirmed.', raised: [{ ...news, name: 'Design' }] }, task);
    const { say, api, fire } = dispatch(task, { kind: 'result', result });
    vi.mocked(api.report).mockResolvedValue({ tellPerson: false, askPerson: 'unsure' });
    api.keepAsked = vi.fn(async () => true);
    await fire();
    expect(say).toHaveBeenCalledWith('brick-1', '@p:example.test', expect.stringContaining(proposed.message), kind === 'ask' ? 'brick-run:occ-1' : expect.stringMatching(/^brick-run:occ-1:[0-9a-f]{12}$/),
        { check: { v: 1, runId: 'occ-1', itemId: 'item-1', items: [{ name: 'Design' }] } });
    expect(api.keepDelivered).toHaveBeenCalledWith('occ-1', '$notification', expect.objectContaining({
        outcome: kind === 'ask' ? 'waiting' : 'spoke', result: kind === 'ask' ? proposed.message : 'Confirmed.', raised: [news],
    }));
    expect(api.keepAsked).toHaveBeenCalledTimes(kind === 'ask' ? 1 : 0);
});
