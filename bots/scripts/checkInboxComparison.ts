/**
 * Offline only. Run from bots with "npx tsx scripts/checkInboxComparison.ts".
 * Fixed invented data through the real decision path. No model, App, sender, credentials or network.
 */
import { CheckReads } from '../server/BrickCheckReads';
import { decideCheck, itemReminder } from '../server/BrickCheckDecision';
import { dueRunOf, reminderText } from '../server/BrickRunner';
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
    args?: Partial<typeof notice> & { briefing?: string };
    records?: HandedRecord[];
    answer?: unknown;
    remind?: boolean;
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
    { name: 'Ordinary reminder', kind: 'reminder' },
];

export function comparison() {
    return cases.map(({ name, kind = 'watch', args, records, answer, remind }) => {
        const run = dueRunOf({
            kind, runId: 'run-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', timeZone: 'UTC',
            words: 'Check the inbox', attempt: 1, dueAt, itemReminder: remind,
            checkpoint: { ...before, told: records ?? before.told },
        })!;
        if (kind === 'reminder') return { name, before: reminderText(run), after: reminderText(run) };
        const finish = { ...notice, ...args };
        const proposed = readFinish(finish, kind);
        if ('error' in proposed) throw new Error(proposed.error);
        const reads = new CheckReads();
        reads.add(JSON.stringify(answer ?? { ids: [old.ref, fresh.ref] }));
        const result = remind ? itemReminder(run) : decideCheck(run, proposed.result, reads, finish, false);
        return {
            name,
            before: remind ? 'No item reminders' : finish.result === 'nothing_new' ? 'Nothing new' : finish.message,
            after: result && 'message' in result ? result.message : result?.kind === 'cannot' ? result.reason : 'Quiet',
        };
    });
}

if (require.main === module) console.table(comparison());
