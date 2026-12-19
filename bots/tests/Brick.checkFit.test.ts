/** The message of a check fits its budget even when hiding a secret makes the text longer, and it carries the offer only while the words are the model's own. Made-up ids. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));
// Hiding makes a text with more than one line longer (the way a secret that crosses two lines is hidden whole): only the joined message shows it
vi.mock('../server/hideSecretsInChat', async (original) => ({
    ...(await original<typeof import('../server/hideSecretsInChat')>()),
    hideSecrets: (text: string) => (text.includes('\n') ? text.replace(/ZZ/g, 'Z'.repeat(40)) : text),
}));

import { dueRunOf } from '../server/BrickRunner';
import { CheckReads } from '../server/BrickCheckReads';
import { decideCheck } from '../server/BrickCheckDecision';
import { readFinish } from '../server/BrickTaskRun';

const at = '2026-12-06T08:00:00.000Z';
const task = dueRunOf({ kind: 'watch', runId: 'occ-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:example.test', timeZone: 'UTC', words: 'Check the bills', attempt: 1, dueAt: '2026-12-07T08:00:00.000Z', checkpoint: { lastCompleteAt: at, told: [{ source: 'billing', ref: 'inv_00042', state: 'failed', toldState: 'failed', toldAt: at, settlement: 'open', remindAt: null }] } })!;
const decide = (args: Record<string, unknown>, ids: string[]) => {
    const reads = new CheckReads();
    reads.add(JSON.stringify({ invoices: ids.map((id) => ({ id })) }));
    const parsed = readFinish(args, 'watch');
    if ('error' in parsed) throw new Error(parsed.error);
    return decideCheck(task, parsed.result, reads, args, false);
};

describe('a message that hiding makes longer', () => {
    it('drops whole item lines until it fits, and never records a line it dropped', () => {
        const ids = Array.from({ length: 6 }, (_, i) => 'inv_4000' + i);
        const detail = (i: number) => `${i} ${'x'.repeat(230)} ZZ ZZ ZZ ZZ`;
        const raised = [{ source: 'billing', ref: 'inv_00042', state: 'failed' }, ...ids.map((ref, i) => ({ source: 'billing', ref, state: 'failed', detail: detail(i) }))];
        const outcome = decide({ result: 'tell_them', message: 'Payments failed.', raised, complete: true }, [...ids, 'inv_00042']);
        if (outcome.kind !== 'tell') throw new Error('expected a message');
        const carried = outcome.records?.raised.length ?? 0;
        expect(outcome.message.length).toBeLessThanOrEqual(1200);
        expect(carried).toBeGreaterThan(0);
        expect(carried).toBeLessThan(5);
        expect(outcome.names).toHaveLength(carried);
        // The last line that is told is whole, after hiding, not cut at the budget
        expect(outcome.message.endsWith(detail(carried - 1).replace(/ZZ/g, 'Z'.repeat(40)))).toBe(true);
        // Every line in the message is a whole line of a recorded thing
        expect(outcome.message.split('\n').filter(Boolean)).toHaveLength(carried);
        expect(outcome.records?.complete).toBe(false);
    });
});

describe('the offer of a message', () => {
    const offer = { tool: 'set_reminder', text: 'Look for the receipt', detail: '2026-12-18 09:00' };
    const asked = 'A payment failed. Shall I look for the receipt and remind you on 2026-12-18 09:00?';
    const ids = ['inv_50001'];
    const raised = [{ source: 'billing', ref: 'inv_50001', state: 'failed' }];

    it('goes with the model\'s own words about one thing, and never with a message built here or about several things', () => {
        const own = decide({ result: 'tell_them', message: asked, raised, complete: true, offer }, ids);
        expect(own).toMatchObject({ kind: 'tell', offer });
        // Several things: no yes could be about one of them
        const many = decide({ result: 'tell_them', message: asked, raised: [...raised, { source: 'billing', ref: 'inv_50002', state: 'failed' }], complete: true, offer }, [...ids, 'inv_50002']);
        expect(many).not.toHaveProperty('offer');
        // A message built from the details has no question to say yes to
        const built = decide({ result: 'tell_them', message: asked, raised: [{ source: 'billing', ref: 'inv_00042', state: 'failed' }, { ...raised[0], detail: 'It failed.' }], complete: true, offer }, [...ids, 'inv_00042']);
        expect(built).not.toHaveProperty('offer');
        // An offer that is not one reminder or watch goes nowhere
        expect(decide({ result: 'tell_them', message: asked, raised, complete: true, offer: { ...offer, tool: 'set_goal' } }, ids)).not.toHaveProperty('offer');
        // A hidden offer the message never says (another time, another thing) goes nowhere
        expect(decide({ result: 'tell_them', message: 'A payment failed. Shall I look for the receipt?', raised, complete: true, offer }, ids)).not.toHaveProperty('offer');
        expect(decide({ result: 'tell_them', message: asked, raised, complete: true, offer: { ...offer, detail: '2027-01-01 10:00' } }, ids)).not.toHaveProperty('offer');
    });

    it('goes with a goal question only when its words say it', () => {
        const goal = dueRunOf({ kind: 'goal', runId: 'occ-2', itemId: 'item-2', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:example.test', timeZone: 'UTC', words: 'Get the bills paid', attempt: 1, dueAt: '2026-12-07T08:00:00.000Z', checkpoint: { lastCompleteAt: at, told: [] } })!;
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: ids.map((id) => ({ id })) }));
        const ask = (message: string) => {
            const args = { result: 'ask_them', ask: 'unsure', message, raised, complete: true, offer };
            const parsed = readFinish(args, 'goal');
            if ('error' in parsed) throw new Error(parsed.error);
            return decideCheck(goal, parsed.result, reads, args, false);
        };
        expect(ask('Is it paid? Shall I look for the receipt and remind you on 2026-12-18 09:00?')).toMatchObject({ kind: 'ask', offer });
        expect(ask('Is it paid? Shall I look for the receipt?')).not.toHaveProperty('offer');
    });
});

