/**
 * Offline only. Run from bots with "npx tsx scripts/checkInboxComparison.ts".
 * Fixed invented data through the real decision path. No model, App, sender, credentials or network.
 */
import { itemReminder } from '../server/BrickCheckDecision';
import { dueRunOf, reminderText } from '../server/BrickRunner';
import { ModelTaskRunner } from '../server/BrickTaskModel';
import { readFinish } from '../server/BrickTaskRun';
import type { HandedRecord } from '../server/BrickCheckRecords';

const at = '2026-12-06T08:00:00.000Z';
const dueAt = '2026-12-07T08:00:00.000Z';
const old = { source: 'inbox', ref: 'bill-101', state: 'failed', name: 'Old bill', detail: 'The old bill failed.' };
const fresh = { ...old, ref: 'bill-102', name: 'New bill', detail: 'A new bill failed.' };
const told: HandedRecord = { source: old.source, ref: old.ref, state: old.state, toldState: old.state, toldAt: at };
const paid = { ...old, state: 'paid', name: 'First bill', detail: 'A receipt arrived.' };
const notice = { result: 'tell_them', message: 'The same bill in different words.', raised: [old], complete: true };
const before = { lastCompleteAt: at, told: [told] };

interface Sample {
    name: string;
    kind?: 'watch' | 'schedule' | 'goal' | 'reminder';
    args?: Partial<typeof notice> & { briefing?: string; held?: typeof old[] };
    records?: HandedRecord[];
    answer?: unknown;
    remind?: boolean;
    /** The model looks once and finishes: no lookup for a later receipt, so the finish gate has to turn a bill away. */
    oneRead?: boolean;
}

const cases: Sample[] = [
    { name: 'Reworded alert' },
    { name: 'Two alerts already told', records: [told, { ...told, ref: fresh.ref }], args: { raised: [old, fresh] } },
    { name: 'New alongside old', args: { raised: [old, fresh] } },
    { name: 'Failed bill then receipt', answer: [{ invoiceId: old.ref, at, status: 'failed' }, { invoiceId: old.ref, at: dueAt, status: 'paid' }] },
    { name: 'Seen but never told', records: [{ ...told, toldAt: null, toldState: null }] },
    { name: 'One-shot watch', records: [] },
    { name: 'Briefing, no fresh items', kind: 'schedule', args: { briefing: 'Nothing new in your inbox.' } },
    { name: 'Goal, same item', kind: 'goal' },
    { name: 'Goal, changed item', kind: 'goal', args: { raised: [paid], message: paid.detail } },
    { name: 'News without an id', args: { raised: [], message: 'The library is open.' } },
    { name: 'Reversal', records: [{ ...told, state: 'paid', toldState: 'paid' }], args: { raised: [{ ...old, state: 'reversed' }], message: 'The payment was reversed.' } },
    { name: 'Got it then a change', records: [{ ...told, settlement: 'got_it' }], args: { raised: [paid], message: paid.detail } },
    { name: 'Done then a new version', records: [{ ...told, settlement: 'done' }], args: { raised: [paid], message: paid.detail } },
    { name: 'Picked reminder due', records: [{ ...told, settlement: 'remind', remindAt: dueAt }], remind: true },
    { name: 'Undo Done, back to open', kind: 'schedule', records: [{ ...told, settlement: 'open' }] },
    { name: 'Failed read', answer: { error: 'unavailable' }, args: { result: 'nothing_new', raised: [] } },
    { name: 'Partial read', answer: { partial: true }, args: { result: 'nothing_new', raised: [] } },
    { name: 'Permission refused', answer: { permission: 'denied' }, args: { result: 'nothing_new', raised: [] } },
    { name: 'Late arrival in the window', args: { raised: [fresh], message: fresh.detail } },
    { name: 'Late arrival, looked once only', args: { raised: [fresh], message: fresh.detail }, oneRead: true },
    { name: 'Ordinary reminder', kind: 'reminder' },
];

const BILL_STATES = ['bill', 'unpaid', 'due', 'payment_failed', 'failed'];

/** The same path a real check takes: a fake App answers the reads, the model's finish goes through the finish gate (no model, no network). */
export async function comparison() {
    const rows = [];
    for (const { name, kind = 'watch', args, records, answer, remind, oneRead } of cases) {
        const run = dueRunOf({
            kind, runId: 'run-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', timeZone: 'UTC',
            words: 'Check the inbox', attempt: 1, dueAt, itemReminder: remind,
            checkpoint: { ...before, told: records ?? before.told },
        })!;
        if (kind === 'reminder') {
            rows.push({ name, before: reminderText(run), after: reminderText(run) });
            continue;
        }
        const finish = { ...notice, ...args };
        const proposed = readFinish(finish, kind);
        if ('error' in proposed) throw new Error(proposed.error);
        let verdict = '';
        const app = {
            definitions: [], waiting: () => false, fault: () => null, drafts: () => 0, showDrafts: async () => {}, has: () => true,
            // A search for a later receipt finds nothing: its answer is whole and empty
            call: async (_tool: string, call: Record<string, unknown>, source: (id: string) => void) => {
                source(old.source);
                return call.search ? '{"items":[]}' : JSON.stringify(answer ?? { ids: [old.ref, fresh.ref] });
            },
        };
        const model = new ModelTaskRunner({
            ai: { runBrickTask: async ({ runTool }) => {
                await runTool('inbox', { list: true });
                // A bill the finish names gets a lookup for its own reference, like a real check that follows the gate
                const named = [...(Array.isArray(finish.raised) ? finish.raised : []), ...(Array.isArray(finish.held) ? finish.held : [])];
                if (!oneRead) for (const one of named) if (BILL_STATES.includes(one.state)) await runTool('inbox', { search: 'receipt ' + one.ref });
                verdict = await runTool('finish_check', finish);
                return { ended: 'final' };
            } },
            brick: async () => ({ name: 'Brick', instructions: '', providerId: 'test', deleted: false }),
            apps: { open: async () => app }, readPage: async () => ({}),
        });
        const outcome = remind ? null : await model.run(run, async () => true);
        const result = remind ? itemReminder(run) : outcome?.kind === 'result' ? outcome.result : null;
        rows.push({
            name,
            before: remind ? 'No item reminders' : finish.result === 'nothing_new' ? 'Nothing new' : finish.message,
            after: verdict.includes('Look again') ? 'Turned away: look again' : result && 'message' in result ? result.message : result?.kind === 'cannot' ? result.reason : 'Quiet',
        });
    }
    return rows;
}

if (require.main === module) comparison().then((rows) => console.table(rows));
