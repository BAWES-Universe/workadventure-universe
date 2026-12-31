/** What the independent read of #2499 found, one test each. Every id, name and word below is made up. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { MemoryOffers, RedisOffers, itemAnswerOnly, setOfferStore, withCheckReply } from '../ai/BrickCheckChat';
import { forgetTaskSettings, runTaskTool, type TaskToolContext } from '../ai/BrickTasks';
import type { MatrixEvent } from '../matrix/MatrixEvent';
import type { AdminApiService, DeliveredCheck } from '../server/AdminApiService';
import { CheckReads } from '../server/BrickCheckReads';
import { offerShown } from '../server/BrickCheckRecords';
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
const note: MatrixEvent = { ...chatPost, event_id: '$note', content: { msgtype: 'm.text', body: 'Reminder: call home.' } };
const second: MatrixEvent = { ...checkPost, event_id: '$second' };

function chat(words: string, said: MatrixEvent[], replyTo?: string) {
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
        changeCheckRecord: vi.fn(),
    };
    const context: TaskToolContext = { admin: admin as unknown as AdminApiService, botId: bot, userId: owner, now: () => now };
    const reply = {
        botId: bot, userId: owner, botUserId: '@brick:test', roomId: '!r:test', words,
        stillTheirs: () => true, read: async () => checkPost, justSaid: async () => said, ...(replyTo ? { replyTo } : {}),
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
        const { reply, only, admin } = chat(words, [checkPost, chatPost]);
        await withCheckReply(reply, async () => {
            expect(await only('set_reminder', { text: 'Call home', when: '2026-12-07 09:00:00' })).toBe(false);
            expect(await only('change_task', { action: 'cancel', id: check })).toBe(false);
        });
        expect(admin.deliveredChecks).not.toHaveBeenCalled();
    });

    it('still holds a yes to the check when the check is the last thing said', async () => {
        const { reply, only, admin } = chat('yes', [checkPost]);
        await withCheckReply(reply, async () => {
            expect(await only('set_reminder', { text: 'Something else', when: offered.detail })).toBe(true);
            expect(await only('set_reminder', reminder)).toBe(false);
        });
        expect(admin.deliveredChecks).toHaveBeenCalledWith(bot, owner, { eventId });
    });

    it.each(['yes', 'done'])('lets "%s" close a goal that asked, under its own question', async (words) => {
        const { reply, only } = chat(words, [checkPost]);
        await withCheckReply(reply, async () => {
            expect(await only('change_task', { action: 'close', id: 'another-goal' })).toBe(true);
            expect(await only('change_task', { action: 'close', id: check })).toBe(false);
            expect(await only('change_task', { action: 'cancel', id: check })).toBe(true);
        });
    });
});

describe('a short answer that could be about two things', () => {
    it.each([['two checks', [checkPost, second]], ['a question, then a check', [chatPost, checkPost]], ['a check, then another message', [checkPost, note]]])('asks which after %s', async (_name, said) => {
        for (const words of ['yes', 'paid']) {
            const { reply, only, context, admin } = chat(words, said);
            await withCheckReply(reply, async () => {
                expect(await only('set_reminder', reminder)).toBe(true);
                expect(await runTaskTool('my_tasks', { read_check: true }, context)).toMatchObject({ needs: 'which' });
                await runTaskTool('change_task', { action: 'done', id: check, run_id: runId, item: 1 }, context);
            });
            expect(admin.setBrickItem).not.toHaveBeenCalled();
            expect(admin.changeCheckRecord).not.toHaveBeenCalled();
        }
    });

    it('records no "paid" that answers a question asked after the check', async () => {
        const { reply, context, admin } = chat('paid', [checkPost, chatPost]);
        await withCheckReply(reply, async () => {
            await runTaskTool('my_tasks', { read_check: true }, context);
            expect(await runTaskTool('change_task', { action: 'done', id: check, run_id: runId, item: 1 }, context)).toMatchObject({ needs: 'which' });
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });
});

describe('an item the model chose with no reply picked', () => {
    const done = (context: TaskToolContext) => runTaskTool('change_task', { action: 'done', id: check, run_id: runId, item: 1 }, context);

    it.each(['I already paid that, thanks', 'Already paid, thanks', 'I already paid the landlord'])('records nothing for "%s" when a question was asked after the check', async (words) => {
        const { reply, context, admin } = chat(words, [checkPost, chatPost]);
        await withCheckReply(reply, async () => {
            await runTaskTool('my_tasks', { read_check: true }, context);
            expect(await done(context)).toMatchObject({ needs: 'which' });
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it('takes "item 1" for no message the words do not answer', async () => {
        const { reply, context, admin } = chat('I already paid item 1', [second]);
        await withCheckReply(reply, async () => {
            await runTaskTool('my_tasks', { read_check: true }, context);
            expect(await done(context)).toMatchObject({ needs: 'which' });
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it.each<[string, MatrixEvent[]]>([['I already paid that, thanks', [checkPost]], ['I already paid the Postline bill', [checkPost, chatPost]]])('records "%s" when it answers that message or names the thing', async (words, said) => {
        const { reply, context, admin } = chat(words, said);
        admin.changeCheckRecord.mockResolvedValue({ ok: true, record: { settlement: 'done', remindAt: null } });
        await withCheckReply(reply, async () => {
            await runTaskTool('my_tasks', { read_check: true }, context);
            expect(await done(context)).toMatchObject({ changed: true });
        });
    });
});

describe('what another reviewer found', () => {
    it.each(['undo', 'got it', 'I know'])('does not let "%s" close or keep a goal', async (words) => {
        const { reply, only } = chat(words, [checkPost]);
        await withCheckReply(reply, async () => {
            expect(await only('change_task', { action: 'close', id: check })).toBe(true);
            expect(await only('change_task', { action: 'keep_going', id: check })).toBe(true);
        });
    });

    it('records nothing on the model’s pick when the chat cannot say what was said last', async () => {
        const { reply, context, admin } = chat('I already paid that, thanks', [checkPost]);
        await withCheckReply({ ...reply, justSaid: async () => undefined }, async () => {
            await runTaskTool('my_tasks', { read_check: true }, context);
            expect(await runTaskTool('change_task', { action: 'done', id: check, run_id: runId, item: 1 }, context)).toMatchObject({ needs: 'which' });
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it('takes an offer only from one question that says all of it', () => {
        const watch = { tool: 'set_watch' as const, text: 'the receipt', detail: 'it arrives', hours: 6 };
        expect(offerShown(watch, 'Invoice 6 is due. Shall I watch the receipt and say when it arrives?')).toBe(false);
        expect(offerShown(watch, 'Invoice 6 is due. Shall I watch the receipt every 6 hours until it arrives?')).toBe(true);
        expect(offerShown(watch, 'Shall I watch the receipt every 6 hours, from 9 a.m. until it arrives?')).toBe(true);
    });

    it('follows a next page only with the same lookup', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ rows: [], nextPageToken: 'two' }), 'app-1', { query: 'unpaid' });
        reads.add(JSON.stringify({ rows: [] }), 'app-1', { query: 'other', after: 'two' });
        expect(reads.incomplete).toBe(true);
        reads.add(JSON.stringify({ rows: [] }), 'app-1', { pageToken: 'two' });
        expect(reads.incomplete).toBe(false);
    });
});

describe('an offer whose yes made nothing', () => {
    const yesTwice = async (first: () => Promise<unknown>) => {
        const { reply, context, admin } = chat('yes', [checkPost]);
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
        for (const word of ['resolved', 'succeeded', 'cleared', 'complete']) expect(state('unpaid', word)).toBe('unpaid');
    });

    const refunded = { id: 'inv_00042', status: 'refunded', updated_at: '2026-12-06T00:00:00Z' };

    it.each<[string, object]>([
        ['beside a user', { user: { id: 'u1' }, invoices: [refunded] }],
        ['under a row with a user', { id: 'sub_1', user: { id: 'u1' }, latest_invoice: refunded }],
        ['in an HTTP answer', { statusCode: 200, headers: {}, body: { invoices: [refunded] } }],
        ['inside a message', { messages: [{ id: 'm1', from: 'a@example.test', invoice: refunded }] }],
    ])('still takes a refund shown %s over "paid"', (_name, answer) => {
        const reads = new CheckReads();
        reads.add(JSON.stringify(answer), 'billing', {});
        expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'paid' }])[0].actual.state).toBe('refunded');
    });

    it('never lets a web page show an App bill as paid, nor a dated unpaid one be called resolved', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'unpaid', updated_at: '2026-12-01T00:00:00Z' }] }), 'billing', {});
        expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'resolved' }])[0].actual.state).toBe('unpaid');
        reads.add(JSON.stringify({ url: 'https://a.test', content: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'paid', paid_at: '2026-12-07T00:00:00Z' }] }) }));
        expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'unpaid' }])[0].actual.state).toBe('unpaid');
    });

    it.each<[string, object[]]>([
        ['one row saying both', [{ id: 'order-1001', status: 'completed', payment_status: 'unpaid', updated_at: '2026-12-01T00:00:00Z' }]],
        ['a later good row', [{ id: 'order-1001', status: 'failed', created_at: '2026-12-01T00:00:00Z' }, { id: 'order-1001', status: 'completed', created_at: '2026-12-05T00:00:00Z' }]],
    ])('keeps a word for over that the App itself shows: %s', (_name, rows) => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ rows }), 'shop', {});
        expect(reads.verify([{ source: 'shop', ref: 'order-1001', state: 'completed' }])[0].actual.state).toBe('completed');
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
        money.add(JSON.stringify({ file: { id: 'bill-0042' } }), 'billing', { open: 'bill-0042' });
        expect(money.needsReceiptLookup(invoice)).toBe(true);
        money.add(JSON.stringify({ invoice: { id: 'bill-0042', status: 'failed' } }), 'billing', { invoice_id: 'bill-0042' });
        expect(money.needsReceiptLookup(invoice)).toBe(false);
    });

    it('keeps the receipt search for a failed payment the App shows with a number or as a mail', () => {
        for (const row of [{ id: 900042, amount: 40, status: 'failed' }, { id: '900042', subject: 'Card declined', from: 'bank@example.test' }]) {
            const reads = new CheckReads();
            for (let look = 0; look < 2; look++) reads.add(JSON.stringify({ rows: [row] }), 'app-1', { list: 'open' });
            expect(reads.needsReceiptLookup([{ source: 'app-1', ref: '900042', state: 'failed' }])).toBe(true);
        }
    });

    it('never takes a payment from what a message says', () => {
        const paid = { id: 'inv_00042', status: 'paid', paid_at: '2026-12-07T00:00:00Z' };
        const claim = JSON.stringify(paid);
        const from = 'someone@example.test';
        const messages: object[] = [
            { id: 'm1', from, content: claim }, { id: 'm1', from, text: claim }, { id: 'm1', from, result: claim }, { id: 'm1', from, body: paid },
            { id: 'm1', from, payload: { body: { data: claim } } }, { id: 'm1', subject: 'x', body: { text: claim } }, { id: 'm1', from, parts: [{ type: 'text', text: claim }] },
            { id: 'm1', from: { email: from }, text: claim }, { user: 'U1', text: claim }, { author: 'someone', text: claim }, { ts: '1', text: claim },
        ];
        for (const message of messages) {
            const reads = new CheckReads();
            reads.add(JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'unpaid', updated_at: '2026-12-01T00:00:00Z' }] }), 'billing', {});
            reads.add(JSON.stringify({ messages: [message] }), 'billing', {});
            reads.add(JSON.stringify({ data: [message] }), 'billing', {});
            expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'unpaid' }])[0].actual.state, JSON.stringify(message)).toBe('unpaid');
        }
    });

    it('still reads the App answer inside its own wrapper', () => {
        const reads = new CheckReads();
        reads.add(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ invoices: [{ id: 'inv_00042', status: 'paid', paid_at: '2026-12-07T00:00:00Z' }] }) }], isError: false }), 'billing', {});
        expect(reads.verify([{ source: 'billing', ref: 'inv_00042', state: 'unpaid' }])[0].actual.state).toBe('paid');
    });
});
