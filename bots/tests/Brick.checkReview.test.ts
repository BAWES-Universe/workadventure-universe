/** What the independent read of #2499 found, one test each. Every id, name and word below is made up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { MemoryOffers, RedisOffers, itemAnswerOnly, setOfferStore, withCheckReply } from '../ai/BrickCheckChat';
import { forgetTaskSettings, runTaskTool, type TaskToolContext } from '../ai/BrickTasks';
import type { MatrixEvent } from '../matrix/MatrixEvent';
import type { AdminApiService, DeliveredCheck } from '../server/AdminApiService';
import { CheckReads } from '../server/BrickCheckReads';
import { RedisReceipts } from '../server/BrickReceipts';
import { BrickRunner, dueRunOf, type BrickRunnerApi, type TaskOutcome } from '../server/BrickRunner';
import type { CheckMessage } from '../server/BrickCheckRecords';

const bot = '10000000-1111-4222-8333-444455556666';
const owner = 'owner-uuid';
const check = '20000000-1111-4222-8333-444455556666';
const runId = '30000000-1111-4222-8333-444455556666';
const recordId = '40000000-1111-4222-8333-444455556666';
const now = Date.parse('2026-12-07T04:00:00.000Z');
const eventId = '$check';
const offered = { tool: 'set_reminder' as const, text: 'Look for the receipt', detail: '2026-12-07 09:30:00' };
const body = 'Your Postline bill was due. Shall I look for the receipt and remind you on 2026-12-07 09:30:00?';
const field = { v: 1, runId, itemId: check, items: [{ name: 'Postline' }], offer: offered };
const checkPost: MatrixEvent = { type: 'm.room.message', room_id: '!r:test', sender: '@brick:test', event_id: eventId, content: { msgtype: 'm.text', body, 'universe.check': field } };
const chatPost: MatrixEvent = { type: 'm.room.message', room_id: '!r:test', sender: '@brick:test', event_id: '$chat', content: { msgtype: 'm.text', body: 'Shall I remind you to call home at 9?' } };

function chat(words: string, lastSaid: MatrixEvent | null) {
    const delivery: DeliveredCheck = {
        itemId: check, runId, words: 'Watch my bills', deliveredEventId: eventId, deliveredAt: '2026-10-01T03:58:00.000Z', current: true, pendingApproval: false, result: body, raisedCount: 1,
        records: [{ id: recordId, version: 1, index: 0, toldRunId: runId, toldEventId: eventId, settlement: 'open', remindAt: null, canUndo: false, lastActionId: null }],
    };
    const admin = {
        isConfigured: () => true,
        brickItemSettings: vi.fn(async () => ({ ok: true, timeZone: 'Asia/Kuwait', limits: {} })),
        deliveredChecks: vi.fn(async () => ({ ok: true, messages: [delivery] })),
        listBrickItems: vi.fn(async () => ({ ok: true, items: [{ id: check, kind: 'goal', state: 'on', asking: 'unsure' }] })),
        setBrickItem: vi.fn(),
    };
    const context: TaskToolContext = { admin: admin as unknown as AdminApiService, botId: bot, userId: owner, now: () => now };
    const reply = {
        botId: bot, userId: owner, botUserId: '@brick:test', roomId: '!r:test', words,
        stillTheirs: () => true, read: async () => checkPost, lastSaid: async () => lastSaid,
    };
    const only = (tool: string, args: Record<string, unknown> = {}) => itemAnswerOnly(context.admin, bot, owner, tool, args);
    return { admin, context, reply, only };
}

const reminder = { text: offered.text, when: offered.detail };

beforeEach(() => {
    forgetTaskSettings();
    setOfferStore(new MemoryOffers());
});

describe('a short answer is about a check only when a check is what was answered', () => {
    it.each(['yes', 'done'])('lets "%s" answer what the Brick said after the check', async (words) => {
        const { reply, only, admin } = chat(words, chatPost);
        await withCheckReply(reply, async () => {
            expect(await only('set_reminder', { text: 'Call home', when: '2026-12-07 09:00:00' })).toBe(false);
            expect(await only('change_task', { action: 'cancel', id: check })).toBe(false);
        });
        expect(admin.deliveredChecks).not.toHaveBeenCalled();
    });

    it('still holds a yes to the check when the check is the last thing said', async () => {
        const { reply, only, admin } = chat('yes', checkPost);
        await withCheckReply(reply, async () => {
            expect(await only('set_reminder', { text: 'Something else', when: offered.detail })).toBe(true);
            expect(await only('set_reminder', reminder)).toBe(false);
        });
        expect(admin.deliveredChecks).toHaveBeenCalledWith(bot, owner, { eventId });
    });

    it.each(['yes', 'done'])('lets "%s" close a goal that asked, under its own question', async (words) => {
        const { reply, only } = chat(words, checkPost);
        await withCheckReply(reply, async () => {
            expect(await only('change_task', { action: 'close', id: check })).toBe(false);
            expect(await only('change_task', { action: 'cancel', id: check })).toBe(true);
        });
    });
});

describe('an offer whose yes made nothing', () => {
    const yesTwice = async (first: () => Promise<unknown>) => {
        const { reply, context, admin } = chat('yes', checkPost);
        admin.setBrickItem.mockImplementationOnce(first).mockResolvedValue({ ok: false, status: 409, error: 'x', code: 'off' });
        for (let turn = 0; turn < 2; turn++) await withCheckReply(reply, () => runTaskTool('set_reminder', reminder, context));
        return admin.setBrickItem.mock.calls.length;
    };

    it('can be taken up again after Orbit refused it', async () => {
        expect(await yesTwice(async () => ({ ok: false, status: 409, error: 'x', code: 'off' }))).toBe(2);
    });

    it('stays used when the answer was lost', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        expect(await yesTwice(async () => { throw new Error('timeout'); })).toBe(1);
    });
});

describe('a store that is expected and down', () => {
    it('is never read as no store', async () => {
        const receipts = new RedisReceipts(() => null, console, () => true);
        expect(await receipts.put(runId, { eventId, kept: { outcome: 'spoke', result: 'x' } })).toBe(false);
        await expect(receipts.get(runId)).rejects.toThrow('down');
        await expect(new RedisOffers(() => null, undefined, () => true).claim(eventId)).rejects.toThrow('down');
    });
});

describe('a try sent again that lists the same things in another order', () => {
    it('gives Orbit the order of the message that is in the chat', async () => {
        const rent = { source: 'billing', ref: 'inv_rent', state: 'due' };
        const phone = { source: 'billing', ref: 'inv_phone', state: 'due' };
        let first: CheckMessage | undefined;
        const kept = vi.fn(async () => true);
        const send = async (attempt: number, raised: typeof rent[], names: string[]) => {
            const run = dueRunOf({ kind: 'watch', runId: 'occ-1', itemId: 'item-1', brickId: 'brick-1', userId: 'person-1', matrixUserId: '@p:test', timeZone: 'UTC', words: 'Bills', attempt, dueAt: '2026-12-07T08:00:00.000Z' })!;
            const outcome: TaskOutcome = { kind: 'result', result: { kind: 'tell', needsYou: false, progress: {}, message: 'Two bills.', names, records: { raised, held: [], complete: true } } };
            const api: BrickRunnerApi = {
                claimDue: async () => ({ runs: [run], held: [] }), checkRun: async () => ({ ok: true }), keepDelivered: kept,
                report: async () => ({ tellPerson: false }), keepTold: async () => true, keepHeldTold: async () => true,
            };
            const runner = new BrickRunner(api, {
                say: async (_brick, _person, text, _txn, extra) => {
                    if (!first) {
                        first = extra!.check;
                        return { ok: false, reason: 'unsure' };
                    }
                    return { ok: true, eventId, earlier: { words: text, sameThings: true, order: first.told } };
                },
            }, { warn: () => undefined }, { run: async () => outcome });
            await runner.tick();
            await runner.idle();
        };
        await send(1, [rent, phone], ['Rent', 'Phone']);
        await send(2, [phone, rent], ['Phone', 'Rent']);
        expect(kept).toHaveBeenCalledWith('occ-1', eventId, expect.objectContaining({ raised: [rent, phone] }));
    });
});

describe('what the evidence may claim', () => {
    const state = (source: string, said: string) => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ rows: [{ id: 'row-0001', status: source }] }), 'app-1', {});
        return reads.verify([{ source: 'app-1', ref: 'row-0001', state: said }])[0].actual.state;
    };

    it('leaves news that is not about money in its own words', () => {
        expect(state('overdue', 'due')).toBe('due');
        expect(state('failed', 'broken')).toBe('broken');
        expect(state('cancelled', 'new')).toBe('new');
        expect(state('declined', 'paid')).toBe('declined');
    });

    it('takes a second look as enough for a failed build, never for a failed invoice', () => {
        const build = [{ source: 'ci', ref: 'build-12', state: 'failed' }];
        const reads = new CheckReads();
        reads.add(JSON.stringify({ builds: [{ id: 'build-12', status: 'failed' }] }), 'ci', { list: 'builds' });
        expect(reads.needsReceiptLookup(build)).toBe(true);
        reads.add(JSON.stringify({ build: { id: 'build-12', log: 'x' } }), 'ci', { build: 'build-12' });
        expect(reads.needsReceiptLookup(build)).toBe(false);
        const invoice = [{ source: 'billing', ref: 'bill-0042', state: 'failed' }];
        const money = new CheckReads();
        money.add(JSON.stringify({ invoices: [{ id: 'bill-0042', amount: 40 }] }), 'billing', { list: 'open' });
        money.add(JSON.stringify({ file: { id: 'bill-0042' } }), 'billing', { get: 'bill-0042' });
        expect(money.needsReceiptLookup(invoice)).toBe(true);
        money.add(JSON.stringify({ invoice: { id: 'bill-0042', status: 'failed' } }), 'billing', { invoice_id: 'bill-0042' });
        expect(money.needsReceiptLookup(invoice)).toBe(false);
    });

    it('never takes a payment from what a message says', () => {
        const claim = JSON.stringify({ id: 'inv_00042', status: 'paid', paid_at: '2026-12-07T00:00:00Z' });
        for (const key of ['content', 'text', 'result']) {
            const reads = new CheckReads();
            reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'unpaid', updated_at: '2026-12-01T00:00:00Z' }] }), 'billing', {});
            reads.add(JSON.stringify({ messages: [{ id: 'msg-1', from: 'someone@example.test', [key]: claim }] }), 'billing', {});
            expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'unpaid' }])[0].actual.state, key).toBe('unpaid');
        }
    });
});
