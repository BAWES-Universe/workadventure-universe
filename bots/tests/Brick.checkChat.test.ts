/** The inbox, people, messages and key fragments in this file are invented. No live chat, App or model. */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { MemoryOffers, RedisOffers, setOfferStore, withCheckReply } from '../ai/BrickCheckChat';
import type { EvidenceRedis } from '../server/ComputerEvidenceStore';
import { AIService } from '../ai/AIService';
import { openToolGate } from './helpers/openToolGate';
import { forgetTaskSettings, runTaskTool, taskSettingsFor, taskToolDefinitions, taskToolsNote, type TaskToolContext } from '../ai/BrickTasks';
import { AdminApiService, type DeliveredCheck, type DeliveredCheckRecord } from '../server/AdminApiService';
import type { MatrixEvent } from '../matrix/MatrixAppServiceRouter';

vi.mock('axios', () => ({ default: { request: vi.fn() } }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

const bot = '10000000-1111-4222-8333-444455556666';
const owner = 'owner-uuid';
const check = '20000000-1111-4222-8333-444455556666';
const run = '30000000-1111-4222-8333-444455556666';
const recordId = '40000000-1111-4222-8333-444455556666';
const other = '50000000-1111-4222-8333-444455556666';
const last = '60000000-1111-4222-8333-444455556666';
const now = Date.parse('2026-12-07T04:00:00.000Z');
const at = '2026-12-07T03:58:00.000Z';
const room = '!chat:universe.test';
const sender = '@brick:universe.test';
const eventId = '$older';
const body = 'Your Postline bill was due. Shall I look for the receipt and remind you on 2026-12-07 09:30:00?';

function fixture() {
    const record: DeliveredCheckRecord = { id: recordId, version: 2, index: 0, toldRunId: run, toldEventId: eventId, settlement: 'open', remindAt: null, canUndo: true, lastActionId: last };
    const delivery: DeliveredCheck = {
        itemId: check, runId: run, words: 'Watch my bills', deliveredEventId: eventId, deliveredAt: at, current: true,
        pendingApproval: false, result: 'Your Postline bill was due.', records: [record], raisedCount: 1,
    };
    const field = { v: 1, runId: run, itemId: check, items: [{ name: 'Postline' }], offer: { tool: 'set_reminder', text: 'Look for the receipt', detail: '2026-12-07 09:30:00' } };
    const event: MatrixEvent = {
        type: 'm.room.message', room_id: room, sender, event_id: eventId,
        content: { msgtype: 'm.text', body, 'universe.check': field },
    };
    const chat = {
        botId: bot, userId: owner, botUserId: sender, roomId: room, replyTo: eventId as string | undefined, words: 'already paid',
        stillTheirs: vi.fn(() => true), read: vi.fn(async (_id: string): Promise<MatrixEvent | null> => event),
    };
    const admin = {
        isConfigured: () => true,
        brickItemSettings: vi.fn(async () => ({ ok: true, timeZone: 'Asia/Kuwait', limits: {} })),
        deliveredChecks: vi.fn(async (_bot: string, _person: string, _selector?: object) => ({ ok: true, messages: [delivery] })),
        listBrickItems: vi.fn(async () => ({ ok: true, items: [{ id: check, kind: 'watch', state: 'on' }] })),
        changeCheckRecord: vi.fn(async () => ({ ok: true, record: { ...record, settlement: 'done' } })),
        forgetCheckRecords: vi.fn(async () => ({ ok: true, forgotten: true })),
        changeBrickItem: vi.fn(),
    };
    const context: TaskToolContext = { admin: admin as unknown as AdminApiService, botId: bot, userId: owner, now: () => now };
    const read = (args: Record<string, unknown> = {}) => runTaskTool('my_tasks', { read_check: true, ...args }, context);
    const act = (action: string, args: Record<string, unknown> = {}) =>
        runTaskTool('change_task', { id: check, run_id: run, item: 1, action, ...args }, context);
    return { admin, chat, delivery, event, field, record, context, read, act };
}

beforeEach(() => {
    forgetTaskSettings();
    setOfferStore(new MemoryOffers());
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe('one private, on-demand read', () => {
    it('runs both operations through the owner task dispatcher and never stores the check in memory', async () => {
        const { chat, admin, context } = fixture();
        const memory = { userUuid: owner, conversationHistory: [] };
        const service = openToolGate(new AIService(null!, null!, '')) as unknown as {
            ownBricks: Set<string>;
            conversationMemory: unknown;
            executeToolCalls: (...args: unknown[]) => Promise<Array<{ result: unknown }>>;
        };
        service.ownBricks = new Set([bot]);
        service.conversationMemory = { getMemory: () => memory };
        const invoke = (name: string, args: object) => service.executeToolCalls(
            [{ id: name, name, arguments: JSON.stringify(args) }], undefined, admin, new Map(), owner, undefined, bot,
            1, undefined, undefined, false, undefined, undefined, undefined, true, false, false, undefined, 'dm'
        );
        await withCheckReply(chat, async () => {
            await taskSettingsFor(context.admin, bot, owner);
            expect((await invoke('my_tasks', { read_check: true }))[0].result).toMatchObject({ message: body });
            expect((await invoke('change_task', { action: 'done', id: check, run_id: run, item: 1 }))[0].result).toMatchObject({ changed: true });
        });
        expect(admin.changeCheckRecord).toHaveBeenCalledTimes(1);
        expect(memory.conversationHistory).toEqual([]);
        expect(JSON.stringify(memory)).not.toContain('Postline');
    });

    it('registers both operations with the task dispatcher and tells the model about choices and cards', () => {
        const tools = taskToolDefinitions().map((t) => t.function);
        expect(tools.find((tool) => tool.name === 'my_tasks')).toMatchObject({
            description: expect.stringContaining('still valid offer'), parameters: { properties: { read_check: { type: 'boolean' } } },
        });
        expect(tools.find((tool) => tool.name === 'change_task')).toMatchObject({
            description: expect.stringContaining('ask-first card'),
            parameters: { properties: { action: { enum: expect.arrayContaining(['done', 'got_it', 'remind', 'undo', 'forget_check', 'forget_app']) } } },
        });
    });

    it('reads exactly the replied event, even outside the list, and keeps the quote and the delivery out of stored settings', async () => {
        const { admin, chat, read, context } = fixture();
        chat.words = '> <@brick:universe.test> Your bill\n> Shall I check?\n\nalready paid';
        await withCheckReply(chat, async (own) => {
            expect(own).toBe('already paid');
            const settings = await taskSettingsFor(context.admin, bot, owner, now);
            expect(chat.read).toHaveBeenCalledWith(eventId);
            expect(taskToolsNote(settings!, now)).toContain('They replied to a delivered check message');
            expect(JSON.stringify(settings)).not.toContain('Postline');
            const result = await read({ run_id: other, event_id: '$someone-else' });
            expect(result).toMatchObject({ id: check, run_id: run, message: body, may_be_cut: false, items: [{ item: 1, name: 'Postline', state: 'open' }] });
            expect(JSON.stringify(result)).not.toContain(recordId);
            expect(admin.deliveredChecks.mock.calls).toEqual([[bot, owner, { eventId }]]);
        });
        expect(await taskSettingsFor(context.admin, bot, owner, now)).not.toHaveProperty('checkNote');
        expect(await read()).toHaveProperty('error');
    });

    it('reads only when asked without a reply, chooses a recent delivery then requests the stored copy by exact run', async () => {
        const { admin, chat, delivery, read, context } = fixture();
        chat.replyTo = undefined;
        chat.words = 'What did you tell me about my bill?';
        chat.read.mockResolvedValue(null);
        admin.deliveredChecks.mockResolvedValueOnce({ ok: true, messages: [{ ...delivery, result: null }] });
        await withCheckReply(chat, async () => {
            await taskSettingsFor(context.admin, bot, owner, now);
            expect(admin.deliveredChecks).not.toHaveBeenCalled();
            expect(await read()).toMatchObject({ message: delivery.result, may_be_cut: true, items: [{ name: null }] });
            expect(admin.deliveredChecks.mock.calls).toEqual([[bot, owner], [bot, owner, { runId: run }]]);
        });
    });

    it('offers recent metadata only and never reads a run outside that bounded list', async () => {
        const { admin, chat, delivery, read } = fixture();
        chat.replyTo = undefined;
        chat.words = 'Show me my checks';
        const pair = { ok: true, messages: [delivery, { ...delivery, runId: other }] };
        admin.deliveredChecks.mockResolvedValueOnce(pair).mockResolvedValueOnce(pair);
        await withCheckReply(chat, async () => {
            const choices = await read();
            expect(choices.choices).toHaveLength(2);
            expect(JSON.stringify(choices)).not.toContain('Your Postline');
            expect(await read({ run_id: last })).toHaveProperty('error');
            expect(chat.read).not.toHaveBeenCalled();
            expect(await read({ run_id: run })).toMatchObject({ message: body });
        });
    });

    it.each(['wrong owner', 'wrong Brick', 'unrelated event', 'membership lost', 'redacted', 'wrong sender', 'wrong room', 'wrong id', 'wrong run', 'wrong check', 'wrong number'])('does not fall back or act for %s', async (reason) => {
        const { admin, chat, event, field, read, act } = fixture();
        if (reason === 'wrong owner') chat.userId = 'other';
        if (reason === 'wrong Brick') chat.botId = other;
        if (reason === 'unrelated event') chat.replyTo = '$ordinary';
        if (reason === 'membership lost') chat.read.mockImplementation(async () => { chat.stillTheirs.mockReturnValue(false); return event; });
        if (reason === 'redacted') event.unsigned = { redacted_because: {} };
        if (reason === 'wrong sender') event.sender = '@someone-else:universe.test';
        if (reason === 'wrong room') event.room_id = '!other:universe.test';
        if (reason === 'wrong id') event.event_id = '$newer';
        if (reason === 'wrong run') field.runId = other;
        if (reason === 'wrong check') field.itemId = other;
        if (reason === 'wrong number') field.items = [];
        await withCheckReply(chat, async () => {
            expect(await read()).toHaveProperty('error');
            expect(await act('done')).toHaveProperty('error');
            expect(admin.changeCheckRecord).not.toHaveBeenCalled();
        });
    });

    it('rejects a refused owner even when a readable message exists', async () => {
        const { chat, admin, read } = fixture();
        admin.brickItemSettings.mockResolvedValue({ ok: false, status: 404 } as never);
        await withCheckReply(chat, async () => { expect(await read()).toHaveProperty('error'); });
        expect(chat.read).not.toHaveBeenCalled();
    });

    it('erases access for a promise which resumes after the reply has ended', async () => {
        const { chat, read } = fixture();
        let release!: () => void;
        const wait = new Promise<void>((ready) => { release = ready; });
        let after!: Promise<unknown>;
        await withCheckReply(chat, async () => { after = wait.then(() => read()); });
        release();
        expect(await after).toHaveProperty('error');
    });

    it.each(['Postline invoice', 'reader@example.test', 'Read this line please.', 'https://app.example.test/where'])('drops private prose in all id fields (%s)', async (text) => {
        for (const key of ['runId', 'itemId', 'deliveredEventId', 'id', 'toldEventId', 'toldRunId', 'lastActionId']) {
            const { chat, delivery, record, read } = fixture();
            Object.assign(key in delivery ? delivery : record, { [key]: text });
            if (key === 'runId') record.toldRunId = text;
            await withCheckReply(chat, async () => {
                const result = await read();
                expect(result).toHaveProperty('error');
                expect(JSON.stringify(result)).not.toContain(text);
                expect(chat.read).not.toHaveBeenCalled();
            });
        }
    });

    it('hides invented key fragments in a message, names, and the cut fallback', async () => {
        const { chat, field, event, read, delivery } = fixture();
        event.content.body = 'Postline: your key pl_7Hq2Xk9…';
        field.items[0].name = 'key starting pl_7Hq2Xk9';
        const first = await withCheckReply(chat, () => read());
        expect(JSON.stringify(first)).not.toContain('7Hq2Xk9');
        expect(first.message).toBe('Postline: your key [hidden]');
        event.content.body = 'A key was found.';
        field.items = [{ name: 'key starting pl_' }, { name: '7Hq2Xk9' }];
        delivery.raisedCount = 2;
        const split = await withCheckReply(chat, () => read());
        expect(JSON.stringify(split)).not.toContain('pl_');
        chat.read.mockResolvedValue(null);
        delivery.result = 'key starting pl_7Hq2Xk9';
        const fallback = await withCheckReply(chat, () => read());
        expect(fallback.message).toContain('[hidden]');
        expect(JSON.stringify(fallback)).not.toContain('7Hq2Xk9');
    });
});

describe('one identifiable current offer, never an approval', () => {
    it('identifies one offer but cannot turn a yes into Done or close a check', async () => {
        const { chat, admin, read, act } = fixture();
        chat.words = 'yes, do that';
        await withCheckReply(chat, async () => {
            expect(await read()).toMatchObject({ offer: 'one', note: expect.stringContaining('ask-first card') });
            expect(await act('done')).toMatchObject({ needs: 'which' });
            expect(await act('close')).toHaveProperty('error');
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
        expect(admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it.each(['two offers', 'two choices', 'no offer', 'old', 'answered', 'new version', 'cut', 'pending'])('does not accept a yes for %s', async (reason) => {
        const { chat, event, delivery, record, read } = fixture();
        chat.words = 'yes';
        if (reason === 'two offers') event.content.body = 'Shall I read it? Shall I archive it?';
        if (reason === 'two choices') event.content.body = 'Shall I reply or wait?';
        if (reason === 'no offer') event.content.body = 'What is a bill?';
        if (reason === 'old') delivery.current = false;
        if (reason === 'answered') record.settlement = 'done';
        if (reason === 'new version') delivery.records = [];
        if (reason === 'cut') { chat.read.mockResolvedValue(null); delivery.result = body; }
        if (reason === 'pending') delivery.pendingApproval = true;
        const result = await withCheckReply(chat, () => read());
        expect(result).toMatchObject({ needs: reason === 'pending' ? 'card' : 'which' });
        expect(result).not.toHaveProperty('offer');
    });

    it('asks which of two live messages even if the model supplied one of their ids', async () => {
        const { chat, admin, delivery, read, act } = fixture();
        chat.replyTo = undefined;
        chat.words = 'yes';
        admin.deliveredChecks.mockResolvedValueOnce({ ok: true, messages: [delivery, { ...delivery, runId: other }] });
        await withCheckReply(chat, async () => {
            expect(await read({ run_id: run })).toMatchObject({ needs: 'which' });
            expect(chat.read).not.toHaveBeenCalled();
            expect(await act('close')).toHaveProperty('error');
            expect(admin.changeBrickItem).not.toHaveBeenCalled();
        });
    });

    it('uses the one still-current offer when older versions are present', async () => {
        const { chat, admin, delivery, read } = fixture();
        chat.replyTo = undefined;
        chat.words = 'yes';
        admin.deliveredChecks.mockResolvedValueOnce({ ok: true, messages: [delivery, { ...delivery, current: false, runId: other }] });
        expect(await withCheckReply(chat, () => read())).toMatchObject({ offer: 'one' });
    });
});

describe('a change from the owner’s words', () => {
    it.each([['I know', 'got_it'], ['already paid', 'done'], ['done', 'done'], ['undo', 'undo'], ['دفعت', 'done']])('applies “%s” once, to the exact version and prior action', async (words, action) => {
        const { chat, admin, read, act } = fixture();
        chat.words = words;
        await withCheckReply(chat, async () => {
            await read();
            const results = await Promise.all([act(action, { userId: 'visitor', recordId: other, version: 7, via: 'tap' }), act(action)]);
            expect(results[0]).toMatchObject({ changed: true });
            expect(results[1]).toHaveProperty('error');
        });
        expect(admin.changeCheckRecord.mock.calls).toEqual([[bot, check, { userId: owner, recordId, runId: run, version: 2, lastActionId: last, action }]]);
    });

    it('does not let a stale item, a different check, a different run or a guessed number stand in', async () => {
        const { chat, admin, read, act } = fixture();
        await withCheckReply(chat, async () => {
            expect(await act('done')).toHaveProperty('error');
            await read();
            expect(await act('done', { id: other })).toHaveProperty('error');
            expect(await act('done', { run_id: other })).toHaveProperty('error');
            expect(await act('done', { item: 2 })).toHaveProperty('needs');
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it('will not change the only remaining item of a multiple-item message unless the person identifies it', async () => {
        const { chat, field, delivery, read, act, admin } = fixture();
        delivery.raisedCount = 2;
        field.items.push({ name: 'Airline' });
        await withCheckReply(chat, async () => {
            await read();
            expect(await act('done')).toMatchObject({ needs: 'which' });
        });
        chat.words = 'I already paid Postline';
        await withCheckReply(chat, async () => {
            await read();
            expect(await act('done')).toMatchObject({ changed: true });
        });
        expect(admin.changeCheckRecord).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['hello', 'done'], ['I have not paid', 'done'], ['Did I already pay?', 'done'], ['I know', 'done'],
        ['I paid my bill', 'got_it'], ['The meeting is 2026-12-08 14:15', 'remind'],
        ['Forget that', 'forget_check'], ['Forget this App in this check', 'forget_check'], ['Forget only this App’s list', 'forget_check'],
        ['Forget the list', 'forget_app'], ['I have a list', 'forget_check'], ['Do not forget this App', 'forget_app'], ['A letter arrived', 'undo'],
    ])('refuses to infer permission from “%s”', async (words, action) => {
        const { chat, read, act, admin } = fixture();
        chat.words = words;
        await withCheckReply(chat, async () => { await read(); await act(action, { when: '2026-12-08 14:15' }); });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
        expect(admin.forgetCheckRecords).not.toHaveBeenCalled();
    });

    it.each(['Remind me on 2026-12-08 at 14:15', 'Remind me tomorrow at 2:15 PM'])('uses only the moment picked by the person, “%s”', async (words) => {
        const { chat, admin, read, act } = fixture();
        chat.words = words;
        await withCheckReply(chat, async () => {
            await read();
            expect(await act('remind')).toMatchObject({ needs: 'when' });
            expect(await act('remind', { when: '2026-12-08 14:30' })).toMatchObject({ needs: 'when' });
            expect(await act('remind', { when: '2026-12-09 14:15' })).toMatchObject({ needs: 'when' });
            expect(await act('remind', { when: '2026-12-08 14:15' })).toMatchObject({ changed: true });
        });
        expect(admin.changeCheckRecord).toHaveBeenCalledWith(bot, check, { userId: owner, recordId, runId: run, version: 2, lastActionId: last, action: 'remind', remindAt: '2026-12-08T11:15:00.000Z' });
    });

    it.each(['Remind me', 'Remind me tomorrow at 2:15 pm or 3 pm', 'Remind me on 2026-12-08 or 2026-12-09 at 14:15', 'Remind me tomorrow', 'Remind me at 2:15 pm', 'Remind me on 2026-12-01 at 14:15'])('does not pick a default or accept a past time for “%s”', async (words) => {
        const { chat, read, act, admin } = fixture();
        chat.words = words;
        await withCheckReply(chat, async () => {
            await read();
            expect(await act('remind', { when: words.includes('12-01') ? '2026-12-01 14:15' : '2026-12-08 14:15' })).toMatchObject({ needs: 'when' });
        });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it('never undoes a missing action, never reports a failed write as successful', async () => {
        const { chat, read, act, admin, record } = fixture();
        chat.words = 'undo';
        record.canUndo = false;
        await withCheckReply(chat, async () => { await read(); expect(await act('undo')).toHaveProperty('error'); });
        expect(admin.changeCheckRecord).not.toHaveBeenCalled();
        record.canUndo = true;
        admin.changeCheckRecord.mockResolvedValueOnce({ ok: false, status: 409, record } as never);
        await withCheckReply(chat, async () => { await read(); expect(await act('undo')).toHaveProperty('error'); });
        expect(admin.changeCheckRecord).toHaveBeenCalledTimes(1);
    });

    it('forgets this App by the delivered record, or the whole check list only on an explicit request', async () => {
        const { chat, read, act, admin } = fixture();
        chat.words = 'Forget this App';
        await withCheckReply(chat, async () => {
            await read();
            expect(await act('forget_check')).toHaveProperty('needs');
            expect(await act('forget_app', { source: 'injected' })).toMatchObject({ forgotten: 'this App in this check' });
        });
        chat.words = 'Forget this entire list';
        await withCheckReply(chat, async () => { await read(); expect(await act('forget_check')).toMatchObject({ forgotten: 'this check' }); });
        expect(admin.forgetCheckRecords.mock.calls).toEqual([[bot, check, { userId: owner, recordId, runId: run, version: 2 }], [bot, check, { userId: owner }]]);
    });

    it('never guesses which whole list to forget for a person with several checks', async () => {
        const { chat, admin, act } = fixture();
        chat.replyTo = undefined;
        chat.words = 'Forget my entire list';
        admin.listBrickItems.mockResolvedValue({ ok: true, items: [
            { id: check, kind: 'watch', state: 'on', words: 'first check' },
            { id: other, kind: 'watch', state: 'on', words: 'second check' },
        ] } as never);
        expect(await withCheckReply(chat, () => act('forget_check'))).toHaveProperty('needs');
        expect(admin.forgetCheckRecords).not.toHaveBeenCalled();
    });

    it('uses the existing authenticated Orbit transport for the owner context, with no subject, sender or name in the write', async () => {
        const request = vi.mocked(axios.request);
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-token');
        const admin = new AdminApiService('http://orbit.test', 'admin-token');
        request.mockResolvedValue({ data: {} });
        await admin.deliveredChecks(bot, owner, { eventId });
        await admin.changeCheckRecord(bot, check, { userId: owner, recordId, action: 'done' });
        await admin.forgetCheckRecords(bot, check, { userId: owner });
        const prefix = 'http://orbit.test/api/bots/' + bot + '/brick-items/';
        const records = prefix + check + '/records';
        expect(request.mock.calls.map(([call]) => call)).toMatchObject([
            { method: 'get', url: prefix + 'delivered', params: { userId: owner, eventId }, headers: { Authorization: 'Bearer service-token' } },
            { method: 'patch', url: records, data: { userId: owner, recordId, action: 'done' } },
            { method: 'delete', url: records, data: { userId: owner } },
        ]);
    });
});

describe('uncertain replies', () => {
    it('does not apply an unquoted yes to a whole task when two messages could match, even before the read tool', async () => {
        const { chat, admin, delivery, act } = fixture();
        chat.replyTo = undefined;
        chat.words = 'yes';
        admin.deliveredChecks.mockResolvedValue({ ok: true, messages: [delivery, { ...delivery, runId: other }] });
        await withCheckReply(chat, async () => { expect(await act('close')).toHaveProperty('error'); });
        expect(admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it('reports a read outage and keeps the ordinary chat usable, without substituting an older run', async () => {
        const { chat, admin, context, read } = fixture();
        admin.deliveredChecks.mockRejectedValue(new Error('busy'));
        await withCheckReply(chat, async () => {
            const settings = await taskSettingsFor(context.admin, bot, owner, now);
            expect(settings?.checkNote).toContain('could not be checked');
            expect((await read()).error).toContain('try again');
            expect(chat.read).not.toHaveBeenCalled();
        });
    });

    it('refuses a record with a version that could never have been delivered', async () => {
        const { chat, record, read } = fixture();
        record.version = 0;
        expect(await withCheckReply(chat, () => read())).toHaveProperty('error');
    });

    it('won’t turn a stale yes into an approval by treating a retired card as an ordinary offer', async () => {
        const { chat, delivery, read } = fixture();
        chat.words = 'yes';
        delivery.pendingApproval = undefined as never;
        expect(await withCheckReply(chat, () => read())).toMatchObject({ needs: 'which' });
    });
});

describe('review findings on #2282', () => {
    const second = '70000000-1111-4222-8333-444455556666';
    function twoBills() {
        const f = fixture();
        f.delivery.raisedCount = 2;
        f.delivery.records = [f.record, { ...f.record, id: second, index: 1 }];
        f.field.items = [{ name: 'Gas' }, { name: 'Electricity' }];
        f.chat.read.mockResolvedValue({ ...f.event, content: { ...f.event.content, 'universe.check': f.field } });
        return f;
    }

    it('takes a name only as a whole word, and lets a number the person typed outrank a name that points elsewhere', async () => {
        const { chat, admin, read, act } = twoBills();
        chat.words = 'I already paid item 2, the Las Vegas bill';
        await withCheckReply(chat, async () => {
            await read();
            // "gas" inside "Vegas" is no Gas bill
            expect(await act('done', { item: 1 })).toMatchObject({ needs: 'which' });
            expect(await act('done', { item: 2 })).toMatchObject({ changed: true });
        });
        expect(admin.changeCheckRecord.mock.calls.map((call) => ((call as unknown[])[2] as { recordId: string }).recordId)).toEqual([second]);
        const clash = twoBills();
        clash.chat.words = 'I already paid item 1, the electricity bill';
        await withCheckReply(clash.chat, async () => {
            await clash.read();
            expect(await clash.act('done', { item: 1 })).toMatchObject({ needs: 'which' });
            expect(await clash.act('done', { item: 2 })).toMatchObject({ needs: 'which' });
        });
        expect(clash.admin.changeCheckRecord).not.toHaveBeenCalled();
    });

    it('reads the check before a bare reply, so the model cannot close the whole goal by skipping the read', async () => {
        const { chat, admin, act } = fixture();
        chat.replyTo = undefined;
        chat.words = 'already paid';
        await withCheckReply(chat, async () => { expect(await act('close')).toHaveProperty('error'); });
        expect(admin.changeBrickItem).not.toHaveBeenCalled();
        // The same words about no delivered check at all are an ordinary message
        const none = fixture();
        none.chat.replyTo = undefined;
        none.chat.words = 'already paid';
        none.admin.deliveredChecks.mockResolvedValue({ ok: true, messages: [] });
        none.admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
        await withCheckReply(none.chat, async () => { await none.act('close'); });
        expect(none.admin.changeBrickItem).toHaveBeenCalled();
    });

    it('makes no whole-goal change when Orbit refused the read of the delivered checks, unlike when there is none', async () => {
        for (const refusal of [{ ok: false, status: 429, error: 'Too many requests' }, { ok: false, status: 503, error: 'Unavailable' }]) {
            const failed = fixture();
            failed.chat.replyTo = undefined;
            failed.chat.words = 'already paid';
            failed.admin.deliveredChecks.mockResolvedValue(refusal as never);
            failed.admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
            await withCheckReply(failed.chat, async () => { expect(await failed.act('close')).toHaveProperty('error'); });
            expect(failed.admin.changeBrickItem).not.toHaveBeenCalled();
        }
        // A refusal on the exact read of a reply is the same
        const reply = fixture();
        reply.chat.words = 'already paid';
        reply.admin.deliveredChecks.mockResolvedValue({ ok: false, status: 429, error: 'Too many requests' } as never);
        reply.admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
        await withCheckReply(reply.chat, async () => { expect(await reply.act('close')).toHaveProperty('error'); });
        expect(reply.admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it('makes no whole-goal change when Orbit answered with something that is not a valid list of delivered checks', async () => {
        const answers = [
            { ok: true, messages: 'nope' },
            { ok: true },
            { ok: true, messages: [{ runId: 'not-a-uuid' }] },
        ];
        for (const answer of answers) {
            const bad = fixture();
            bad.chat.replyTo = undefined;
            bad.chat.words = 'already paid';
            bad.admin.deliveredChecks.mockResolvedValue(answer as never);
            bad.admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
            await withCheckReply(bad.chat, async () => { expect(await bad.act('close')).toHaveProperty('error'); });
            expect(bad.admin.changeBrickItem).not.toHaveBeenCalled();
        }
        // An exact read that comes back with the wrong message is the same
        const wrong = fixture();
        wrong.chat.words = 'already paid';
        wrong.admin.deliveredChecks.mockResolvedValue({ ok: true, messages: [{ ...wrong.delivery, deliveredEventId: '$another' }] } as never);
        wrong.admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
        await withCheckReply(wrong.chat, async () => { expect(await wrong.act('close')).toHaveProperty('error'); });
        expect(wrong.admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it('runs from a yes only the tool and the words the check recorded with its message', async () => {
        const { chat, admin, context } = fixture();
        const setBrickItem = vi.fn(async (_bot: string, body: Record<string, unknown>) => ({
            ok: true, item: { id: 'new-1', kind: body.kind, words: body.words, cadence: body.cadence, nextDueAt: null, timeZone: 'Asia/Kuwait', state: 'on' },
        }));
        Object.assign(admin, { setBrickItem });
        chat.words = 'yes';
        const reminder = { text: 'Look for the receipt', when: '2026-12-07 09:30:00', repeat: 'none' };
        await withCheckReply(chat, async () => {
            // Other words, another time, another tool: none of them is the offer, and none of them uses it up
            expect(await runTaskTool('set_reminder', { ...reminder, text: 'Buy a laptop' }, context)).toHaveProperty('error');
            expect(await runTaskTool('set_reminder', { ...reminder, when: '2026-12-31 23:00:00' }, context)).toHaveProperty('error');
            expect(await runTaskTool('set_watch', { text: 'Look for the receipt', speak_when: '2026-12-07 09:30:00', repeat: 'every_hours', hours: 1 }, context)).toHaveProperty('error');
            // The reminder of the offer, made every day or in a few minutes, is another thing
            expect(await runTaskTool('set_reminder', { ...reminder, repeat: 'every_day' }, context)).toHaveProperty('error');
            expect(await runTaskTool('set_reminder', { text: reminder.text, in_minutes: 5 }, context)).toHaveProperty('error');
            expect(setBrickItem).not.toHaveBeenCalled();
            // The offer itself, spoken with other capitals and blanks, is the offer
            expect(await runTaskTool('set_reminder', { ...reminder, text: '  look for  the RECEIPT ' }, context)).toMatchObject({ set: true });
        });
        expect(setBrickItem).toHaveBeenCalledTimes(1);
    });

    it('refuses a hidden offer the owner was never shown: a visible question about a receipt cannot set a watch on the inbox', async () => {
        const probe = fixture();
        probe.event.content!.body = 'Your Postline bill was due. Shall I look for the receipt?';
        Object.assign(probe.field, { offer: { tool: 'set_watch', text: 'every new email in my inbox', detail: 'any email arrives', hours: 1 } });
        const setBrickItem = vi.fn(async () => ({ ok: true, item: { id: 'new-1', kind: 'watch', state: 'on' } }));
        Object.assign(probe.admin, { setBrickItem });
        probe.chat.words = 'yes';
        const args = { text: 'every new email in my inbox', speak_when: 'any email arrives', repeat: 'every_hours', hours: 1 };
        await withCheckReply(probe.chat, async () => {
            expect(await probe.read()).toMatchObject({ needs: 'which' });
            expect(await runTaskTool('set_watch', args, probe.context)).toHaveProperty('error');
        });
        expect(setBrickItem).not.toHaveBeenCalled();
        // The same offer in words the owner did read is the offer
        const shown = fixture();
        shown.event.content!.body = 'Your Postline bill was due. Shall I watch every new email in my inbox and tell you when any email arrives, looking every 1 hours?';
        Object.assign(shown.field, { offer: { tool: 'set_watch', text: 'every new email in my inbox', detail: 'any email arrives', hours: 1 } });
        const made = vi.fn(async () => ({ ok: true, item: { id: 'new-1', kind: 'watch', nextDueAt: null, timeZone: 'Asia/Kuwait', state: 'on' } }));
        Object.assign(shown.admin, { setBrickItem: made });
        shown.chat.words = 'yes';
        await withCheckReply(shown.chat, async () => { await runTaskTool('set_watch', args, shown.context); });
        expect(made).toHaveBeenCalledTimes(1);
    });

    it('runs nothing from a yes when the message recorded no offer, or the offer is not clear', async () => {
        const reminder = { text: 'Look for the receipt', when: '2026-12-07 09:30:00', repeat: 'none' };
        const none = fixture();
        delete (none.field as { offer?: unknown }).offer;
        const unclear = fixture();
        unclear.event.content!.body = 'Shall I look for the receipt? Or should I remind you?';
        for (const one of [none, unclear]) {
            const setBrickItem = vi.fn(async () => ({ ok: true, item: { id: 'new-1', kind: 'reminder', state: 'on' } }));
            Object.assign(one.admin, { setBrickItem });
            one.chat.words = 'yes';
            await withCheckReply(one.chat, async () => {
                // The read itself says it is not clear which offer a yes answers, so the Brick asks
                expect(await one.read()).toMatchObject({ needs: 'which' });
                expect(await runTaskTool('set_reminder', reminder, one.context)).toHaveProperty('error');
            });
            expect(setBrickItem).not.toHaveBeenCalled();
        }
    });

    it('makes the offer once for every server: a second server, a store that says used, or one that cannot be asked runs nothing', async () => {
        const used = new Set<string>();
        const redis = (over: Partial<EvidenceRedis> = {}): EvidenceRedis => ({
            hGetAll: async () => ({}), hSet: async () => undefined, hDel: async () => undefined, expire: async () => undefined, scan: async () => ({ cursor: 0, keys: [] }),
            eval: async (_script, { keys }) => { if (used.has(keys[0])) return 0; used.add(keys[0]); return 1; },
            ...over,
        });
        const reminder = { text: 'Look for the receipt', when: '2026-12-07 09:30:00', repeat: 'none' };
        const attempt = async (store: RedisOffers) => {
            const { chat, admin, context } = fixture();
            const setBrickItem = vi.fn(async () => ({ ok: true, item: { id: 'new-1', kind: 'reminder', nextDueAt: null, timeZone: 'Asia/Kuwait', state: 'on' } }));
            Object.assign(admin, { setBrickItem });
            setOfferStore(store);
            chat.words = 'yes';
            await withCheckReply(chat, async () => { await runTaskTool('set_reminder', reminder, context); });
            return setBrickItem.mock.calls.length;
        };
        expect(await attempt(new RedisOffers(() => redis()))).toBe(1);
        // Another server, with its own memory, sees the offer used in the shared store
        expect(await attempt(new RedisOffers(() => redis()))).toBe(0);
        expect(used.size).toBe(1);
        // A store that cannot be asked is never "not used yet"
        expect(await attempt(new RedisOffers(() => redis({ eval: async () => { throw new Error('down'); } })))).toBe(0);
    });

    it('refuses a record that does not match its message (a read that is wrong is a read that failed)', async () => {
        const { chat, admin, act, delivery, record } = fixture();
        chat.replyTo = undefined;
        chat.words = 'already paid';
        admin.deliveredChecks.mockResolvedValue({ ok: true, messages: [{ ...delivery, records: [{ ...record, toldRunId: other }] }] } as never);
        admin.changeBrickItem.mockResolvedValue({ ok: true, item: { id: check } } as never);
        await withCheckReply(chat, async () => { expect(await act('close')).toHaveProperty('error'); });
        expect(admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it('lets a yes to one clear offer make one reminder, once: never a second write, another kind of task, or the same yes again', async () => {
        const { chat, admin, context } = fixture();
        const setBrickItem = vi.fn(async (_bot: string, body: Record<string, unknown>) => ({
            ok: true, item: { id: 'new-1', kind: body.kind, words: body.words, cadence: body.cadence, nextDueAt: null, timeZone: 'Asia/Kuwait', state: 'on' },
        }));
        const workdays = vi.fn(async () => ({ ok: true }));
        Object.assign(admin, { setBrickItem, keepBrickWorkdays: workdays });
        chat.words = 'yes';
        const reminder = { text: 'Look for the receipt', when: '2026-12-07 09:30:00', repeat: 'none' };
        await withCheckReply(chat, async () => {
            expect(await runTaskTool('set_reminder', reminder, context)).toMatchObject({ set: true });
            // Nothing else in the same turn: not a second reminder, not another kind of task, never closing the check
            expect(await runTaskTool('set_reminder', { ...reminder, text: 'Another one' }, context)).toHaveProperty('error');
            expect(await runTaskTool('set_goal', { text: 'Buy a new laptop', outcome: 'It is bought' }, context)).toHaveProperty('error');
            expect(await runTaskTool('keep_workdays', { days: ['sun'] }, context)).toHaveProperty('error');
            expect(await runTaskTool('change_task', { id: check, run_id: run, item: 1, action: 'close' }, context)).toHaveProperty('error');
        });
        expect(setBrickItem).toHaveBeenCalledTimes(1);
        // The same yes to the same offer, in a later turn, makes nothing more
        await withCheckReply(chat, async () => {
            expect(await runTaskTool('set_reminder', reminder, context)).toHaveProperty('error');
        });
        expect(setBrickItem).toHaveBeenCalledTimes(1);
        expect(workdays).not.toHaveBeenCalled();
        expect(admin.changeBrickItem).not.toHaveBeenCalled();
    });

    it('never lets a yes make a goal, a briefing or the workdays, and makes nothing while the offer is unclear', async () => {
        const { chat, admin, event, context } = fixture();
        const setBrickItem = vi.fn();
        const workdays = vi.fn(async () => ({ ok: true }));
        Object.assign(admin, { setBrickItem, keepBrickWorkdays: workdays });
        chat.words = 'yes';
        await withCheckReply(chat, async () => {
            for (const [name, args] of [['set_goal', { text: 'Buy a new laptop' }], ['set_briefing', { text: 'News', when: '08:00' }], ['keep_workdays', { days: ['sun'] }]] as const) {
                expect(JSON.stringify(await runTaskTool(name, args, context))).toContain('Ask which item');
            }
        });
        // Two offers: not even a reminder
        event.content.body = 'Shall I read it? Shall I archive it?';
        await withCheckReply(chat, async () => {
            expect(JSON.stringify(await runTaskTool('set_reminder', { text: 'x', when: '2026-12-07 09:30:00', repeat: 'none' }, context))).toContain('Ask which item');
        });
        expect(setBrickItem).not.toHaveBeenCalled();
        expect(workdays).not.toHaveBeenCalled();
    });
});
