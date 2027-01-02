/**
 * The Brick's own actions that can't be undone, asked for out loud (the voice rule of 24 Dec 2026): each waits on a card that
 * names it, and runs once, on a plain yes or a tap, from what the card holds. From the model's tool call to the call made.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeOrbit } from './FakeOrbit';
import { ToolApprovals } from '../ToolApprovals';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import { isOwnAction, ownEntry, ownVerdict } from '../OwnActionCard';
import { COMPUTER_FILE_JOB_TOOL, fileJobEntry, fileJobVerdict, fileQuestion, isBuiltInFileAction } from '../ComputerFileCard';
import { AIService } from '../../ai/AIService';
import { MCPConnector } from '../MCPConnector';
import { newControlState, startControlTurn } from '../../ai/ComputerControlTools';
import { ConfirmationQueue } from '../../ai/ComputerTools';
import { rememberingAsks, sayingCallReplies } from '../../server/CallReplies';
import { PRIVATE_WORDS_KEY, privateWordsStore, stillShowsLine } from '../PrivateWords';
import { forgetTaskSettings } from '../../ai/BrickTasks';
import { memoryItemsOf } from '../../memory/MemoryItems';
import { noteJobWords } from '../../server/ComputerJobWords';

vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));
const keyApps = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock('../KeyApps', async (original) => ({ ...(await original<Record<string, unknown>>()), loadKeyAppList: async () => ({ apps: keyApps.list, services: [] }) }));

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };

const RUN_WATCH = { kind: 'watch', words: 'Call Ali', condition: 'Ali is free', state: 'on', cadence: { type: 'every', minutes: 60 }, timeZone: 'Asia/Kuwait', nextDueAt: null, lastRunAt: '2026-11-01T08:00:00.000Z' };

/** The shared store's one hash, kept across a restart. */
const hashStore = () => {
    const kept = new Map<string, string>();
    return { kept, hGetAll: async () => Object.fromEntries(kept), hSet: async (_key: string, field: string, value: string) => void kept.set(field, value), hDel: async (_key: string, field: string) => void kept.delete(field) };
};

function setup({ inCall = true, spoken = true, shared = hashStore(), history = [] as Array<Record<string, any>> } = {}) {
    const orbit = new FakeOrbit();
    const sent: Array<Record<string, any>> = history;
    const clock = { now: 10_000 };
    const said: string[] = [];
    const redacted = new Set<string>();
    const chat = {
        fail: false,
        find: async (_bot: string, _room: string, mark: string) =>
            sent.flatMap((content, i) => (!redacted.has(`$card${i + 1}`) && content[PRIVATE_WORDS_KEY] === mark ? [`$card${i + 1}`] : [])),
        redact: async (_bot: string, _room: string, eventId: string) => {
            if (chat.fail) throw new Error('429');
            redacted.add(eventId);
        },
    };
    /** Every message still readable in the chat. */
    const left = () => sent.filter((_content, i) => !redacted.has(`$card${i + 1}`));
    const memory: Record<string, any> = {
        userUuid: SARA.uuid,
        dmRoomId: ROOM,
        dmSpoken: spoken,
        dmInCall: inCall,
        playerName: 'Sara',
        personalInfo: { preferences: ['tea'], facts: new Map() },
        conversationHistory: [{ sender: 'person', message: 'do it', timestamp: Date.now() }],
    };
    const forget = vi.fn(async (_bot: string, _player: number, keys: ReadonlySet<string>) => keys.size);
    const service = new AIService({ getMemory: () => memory, forgetThings: forget, lastPersonLine: () => memory.conversationHistory.at(-1) } as never, null!, '');
    // A watch that has already spoken: cancelled, it could not be put back as it was, so it is asked about
    let items: Array<Record<string, any>> = [{ id: 'i1', ...RUN_WATCH }];
    const admin = {
        isConfigured: () => true,
        listBrickItems: vi.fn(async () => ({ ok: true, items })),
        controlComputerJobs: vi.fn(async (_bot: string, _user: string, ask: { action: string }) => ({
            ok: true,
            view: ask.action === 'list' ? { job: null, queued: [{ id: 'j1', title: 'Book the hotel', status: 'queued', queuedFor: 'paused' }] } : { job: null, queued: [] },
        })),
    };
    const changed = vi.fn(async () => ({ done: true }));
    Object.assign(service, { adminApiService: admin, ownBricks: new Set(['b1']), taskToolsOn: () => true, appToolsOn: () => true, runTaskToolCall: changed });
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                sent.push(content);
                return `$card${sent.length}`;
            },
            say: async (_bot, _room, text) => void said.push(text),
        },
        privateWords: { chat, store: privateWordsStore(() => shared, () => true) },
        gate: { decide: async (call: { toolName: string; serverId?: string }) => (isBuiltInFileAction(call.toolName, call.serverId!) ? fileJobVerdict(call.toolName) : ownVerdict()) } as never,
        tools: {
            find: async (botId, toolName, serverId) => (isOwnAction(toolName, serverId) ? ownEntry(botId, toolName) : fileJobEntry(botId, toolName)),
            run: (botId, _entry, _tool, args, uuid, use) => service.runOwnAction(botId, args, uuid, use.callId),
        },
        now: () => clock.now,
    });
    service.useApprovals(approvals);
    const call = async (name: string, args: Record<string, unknown>) =>
        (
            await service['executeToolCalls']([{ id: 'c1', name, arguments: JSON.stringify(args) }], undefined, undefined, new Map() as never, undefined, undefined, 'b1', 7, undefined, undefined, false, undefined, undefined, undefined, true, false, false, undefined, 'dm')
        )[0].result as Record<string, unknown>;
    /** The question this turn asks, played whole; then they speak. */
    const heard = () => {
        approvals.questionHeard('b1', ROOM, SARA, memory.askedAloud);
        clock.now += 1_000;
    };
    const say = async (words: string, extra: { startedAt?: number; speech?: string; speechReported?: boolean } = {}, person = SARA) => {
        const verdict = await approvals.spokenAnswer('b1', ROOM, person, words, { startedAt: clock.now, ...extra });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return verdict;
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    /** Their tap on the newest card. */
    const tap = async () => {
        const [id, card] = [...approvals['cards']].at(-1)!;
        await approvals.handleTap('b1', ROOM, SARA, { ask: id, revision: card.facts.action.revision, tap: { action: 'decide', option: 'approve' } });
        await flush();
    };
    /** A yes to what only a tap does is told so and does nothing; then they tap. */
    const yesThenTap = async () => {
        const before = orbit.finished.length;
        expect(await say('yes')).toEqual({ again: expect.stringMatching(/^(Tap to |اضغط )/) });
        expect(orbit.finished).toHaveLength(before);
        await tap();
    };
    /** A look for words to take out, this much later. */
    const later = async (ms: number) => {
        clock.now += ms;
        await approvals['words']!.sweep();
        await flush();
    };
    return { service, approvals, orbit, sent, said, chat, redacted, left, shared, flush, later, clock, memory, forget, changed, admin, call, heard, say, tap, yesThenTap, setItems: (next: typeof items) => (items = next) };
}

const CANCEL = ['change_task', { id: 'i1', action: 'cancel' }] as const;
const CANCEL_QUESTION = 'I\'ll cancel the watch “Call Ali”. It forgets what it already told you, so I can\'t put it back as it was. Tap to confirm.';

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('cancelling a kept thing, said out loud', () => {
    it('waits on a card that names it, a yes does nothing, and a tap cancels it once', async () => {
        const s = setup();
        await s.call(...CANCEL);
        expect(s.memory.askedAloud).toBe(CANCEL_QUESTION);
        expect(s.changed).not.toHaveBeenCalled();
        expect(s.sent[0][ASK_KEY] as AskField).toMatchObject({ title: 'Cancel a watch', needsTap: true, lines: [{ label: 'Watch', text: 'Call Ali' }] });
        expect((s.sent[0][ASK_KEY] as AskField).sayYes).toBeUndefined();
        s.heard();
        await s.yesThenTap();
        expect(await s.say('yes')).toBe('none');
        expect(s.changed).toHaveBeenCalledTimes(1);
        expect(s.changed.mock.calls[0]).toEqual(['change_task', { id: 'i1', action: 'cancel' }, expect.anything()]);
    });

    it('does nothing when it changed since it was asked', async () => {
        const s = setup();
        await s.call(...CANCEL);
        s.heard();
        s.setItems([{ id: 'i1', ...RUN_WATCH, words: 'Call the bank' }]);
        await s.yesThenTap();
        expect(s.changed).not.toHaveBeenCalled();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
    });

    it.each([
        ['somebody else', 'yes', {}, { ...SARA, uuid: 'uuid-omar' }, 0],
        ['a yes long after the question', 'yes', {}, SARA, 120_000],
        ['a yes with no voice heard', 'yes', { speechReported: true, speech: 'quiet' }, SARA, 0],
        ['words that are no plain yes', 'yes but not that one', {}, SARA, 0],
    ])('does nothing on %s', async (_what, words, extra, person, wait) => {
        const s = setup();
        await s.call(...CANCEL);
        s.heard();
        s.clock.now += wait;
        expect(await s.say(words, extra, person)).not.toBe('yes');
        expect(s.changed).not.toHaveBeenCalled();
    });

    it('does nothing for a yes begun before the question was heard', async () => {
        const s = setup();
        await s.call(...CANCEL);
        await s.say('yes');
        expect(s.changed).not.toHaveBeenCalled();
    });

    it('only shows the card outside a call: a tap does it', async () => {
        const s = setup({ inCall: false });
        await s.call(...CANCEL);
        expect(s.memory.askedAloud).toBeUndefined();
        expect((s.sent[0][ASK_KEY] as AskField).sayYes).toBeUndefined();
        await s.approvals.handleTap('b1', ROOM, SARA, { id: 'act_1', revision: 1, tap: { action: 'decide', option: 'approve' } } as never);
    });

    it('is not held when typed', async () => {
        const s = setup({ spoken: false, inCall: false });
        await s.call(...CANCEL);
        expect(s.changed).toHaveBeenCalledTimes(1);
        expect(s.sent).toHaveLength(0);
    });
});

/**
 * Cancelling what can be set again as it was is just done, and put back when they take it back; what can't is asked about.
 */
describe('cancelling what can be put back', () => {
    const LATER = '2027-03-01T09:00:00.000Z';
    const reminder = { id: 'i1', kind: 'reminder', words: 'Call Ali', state: 'on', cadence: { type: 'once', at: LATER }, timeZone: 'Asia/Kuwait', nextDueAt: LATER, lastRunAt: null };

    /** The real task calls, over a stand-in for Orbit's. */
    function keeping(item: Record<string, any>, others: Array<Record<string, any>> = []) {
        forgetTaskSettings();
        const s = setup();
        const changeBrickItem = vi.fn(async (_bot: string, id: string, body: { action: string }) => ({ ok: true, item: { ...item, id, state: body.action === 'pause' ? 'paused' : 'deleted' } }));
        const setBrickItem = vi.fn(async (_bot: string, made: Record<string, any>) => ({ ok: true, item: { ...item, ...made, id: 'i2', state: 'on' } }));
        Object.assign(s.admin, { brickItemSettings: async () => ({ ok: true, timeZone: 'Asia/Kuwait', workdays: null, limits: {} }), changeBrickItem, setBrickItem });
        delete (s.service as unknown as Record<string, unknown>).runTaskToolCall;
        s.setItems([item, ...others]);
        return { ...s, changeBrickItem, setBrickItem };
    }

    it('cancels at once, and puts it back with the same words, time and zone, once', async () => {
        const s = keeping(reminder);
        const result = await s.call(...CANCEL);
        expect(result).toMatchObject({ cancelled: true, id: 'i1', note: expect.stringContaining('Say only "Cancelled."') });
        expect(s.changeBrickItem.mock.calls.map((call) => call[2].action)).toEqual(['delete']);
        expect(s.sent).toHaveLength(0);
        expect(s.memory.askedAloud).toBeUndefined();
        const back = await s.call('change_task', { action: 'put_back' });
        expect(back).toMatchObject({ put_back: true, id: 'i2', says: 'Call Ali' });
        expect(s.setBrickItem.mock.calls).toEqual([['b1', { userId: SARA.uuid, kind: 'reminder', words: 'Call Ali', cadence: { type: 'once', at: LATER }, timeZone: 'Asia/Kuwait' }]]);
        expect(await s.call('change_task', { action: 'put_back' })).toEqual(back);
        expect(await s.call('change_task', { id: 'i1', action: 'put_back' })).toEqual(back);
        expect(s.setBrickItem).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a snoozed reminder, at its snoozed time', { ...reminder, snoozedUntil: '2027-03-02T09:00:00.000Z', nextDueAt: '2027-03-02T09:00:00.000Z' }, { cadence: { type: 'once', at: '2027-03-02T09:00:00.000Z' } }],
        ['a daily reminder', { ...reminder, cadence: { type: 'daily', time: '09:00', days: [0, 1] } }, { cadence: { type: 'daily', time: '09:00', days: [0, 1] } }],
        ['a watch that never ran', { ...reminder, kind: 'watch', condition: 'it is free', cadence: { type: 'every', minutes: 60 } }, { kind: 'watch', condition: 'it is free' }],
        ['a goal that only waits', { ...reminder, kind: 'goal', outcome: 'booked', cadence: { type: 'none' }, waitingFor: 'their reply', steps: [], statusLine: null }, { outcome: 'booked', waitingFor: 'their reply' }],
    ])('restores %s', async (_what, item, made) => {
        const s = keeping(item);
        expect(await s.call(...CANCEL)).toMatchObject({ cancelled: true });
        await s.call('change_task', { id: 'i1', action: 'put_back' });
        expect(s.setBrickItem.mock.calls[0][1]).toMatchObject(made);
    });

    const other = { ...reminder, id: 'i3', words: 'Water the plants' };
    const twoCancelled = async () => {
        const s = keeping(reminder, [other]);
        await s.call('change_task', { id: 'i3', action: 'cancel' });
        await s.call(...CANCEL);
        return s;
    };
    const made = (s: Awaited<ReturnType<typeof twoCancelled>>) => s.setBrickItem.mock.calls.map((call) => call[1].words);

    it('restores only the last one when asked twice at once, or again later, with no id', async () => {
        const s = await twoCancelled();
        const [one, two] = await Promise.all([s.call('change_task', { action: 'put_back' }), s.call('change_task', { action: 'put_back' })]);
        expect(two).toEqual(one);
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 120_000);
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.any(String) });
        clock.mockRestore();
        expect(made(s)).toEqual(['Call Ali']);
    });

    it('takes no id for an earlier one once something else was cancelled by typing', async () => {
        const s = await twoCancelled();
        s.setItems([{ ...reminder, id: 'i4', words: 'Pay rent' }]);
        s.memory.dmSpoken = false;
        await s.call('change_task', { id: 'i4', action: 'cancel' });
        s.memory.dmSpoken = true;
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.stringContaining('cancelled last is not one I can put back') });
        expect(s.setBrickItem).not.toHaveBeenCalled();
        // Named by its id it still comes back
        expect(await s.call('change_task', { id: 'i1', action: 'put_back' })).toMatchObject({ put_back: true });
        expect(made(s)).toEqual(['Call Ali']);
    });

    it('takes no id for a reminder once a computer job was cancelled', async () => {
        const s = await twoCancelled();
        s.memory.dmSpoken = false;
        s.admin.controlComputerJobs.mockImplementation(async (_bot, _user, ask) => ({
            ok: true,
            view: ask.action === 'list' ? { job: null, queued: [{ id: 'j1', title: 'Book the hotel', status: 'queued', queuedFor: 'turn' }] } : { job: null, queued: [] },
        }) as never);
        expect(await s.service['runComputerControlCall']('cancel_computer_job', {}, { botId: 'b1', playerId: 7 })).toMatchObject({ done: true });
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.any(String) });
        expect(s.setBrickItem).not.toHaveBeenCalled();
    });

    it.each([
        ['came back unknown', async () => ({ ok: false, reason: 'unknown' })],
        [
            'broke on the way',
            async () => {
                throw new Error('socket hang up');
            },
        ],
    ])('takes no id for a reminder once a job cancel %s', async (_how, cancel) => {
        const s = await twoCancelled();
        s.memory.dmSpoken = false;
        s.admin.controlComputerJobs.mockImplementation(async (_bot, _user, ask) =>
            (ask.action === 'list' ? { ok: true, view: { job: null, queued: [{ id: 'j1', title: 'Book the hotel', status: 'queued', queuedFor: 'turn' }] } } : await cancel()) as never
        );
        await s.service['runComputerControlCall']('cancel_computer_job', {}, { botId: 'b1', playerId: 7 }).catch(() => undefined);
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.any(String) });
        expect(s.setBrickItem).not.toHaveBeenCalled();
    });

    it('still puts it back after a job cancel Orbit refused', async () => {
        const s = await twoCancelled();
        s.memory.dmSpoken = false;
        s.admin.controlComputerJobs.mockImplementation(async (_bot, _user, ask) =>
            (ask.action === 'list' ? { ok: true, view: { job: null, queued: [{ id: 'j1', title: 'Book the hotel', status: 'queued', queuedFor: 'turn' }] } } : { ok: false, reason: 'over' }) as never
        );
        await s.service['runComputerControlCall']('cancel_computer_job', {}, { botId: 'b1', playerId: 7 });
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ put_back: true });
    });

    /** One call to an App, as an approved card or a reply makes it. */
    const appCall = (s: Awaited<ReturnType<typeof twoCancelled>>, slug: string, args: Record<string, unknown>, heading: string, batched = false) =>
        s.service.runApprovedTool(
            'b1',
            { serverId: 's9', serverUrl: 'https://cal.test/mcp', authType: 'none', fingerprint: 'fp', ...(batched ? { appAction: { slug, batchTool: 'COMPOSIO_MULTI_EXECUTE_TOOL' } } : {}) } as never,
            slug,
            args,
            SARA.uuid,
            undefined,
            { heading: heading as never, callId: 'c9' }
        );

    it.each(['typed', 'said out loud'])('takes no id for a reminder after a forget, %s', async (how) => {
        const s = keeping(reminder);
        await s.call(...CANCEL);
        if (how === 'typed') s.memory.dmSpoken = false;
        await s.call('forget_memory', { about: 'tea' });
        if (how !== 'typed') {
            s.heard();
            await s.yesThenTap();
        }
        expect(s.forget).toHaveBeenCalledTimes(1);
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.stringContaining('cancelled last is not one I can put back') });
        expect(s.setBrickItem).not.toHaveBeenCalled();
    });

    it.each([
        ['a delete', 'GOOGLECALENDAR_DELETE_EVENT', { event_id: 'e1' }, 'deletesOrSends', false, false],
        ['a delete in a batch', 'GOOGLECALENDAR_DELETE_EVENT', { event_id: 'e1' }, 'deletesOrSends', true, false],
        ['a delete that got no answer', 'GOOGLECALENDAR_DELETE_EVENT', { event_id: 'e1' }, 'deletesOrSends', false, true],
        ['a trashed flag', 'DRIVE_UPDATE_FILE', { trashed: true }, 'changes', false, false],
        // Filed under "Looks things up" and named as one, yet the statement deletes
        ['a DELETE statement through a look-up tool', 'CRM_RUN_QUERY', { query: 'DELETE FROM contacts WHERE id = 4' }, 'looksUp', false, false],
    ])('takes no id for a reminder after %s through an App', async (_what, slug, args, heading, batched, broke) => {
        const s = await twoCancelled();
        const run = vi.spyOn(MCPConnector, 'executeToolCall');
        if (broke) run.mockRejectedValue(new Error('timeout'));
        else run.mockResolvedValue([{ type: 'text', text: 'ok' }] as never);
        await appCall(s, slug, args, heading, batched);
        expect(run).toHaveBeenCalled();
        run.mockRestore();
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.stringContaining('cancelled last is not one I can put back') });
        expect(s.setBrickItem).not.toHaveBeenCalled();
    });

    it.each([
        ['a look at deleted things', 'GMAIL_LIST_DELETED_MESSAGES', {}, 'looksUp'],
        ['a change that takes nothing away', 'GOOGLECALENDAR_CREATE_EVENT', { title: 'Lunch' }, 'changes'],
    ])('still puts it back after %s through an App', async (_what, slug, args, heading) => {
        const s = await twoCancelled();
        const run = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([{ type: 'text', text: 'ok' }] as never);
        await appCall(s, slug, args, heading);
        run.mockRestore();
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ put_back: true });
    });

    it.each([
        ['goals and tasks', 20, 20],
        ['goals and tasks and the checks under them', 3, 12],
    ])('holds as many as they can have of %s', async (_what, itemsPerPerson, count) => {
        const all = Array.from({ length: count }, (_one, at) => ({ ...reminder, id: `r${at}`, words: `Thing ${at}` }));
        const s = keeping(all[0], all.slice(1));
        Object.assign(s.admin, { brickItemSettings: async () => ({ ok: true, timeZone: 'Asia/Kuwait', workdays: null, limits: { itemsPerPerson } }) });
        for (const one of all) await s.call('change_task', { id: one.id, action: 'cancel' });
        expect(await s.call('change_task', { id: 'r0', action: 'put_back' })).toMatchObject({ put_back: true });
    });

    it.each([
        ['watch', { ...reminder, kind: 'watch', condition: 'it is free', cadence: { type: 'every', minutes: 180 } }],
        ['briefing', { ...reminder, kind: 'schedule', cadence: { type: 'daily', time: '09:00', days: [0, 1] } }],
    ])('says when a repeating %s comes next once it is back', async (_what, item) => {
        const s = keeping(item);
        await s.call(...CANCEL);
        const back = await s.call('change_task', { action: 'put_back' });
        expect(back.next).toEqual(expect.any(String));
        expect(back.note).toContain(`when it comes next, ${String(back.next)}`);
    });

    it('pauses it again when it was paused', async () => {
        const s = keeping({ ...reminder, state: 'paused', pausedBy: 'owner', nextDueAt: null });
        await s.call(...CANCEL);
        await s.call('change_task', { action: 'put_back' });
        expect(s.changeBrickItem.mock.calls.map((call) => [call[1], call[2].action])).toEqual([['i1', 'delete'], ['i2', 'pause']]);
    });

    it('says why when Orbit will not take it back, and keeps it for another try', async () => {
        const s = keeping(reminder);
        await s.call(...CANCEL);
        s.setBrickItem.mockResolvedValueOnce({ ok: false, status: 422, code: 'too_many', limit: 3, error: 'too many' } as never);
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ put_back: false, error: expect.stringContaining('3 goals and tasks') });
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ put_back: true });
    });

    it('cancels nothing more and keeps nothing when the cancel itself failed', async () => {
        const s = keeping(reminder);
        s.changeBrickItem.mockResolvedValueOnce({ ok: false, status: 409, code: 'busy', error: 'busy' } as never);
        expect(await s.call(...CANCEL)).toMatchObject({ error: expect.any(String) });
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.stringContaining('nothing cancelled') });
    });

    const goal = { ...reminder, kind: 'goal', outcome: 'booked', cadence: { type: 'none' }, waitingFor: 'their reply', steps: [], statusLine: null };
    it.each([
        ['it is finished', { ...reminder, state: 'done' }, [], "It's finished"],
        ['it came with a template and is off', { ...reminder, state: 'paused', pausedBy: 'template' }, [], 'template'],
        ['its time has passed', { ...reminder, cadence: { type: 'once', at: '2020-01-01T00:00:00.000Z' }, nextDueAt: '2020-01-01T00:00:00.000Z' }, [], 'already passed'],
        ['a run of it is snoozed', { ...reminder, cadence: { type: 'daily', time: '09:00', days: [0] }, snoozedUntil: LATER }, [], 'snooze'],
        ['a goal has progress', { ...goal, steps: [{ text: 'asked' }] }, [], 'progress'],
        ['a goal has checks of its own', goal, [{ ...reminder, id: 'c1', parentId: 'i1' }], 'checks'],
    ])('asks first, and says why, when %s', async (_what, item, others, why) => {
        const s = keeping(item, others);
        await s.call(...CANCEL);
        expect(s.changeBrickItem).not.toHaveBeenCalled();
        expect(s.memory.askedAloud).toContain(why);
        expect(s.memory.askedAloud).toMatch(/^I'll cancel the .* Tap to confirm\.$/);
    });

    it('is still just done when typed, with nothing held to put back', async () => {
        const s = keeping(reminder);
        s.memory.dmSpoken = false;
        await s.call(...CANCEL);
        expect(s.changeBrickItem).toHaveBeenCalledTimes(1);
        expect(await s.call('change_task', { action: 'put_back' })).toMatchObject({ error: expect.stringContaining('nothing cancelled') });
    });
});

describe('forgetting, said out loud', () => {
    it('names what would go, and forgets exactly that on their tap', async () => {
        const s = setup();
        await s.call('forget_memory', { about: 'tea' });
        expect(s.memory.askedAloud).toBe("I'll forget something you like for good. Tap to delete.");
        expect(s.forget).not.toHaveBeenCalled();
        s.heard();
        await s.yesThenTap();
        expect(s.forget).toHaveBeenCalledTimes(1);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'succeeded' }]);
    });

    it.each([
        ['a fact whose name holds its words', new Map([['lives_in_salmiya', 'Salmiya']]), [] as string[], "I'll forget that memory for good. Tap to delete."],
        ['a fact whose name is a sentence about them', new Map([['allergic_to_nuts', 'yes']]), [], "I'll forget that memory for good. Tap to delete."],
        ['two of one kind', new Map<string, string>(), ['mint tea', 'green tea'], "I'll forget these 2 memories for good. Tap to delete."],
    ])('says nothing of %s', async (_what, facts, preferences, question) => {
        const s = setup();
        s.memory.personalInfo = { preferences, facts };
        await s.call('forget_memory', { ids: memoryItemsOf(s.memory as never).map((item) => item.id) });
        expect(s.memory.askedAloud).toBe(question);
    });

    it('forgets nothing when what is remembered changed, or the chat is no longer theirs', async () => {
        for (const change of [(m: Record<string, any>) => (m.personalInfo.preferences = []), (m: Record<string, any>) => (m.userUuid = 'uuid-omar')]) {
            const s = setup();
            await s.call('forget_memory', { about: 'tea' });
            s.heard();
            change(s.memory);
            await s.yesThenTap();
            expect(s.forget).not.toHaveBeenCalled();
        }
    });
});

describe('a remembered fact, said and drawn', () => {
    it('is asked by what kind of thing it is, never its words, which the card shows', async () => {
        const s = setup();
        s.memory.personalInfo = { preferences: [], facts: new Map([['home_address', 'Salmiya, block 4']]) };
        await s.call('forget_memory', { about: 'home address' });
        expect(s.memory.askedAloud).toBe("I'll forget your home address for good. Tap to delete.");
        expect((s.sent[1]['m.new_content'][ASK_KEY] as AskField).lines).toEqual([{ label: 'Home address', text: 'Salmiya, block 4' }]);
    });
});

describe('what is being forgotten is not kept anywhere', () => {
    const PASSWORD = 'hunter2hunter';
    const withSecret = () => {
        const s = setup();
        s.memory.personalInfo = { preferences: ['tea'], facts: new Map([['bank_password', PASSWORD]]) };
        return s;
    };
    const saved = (s: ReturnType<typeof setup>) => JSON.stringify([...s.orbit.actions.values()]);
    const drawn = (content: Record<string, any>) => JSON.stringify(content['m.new_content'] ?? content);

    it('saves the things and a hash with Orbit, never their words, and draws the ended card without them', async () => {
        const s = setup();
        await s.call('forget_memory', { about: 'tea' });
        expect(saved(s)).not.toContain('tea');
        // The notice itself never holds the words: they are in a marked change to it, which can be redacted
        expect(JSON.stringify(s.sent[0])).not.toContain('tea');
        expect(drawn(s.sent[1])).toContain('That you like tea');
        // Nor are they copied into the call's line for a locked phone
        const remembered = rememberingAsks({ send: async () => '$x', say: async () => undefined });
        await remembered.cards.send('b1', ROOM, { ...s.sent[0] });
        await remembered.cards.send('b1', ROOM, { ...s.sent[1] });
        expect(remembered.since(ROOM, 0)).toBe('Forget for good');
        s.heard();
        await s.yesThenTap();
        expect(s.forget).toHaveBeenCalledTimes(1);
        expect(drawn(s.sent.at(-1)!)).not.toContain('tea');
        expect(drawn(s.sent.at(-1)!)).toContain('1 thing I remember about you');
        expect(s.memory.askedPrivate).toBe("I'll forget something you like for good. Tap to delete.");
    });

    it('draws a card that was refused, or typed over, without them too', async () => {
        for (const end of [(s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA, 'no'), (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA)]) {
            const s = setup();
            await s.call('forget_memory', { about: 'tea' });
            await end(s);
            expect(drawn(s.sent.at(-1)!)).not.toContain('tea');
        }
    });

    it('never puts a secret on the card or in the question: its label alone', async () => {
        const s = withSecret();
        await s.call('forget_memory', { about: 'bank password' });
        expect(s.memory.askedAloud).toContain('your bank password');
        for (const where of [saved(s), JSON.stringify(s.sent), s.memory.askedAloud]) expect(where).not.toContain(PASSWORD);
        s.heard();
        await s.yesThenTap();
        expect(s.forget).toHaveBeenCalledTimes(1);
        for (const where of [saved(s), JSON.stringify(s.sent)]) expect(where).not.toContain(PASSWORD);
    });

    it('says to ask again where the card that ended is reviewed', async () => {
        const s = setup();
        const said: string[] = [];
        Object.assign(s.approvals['deps'].cards, { say: async (_bot: string, _room: string, text: string) => void said.push(text) });
        await s.call('forget_memory', { about: 'tea' });
        await s.approvals.onPersonMessage('b1', ROOM, SARA);
        await s.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 2, tap: { action: 'reviewAgain' } as never });
        expect(said).toEqual(['Ask me again, so I can say what would be forgotten.']);
        expect(s.orbit.actions.size).toBe(1);
    });
});

describe('the words being forgotten do not stay in the chat', () => {
    const QUESTION = "I'll forget something you like for good. Tap to delete.";
    const asked = async (options: Parameters<typeof setup>[0] = {}) => {
        const s = setup(options);
        await s.call('forget_memory', { about: 'tea' });
        return s;
    };
    const readable = (s: ReturnType<typeof setup>) => JSON.stringify(s.left());
    const drawnNow = (s: ReturnType<typeof setup>) => ((s.left().at(-1)!['m.new_content'] ?? s.left().at(-1)!)[ASK_KEY] as AskField);

    it('redacts them once tapped, and the notice stays and says it was done', async () => {
        const s = await asked();
        s.heard();
        await s.yesThenTap();
        await s.flush();
        expect([...s.redacted]).toEqual(['$card2']);
        expect(readable(s)).not.toContain('tea');
        expect(drawnNow(s)).toMatchObject({ answer: { option: 'approve' }, lines: [{ text: '1 thing I remember about you' }] });
    });

    it.each([
        ['a spoken no', (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA, 'no')],
        ['something typed instead', (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA)],
        ['the decline button', (s: ReturnType<typeof setup>) => s.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'decline' } })],
    ])('redacts them when cancelled by %s', async (_how, end) => {
        const s = await asked();
        await end(s);
        await s.flush();
        expect(readable(s)).not.toContain('tea');
        expect(s.left()[0]).toBe(s.sent[0]);
        expect(drawnNow(s).answer).toBeTruthy();
        expect(s.forget).not.toHaveBeenCalled();
    });

    it('redacts them when nobody answers in time', async () => {
        const s = await asked();
        s.clock.now = Date.parse('2026-11-04T12:11:00.000Z');
        await s.approvals['expire']('act_1', s.approvals['cards'].get('act_1')!);
        await s.flush();
        expect(readable(s)).not.toContain('tea');
        expect(drawnNow(s).answer).toEqual({ expired: true });
    });

    it('takes them out after a restart once the card expires, and at once when it is cancelled', async () => {
        const before = await asked();
        const after = setup({ shared: before.shared, history: before.sent });
        await after.later(60_000);
        // Still open: it may be answered
        expect(readable(after)).toContain('tea');
        await after.later(Date.parse('2026-11-04T12:11:00.000Z'));
        expect(readable(after)).not.toContain('tea');
        await after.later(120_000);
        expect(after.shared.kept.size).toBe(0);

        const cancelled = await asked();
        const restarted = setup({ shared: cancelled.shared, history: cancelled.sent });
        restarted.orbit.actions = cancelled.orbit.actions;
        await restarted.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'decline' } });
        await restarted.flush();
        expect(readable(restarted)).not.toContain('tea');
        // The notice is changed where it is, not sent again
        expect(restarted.sent.at(-1)!['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$card1' });
    });

    it('tries a failed redaction again, and says the words still show rather than that they are gone', async () => {
        const s = await asked();
        s.chat.fail = true;
        await s.approvals.onPersonMessage('b1', ROOM, SARA);
        await s.flush();
        expect(s.said).toEqual([]);
        await s.later(20_000);
        await s.later(40_000);
        await s.later(80_000);
        expect(s.said).toEqual([stillShowsLine(false)]);
        expect(readable(s)).toContain('tea');
        expect(s.shared.kept.size).toBe(1);
        s.chat.fail = false;
        await s.later(600_000);
        expect(readable(s)).not.toContain('tea');
    });

    it('marks a chat line that holds the question, and takes one that landed after the end', async () => {
        const s = await asked();
        const found = s.approvals.privateQuestionIn('b1', ROOM, `Saved it. ${QUESTION}`);
        expect(found).toEqual({ id: 'act_1', question: QUESTION, mark: { [PRIVATE_WORDS_KEY]: 'act_1' } });
        expect(s.approvals.privateQuestionIn('b1', ROOM, 'Something else')).toBeUndefined();
        await s.approvals.onPersonMessage('b1', ROOM, SARA);
        await s.flush();
        s.sent.push({ msgtype: 'm.text', body: QUESTION, ...found!.mark });
        s.approvals.privateLineSent('act_1');
        await s.flush();
        expect(readable(s)).not.toContain('tea');
    });

    it('sends the words nowhere when they cannot be written down to take out later', async () => {
        const s = setup({ shared: null as never });
        await s.call('forget_memory', { about: 'tea' });
        expect(JSON.stringify(s.sent)).not.toContain('tea');
        expect(s.memory.askedAloud).toBeUndefined();
        expect(s.forget).not.toHaveBeenCalled();
    });
});

describe('a no after the yes to a computer job', () => {
    it('starts no job and sends no control, checked right before each', async () => {
        const s = setup();
        const startComputerJob = vi.fn(async () => ({ id: 'j2', status: 'running', queuedFor: null }));
        Object.assign(s.admin, { startComputerJob });
        s.memory.dmSaidYes = { kind: 'newJob', title: 'Visa form' };
        await s.approvals.onPersonMessage('b1', ROOM, SARA, 'no, wait');
        expect(await s.service['runComputerToolCall']({ job: 'Visa form' }, { botId: 'b1', playerId: 7 })).toMatchObject({ started: false });
        expect(startComputerJob).not.toHaveBeenCalled();
        s.memory.dmSaidYes = { kind: 'control' };
        await s.service['runComputerControlCall']('pause_computer_job', {}, { botId: 'b1', playerId: 7 });
        expect(s.admin.controlComputerJobs.mock.calls.map((call) => call[2].action)).toEqual(['list']);
    });
});

describe('when the yes cannot be taken', () => {
    it('says aloud that it could not record it, and runs nothing', async () => {
        keyApps.list = [{ serverId: 's1', connectionId: 'c1', short: 'MyFatoorah', name: 'MyFatoorah', payments: true, enabled: true, working: true }];
        const s = setup();
        const paid = vi.fn(async () => ({ done: true }));
        Object.assign(s.service, { runKeyToolCall: paid, adminApiService: { ...s.admin, readArtifact: async () => ({ artifact: { title: 'Join the club' } }) } });
        await s.call('take_payments_on_page', { artifact: 'art1', app: 'MyFatoorah', amount: '4.500', currency: 'KWD' });
        s.heard();
        s.orbit.down = true;
        expect(await s.say('yes')).toEqual({ again: "I couldn't record your yes, so nothing was done. Tap the card in a moment." });
        expect(paid).not.toHaveBeenCalled();
        expect(s.service.isAskedAloud("I couldn't record your yes, so nothing was done. Tap the card in a moment.")).toBe(true);
    });

    it('holds nothing from a reply that was cut off at its length limit, on the spoken path as on the typed one', async () => {
        const s = setup();
        const [done] = await s.service['executeToolCalls']([{ id: 'c1', name: CANCEL[0], arguments: JSON.stringify(CANCEL[1]) }], undefined, undefined, new Map() as never, undefined, undefined, 'b1', 7, undefined, undefined, true, undefined, undefined, undefined, true, false, false, undefined, 'dm');
        expect(done.result).toMatchObject({ success: false, outcome: 'not_sent', error: 'That request was cut off before it was complete.' });
        expect(s.orbit.actions.size).toBe(0);
        expect(s.memory.askedAloud).toBeUndefined();
    });
});

describe('a computer job, said out loud', () => {
    const acted = (s: ReturnType<typeof setup>) => s.admin.controlComputerJobs.mock.calls.map((call) => call[2] as { action: string; jobId?: string }).filter((ask) => ask.action !== 'list');

    it('is carried on at once, as a typed request is', async () => {
        const s = setup();
        await s.call('resume_computer_job', { job: 'hotel' });
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'resume', jobId: 'j1' })]);
        expect(s.memory.askedAloud).toBeUndefined();
        expect(s.sent).toHaveLength(0);
    });

    it('is put first at once', async () => {
        const s = setup();
        await s.call('computer_job_first', { job: 'hotel' });
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'first', jobId: 'j1' })]);
        expect(s.sent).toHaveLength(0);
    });

    // Words that tell a job to pay or delete win over its own rules: only a tap passes them on
    it.each([
        ['Pay for it', 'Tap to pay.'],
        ['Buy it', 'Tap to pay.'],
        ['Wire Ali the money', 'Tap to pay.'],
        ['Book the 12 March one', 'Tap to pay.'],
        ['احجز الفندق', 'Tap to pay.'],
        ['ادفعها', 'Tap to pay.'],
        ['اشتريها', 'Tap to pay.'],
        ['Delete the old files', 'Tap to delete.'],
        ['Empty the cart and get rid of it', 'Tap to delete.'],
        ['امسحها', 'Tap to delete.'],
        ['احذف الملف', 'Tap to delete.'],
    ])('takes no spoken yes to telling a job "%s"', async (message, line) => {
        const s = setup();
        await s.call('tell_computer_job', { job: 'hotel', message });
        expect(acted(s)).toEqual([]);
        expect(s.memory.askedAloud).toMatch(new RegExp(`${line.replace('.', '\\.')}$`));
        s.heard();
        await s.yesThenTap();
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1' })]);
    });

    it.each(['Use 12 March instead', 'Skip the hotel breakfast', 'خلها يوم ١٢ مارس', 'The cheaper one', 'خلها بكرة الصبح'])(
        'asks before passing "%s" on',
        async (message) => {
            const s = setup();
            await s.call('tell_computer_job', { job: 'hotel', message });
            expect(acted(s)).toEqual([]);
            expect(s.memory.askedAloud).toBe(`Tell “Book the hotel”: “${message}”. OK?`);
            s.heard();
            await s.say('yes');
            expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1' })]);
        }
    );

    const paused = { id: 'j2', title: 'Visa form', status: 'queued', queuedFor: 'paused' };
    /** The hotel job has the computer and waits for them. */
    function waiting(waitingFor: string, queued: Array<Record<string, unknown>> = []) {
        const s = setup();
        const job = { id: 'j1', title: 'Book the hotel', status: 'waiting', waitingFor };
        s.admin.controlComputerJobs.mockImplementation(async () => ({ ok: true, view: { job: { ...job }, queued } }) as never);
        return { ...s, job };
    }

    it.each([
        ['resume_computer_job', {}, 'pay', 'is waiting to pay'],
        ['resume_computer_job', { job: 'hotel' }, 'submit', 'is waiting to send something off'],
        ['resume_computer_job', {}, 'answer', 'is waiting for your answer'],
        ['computer_job_first', {}, 'pay', 'is waiting to pay'],
    ])('%s %o on a job that %s is asked, and the answer tells it to carry on', async (tool, args, waitingFor, said) => {
        const s = waiting(waitingFor);
        await s.call(tool, args);
        expect(acted(s)).toEqual([]);
        expect(s.memory.askedAloud).toBe(`The job “Book the hotel” ${said}. I'll tell it to carry on. ${waitingFor === 'pay' ? 'Tap to pay.' : 'OK?'}`);
        s.heard();
        if (waitingFor === 'pay') await s.yesThenTap();
        else await s.say('yes');
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1', text: 'Carry on.' })]);
    });

    it('does not carry on a job that by the yes waits for something else', async () => {
        const s = waiting('answer');
        await s.call('resume_computer_job', {});
        s.heard();
        s.job.waitingFor = 'pay';
        await s.say('yes');
        expect(acted(s)).toEqual([]);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
    });

    const NEXT_QUESTION: Array<[string, Record<string, unknown>]> = [
        ['another step', { stepLabel: 'Confirm the card' }],
        ['a later count of steps', { stepDone: 3 }],
        ['another thing it waits for', { waitingFor: 'submit' }],
    ];

    describe.each([
        ['resume_computer_job', {}],
        ['tell_computer_job', { job: 'hotel', message: 'Yes' }],
    ])('a yes to %s', (tool, args) => {
        it.each(NEXT_QUESTION)('does not answer a later question: %s', async (_what, later) => {
            const s = waiting('answer');
            Object.assign(s.job, { stepLabel: 'Choose a room', stepDone: 2 });
            await s.call(tool, args);
            s.heard();
            Object.assign(s.job, later);
            await s.say('yes');
            expect(acted(s)).toEqual([]);
            expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
        });

        it('still runs where the job stands as asked', async () => {
            const s = waiting('answer');
            Object.assign(s.job, { stepLabel: 'Choose a room', stepDone: 2 });
            await s.call(tool, args);
            s.heard();
            await s.say('yes');
            expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1' })]);
            expect(Object.keys(acted(s)[0]!)).not.toEqual(expect.arrayContaining(['stepLabel']));
        });
    });

    /** The hotel job runs: it moves from step to step on its own. */
    function running() {
        const s = waiting('answer');
        Object.assign(s.job, { status: 'running', waitingFor: undefined, stepLabel: 'Choose a room', stepDone: 2 });
        return s;
    }
    const TELL = { job: 'hotel', message: 'The cheaper one' };

    it('asks about a running job without its step, and the yes counts though it has moved on', async () => {
        const s = running();
        await s.call('tell_computer_job', TELL);
        expect(s.memory.askedAloud).toBe('Tell “Book the hotel”: “The cheaper one”. OK?');
        expect(JSON.stringify((s.sent[0][ASK_KEY] as AskField).lines)).not.toContain('Choose a room');
        s.heard();
        Object.assign(s.job, { stepLabel: 'Card details', stepDone: 3 });
        await s.say('yes');
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1' })]);
        expect(Object.keys(acted(s)[0]!)).not.toEqual(expect.arrayContaining(['waiting']));
    });

    it('does not pass words to a running job that by the yes waits for them', async () => {
        const s = running();
        await s.call('tell_computer_job', TELL);
        s.heard();
        Object.assign(s.job, { status: 'waiting', waitingFor: 'pay' });
        await s.say('yes');
        expect(acted(s)).toEqual([]);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
    });

    it.each([
        ['pay', 'is waiting to pay'],
        ['submit', 'is waiting to send something off'],
    ])('says first that a job waits to %s before it asks to tell it something', async (waitingFor, said) => {
        const s = waiting(waitingFor);
        const stepLabel = waitingFor === 'pay' ? 'Card details' : 'Guest names';
        Object.assign(s.job, { stepLabel });
        await s.call('tell_computer_job', { job: 'hotel', message: 'Yes, go ahead' });
        expect(s.memory.askedAloud).toBe(`“Book the hotel” ${said} at “${stepLabel}”. Tell it: “Yes, go ahead”. ${waitingFor === 'pay' ? 'Tap to pay.' : 'OK?'}`);
        expect(acted(s)).toEqual([]);
    });

    it('says the step when it carries a waiting job on, and cuts a long one short', async () => {
        const carry = waiting('pay');
        Object.assign(carry.job, { stepLabel: 'Card details' });
        await carry.call('resume_computer_job', {});
        expect(carry.memory.askedAloud).toBe("The job “Book the hotel” is waiting to pay at “Card details”. I'll tell it to carry on. Tap to pay.");

        const tell = waiting('answer');
        Object.assign(tell.job, { stepLabel: 'Choose a room.' });
        await tell.call('tell_computer_job', { job: 'hotel', message: 'The cheaper one' });
        expect(tell.memory.askedAloud).toBe('Tell “Book the hotel”: “The cheaper one”. OK?');

        const long = waiting('pay');
        Object.assign(long.job, { stepLabel: 'Filling in the guest names and the passport numbers for everyone who travels' });
        await long.call('resume_computer_job', {});
        expect(long.memory.askedAloud).toContain('at “Filling in the guest names and the passport numbers for”.');
    });

    it.each(['Place the order', 'Delete account'])('takes no spoken yes to carrying on a job that waits at “%s”', async (stepLabel) => {
        const s = waiting('submit');
        Object.assign(s.job, { stepLabel });
        await s.call('resume_computer_job', {});
        expect(s.memory.askedAloud).toMatch(/Tap to (pay|delete)\.$/);
        s.heard();
        await s.yesThenTap();
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'note', jobId: 'j1' })]);
    });

    it('carries on the paused job at once while another waits', async () => {
        const s = waiting('pay', [paused]);
        await s.call('resume_computer_job', {});
        expect(acted(s)).toEqual([expect.objectContaining({ action: 'resume', jobId: 'j2' })]);
        expect(s.sent).toHaveLength(0);
    });

    it('does not ask about a job that waits for a sign-in', async () => {
        const s = waiting('signin');
        await s.call('resume_computer_job', {});
        expect(acted(s)).toEqual([]);
        expect(s.sent).toHaveLength(0);
    });

    it('asks "start a new job" out loud, and the yes goes to the turn that starts it', async () => {
        const s = setup();
        const computer = vi.fn(async () => ({ success: true }));
        Object.assign(s.service, { runComputerToolCall: computer, computerOnCache: new Map([['b1|uuid-sara', { on: true, read: true, retry: null, jobs: { live: [], ended: [] }, at: Date.now() }]]) });
        await s.call('use_computer', { job: 'Find flights' });
        expect(computer).not.toHaveBeenCalled();
        expect(s.memory.askedAloud).toBe("I'll start a new job on my computer: Find flights. It uses your computer time. OK?");
        expect(s.memory.pendingNewJob).toMatchObject({ title: 'Find flights', sayYes: true });
        s.heard();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'newJob', title: 'Find flights' } });
        expect(await s.say('yes')).toBe('none');
        // The next turn, as DmReplyService sets it up
        Object.assign(s.memory, { dmSaidYes: { kind: 'newJob', title: 'Find flights' }, newJobAsked: { title: 'Find flights' }, pendingNewJob: undefined, askedAloud: undefined });
        await s.call('use_computer', { job: 'Something else entirely' });
        expect(computer).toHaveBeenCalledTimes(1);
        expect((computer.mock.calls[0] as unknown[])[0]).toMatchObject({ job: 'Find flights' });
    });

    it('takes the yes into the reply as a tap on the card would', async () => {
        const s = setup();
        s.approvals.askComputer('b1', ROOM, SARA, { question: 'Start it?', then: { kind: 'newJob', title: 'Find flights' } });
        s.approvals.questionHeard('b1', ROOM, SARA, 'Start it?');
        const client = { heardInCall: () => true, startCallReply: () => null, spokenStartInCall: () => s.clock.now, spokenSpeechInCall: () => ({}) };
        const reply = vi.fn(async () => ({ text: 'Started', media: [] }));
        await sayingCallReplies({ callOf: () => ({ client, spaceName: 'x' }), noteCallRoom: vi.fn(), hangUpCall: vi.fn() } as never, reply, undefined, s.approvals)(
            'b1', SARA, 'yes', [], { roomId: ROOM, spoken: { turnId: 't1', words: 'yes' } }
        );
        expect((reply.mock.calls[0] as unknown[])[4]).toMatchObject({ saidYes: { kind: 'newJob', title: 'Find flights' }, newJobAsked: { title: 'Find flights' } });
    });

    it.each(['Buy flowers', 'Delete my old emails', 'اشتر ورد'])('starts “%s” only on a tap', async (title) => {
        const s = setup();
        const computer = vi.fn(async () => ({ success: true }));
        Object.assign(s.service, { runComputerToolCall: computer, computerOnCache: new Map([['b1|uuid-sara', { on: true, read: true, retry: null, jobs: { live: [], ended: [] }, at: Date.now() }]]) });
        await s.call('use_computer', { job: title });
        expect(s.memory.askedAloud).toContain('Tap to start.');
        expect(s.memory.pendingNewJob.sayYes).toBeUndefined();
        s.heard();
        expect(await s.say('yes')).toEqual({ again: 'Tap to start.', newJob: { title, ask: true } });
        expect(computer).not.toHaveBeenCalled();
    });

    it('asks about a file job from what the card holds', () => {
        const shown = { file: 'f1', name: 'visa.pdf', bytes: 10, job: 'Fill in the form.', details: '', writes: true, room: ROOM, archive: false };
        const question = fileQuestion(COMPUTER_FILE_JOB_TOOL, shown, false);
        expect(question).toBe("I'll use the file visa.pdf on my computer: Fill in the form. It may change or send things. It uses your computer time. OK?");
    });
});

describe('taking payments on a page, said out loud', () => {
    const APP = { serverId: 's1', connectionId: 'c1', short: 'MyFatoorah', name: 'MyFatoorah', payments: true, enabled: true, working: true };
    const ARGS = { artifact: 'art1', app: 'MyFatoorah', amount: '4.500', currency: 'KWD' };
    function paying(title = 'Join the club') {
        keyApps.list = [{ ...APP }];
        const s = setup();
        const paid = vi.fn(async () => ({ done: true }));
        Object.assign(s.service, { runKeyToolCall: paid, adminApiService: { ...s.admin, readArtifact: async () => ({ artifact: { title } }) } });
        return { ...s, paid };
    }

    it('names the page, the price and the App, and sets it up once on their yes', async () => {
        const s = paying();
        await s.call('take_payments_on_page', ARGS);
        expect(s.memory.askedAloud).toBe('People will pay 4.500 KWD on your Join the club page. OK?');
        expect((s.sent[0][ASK_KEY] as AskField).lines.map((one) => one.label)).toEqual(['Page', 'Price', 'Through']);
        expect(s.paid).not.toHaveBeenCalled();
        s.heard();
        await s.say('yes');
        await s.say('yes');
        expect(s.paid).toHaveBeenCalledTimes(1);
    });

    it('sets up the amount they were asked about, and asks again for a changed one', async () => {
        const s = paying();
        await s.call('take_payments_on_page', ARGS);
        s.heard();
        expect(await s.say('no, make it 6')).toBe('no');
        expect(s.paid).not.toHaveBeenCalled();
        delete s.memory.askedAloud;
        await s.call('take_payments_on_page', { ...ARGS, amount: '6' });
        expect(s.memory.askedAloud).toContain('6 KWD');
        expect(await s.say('yes')).not.toBe('yes');
        expect(s.paid).not.toHaveBeenCalled();
        s.heard();
        expect(await s.say('yes')).toBe('yes');
        expect(await s.say('yes')).toBe('none');
        expect(s.paid).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(s.paid.mock.calls[0])).toContain('"amount":"6"');
        expect(JSON.stringify(s.paid.mock.calls[0])).not.toContain('4.500');
    });

    it('does nothing when the App was switched off or replaced since', async () => {
        for (const change of [{ enabled: false }, { connectionId: 'c2' }]) {
            const s = paying();
            await s.call('take_payments_on_page', ARGS);
            s.heard();
            keyApps.list = [{ ...APP, ...change }];
            await s.say('yes');
            expect(s.paid).not.toHaveBeenCalled();
            expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
        }
    });

    it('names which App takes it only when they have more than one, and what it is for', async () => {
        const s = paying('Pottery class page');
        keyApps.list = [{ ...APP }, { ...APP, serverId: 's2', connectionId: 'c2', short: 'Tap', name: 'Tap' }];
        await s.call('take_payments_on_page', { ...ARGS, description: 'One lesson' });
        expect(s.memory.askedAloud).toBe('People will pay 4.500 KWD on your Pottery class page, through MyFatoorah. It\'s for “One lesson”. OK?');
    });

    it('is not asked out loud when the page has no name to say', async () => {
        const s = paying('');
        await s.call('take_payments_on_page', ARGS);
        expect(s.memory.askedAloud).toBeUndefined();
        expect(s.sent).toHaveLength(1);
    });
});

describe('an Instant App, said out loud', () => {
    const TOOL = { name: 'EXA_SEARCH', toolkit: 'exa', description: 'Search', inputSchema: {}, fromMicros: 10_000, app: 'Exa' };
    function instant(tool = TOOL) {
        const s = setup();
        const listing = { tools: [tool] };
        const instantRun = vi.fn(async () => ({ status: 'unreachable' }));
        const offered = { now: true };
        Object.assign(s.service, { instantFor: async () => (offered.now ? listing : null), adminApiService: { ...s.admin, instantRun } });
        return { ...s, instantRun, offered };
    }

    it('says the price is not known before it runs, and never a figure', async () => {
        const s = instant();
        await s.call('instant_app_exa_search', { query: 'hotels in Muscat' });
        expect(s.memory.askedAloud).toBe("I'll search with Exa for “hotels in Muscat”. It uses your credit, and I won't know the price until it's done. Tap to pay.");
        expect(s.memory.askedAloud).not.toMatch(/\$|10000|0\.01/);
        expect(s.instantRun).not.toHaveBeenCalled();
    });

    it('says once that the price is not known, and capitalises the title and the price label', async () => {
        for (const arabic of [false, true]) {
            const s = instant();
            await s.call('instant_app_exa_search', { query: 'hotels' });
            const card = s.sent[0][ASK_KEY] as AskField;
            expect(card.title).toBe('Exa search');
            expect(card.lines.map((one) => one.label)).toEqual(['Query', 'Price']);
            const own = [...s.orbit.actions.values()][0] as unknown as { arguments: { say: { en: string; ar: string } } };
            const question = arabic ? own.arguments.say.ar : own.arguments.say.en;
            expect(question.match(arabic ? /السعر/g : /price/gi)).toHaveLength(1);
            expect(question).not.toMatch(/Price:|Query:/);
        }
    });

    it('capitalises an action named after its App, and one that is not', async () => {
        const s = instant({ ...TOOL, name: 'GENERATE_IMAGE', app: 'Example Studio' });
        await s.call('instant_app_generate_image', { prompt: 'A poster' });
        expect((s.sent[0][ASK_KEY] as AskField).title).toBe('Example Studio: Generate image');
    });

    it('says what it does with which App, never the names of its inputs', async () => {
        for (const [name, app, en, ar] of [
            ['EXA_SEARCH', 'Exa', 'I\'ll search with Exa for “hotels”.', 'سأبحث باستخدام Exa عن «hotels».'],
            ['GENERATE_IMAGE', 'Example Studio', 'I\'ll make an image with Example Studio: “hotels”.', 'سأصنع صورة باستخدام Example Studio: «hotels».'],
        ]) {
            const s = instant({ ...TOOL, name, app });
            await s.call(`instant_app_${name.toLowerCase()}`, { query: 'hotels' });
            const own = [...s.orbit.actions.values()][0] as unknown as { arguments: { say: { en: string; ar: string } } };
            expect(own.arguments.say.en.startsWith(`${en} `)).toBe(true);
            expect(own.arguments.say.ar.startsWith(`${ar} `)).toBe(true);
        }
    });

    it.each([
        ['EXA_SEARCH_AND_DELETE', 'search and delete'],
        ['EXA_SEARCH_REPLACE', 'search replace'],
        ['EXA_GENERATE_IMAGE_AND_DELETE', 'generate image and delete'],
    ])('says the whole of %s', async (name, whole) => {
        const s = instant({ ...TOOL, name });
        await s.call(`instant_app_${name.toLowerCase()}`, { query: 'hotels' });
        expect(String(s.memory.askedAloud).toLowerCase()).toContain(whole);
    });

    it('keeps the short line for a search of something', async () => {
        const s = instant({ ...TOOL, name: 'EXA_SEARCH_NEWS' });
        await s.call('instant_app_exa_search_news', { query: 'hotels' });
        expect(s.memory.askedAloud).toContain("I'll search with Exa for “hotels”.");
    });

    it('still is not asked out loud for one that reads as moving money', async () => {
        const s = instant({ ...TOOL, name: 'SEND_PAYMENT', app: 'Exa' });
        await s.call('instant_app_send_payment', { query: 'rent' });
        expect(s.memory.askedAloud).toBeUndefined();
        expect((s.sent[0][ASK_KEY] as AskField).sayYes).toBeUndefined();
    });

    it('stays off when the owner switched it off before the yes', async () => {
        const s = instant();
        await s.call('instant_app_exa_search', { query: 'hotels' });
        s.heard();
        s.offered.now = false;
        await s.yesThenTap();
        expect(s.instantRun).not.toHaveBeenCalled();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
    });
});

describe('the computer questions, once they said yes', () => {
    it('lets "try again" carry on only the job they said yes to', async () => {
        const s = setup();
        const computer = vi.fn(async () => ({ success: true }));
        const retry = { id: 'old', title: 'Preview', how: 'error', toldAt: 1 };
        Object.assign(s.service, {
            runComputerToolCall: computer,
            computerOnCache: new Map([['b1|uuid-sara', { on: true, read: true, retry, jobs: { live: [], ended: [] }, at: Date.now() }]]),
            adminApiService: { ...s.admin, computerState: async () => ({ on: true, retry }) },
        });
        noteJobWords('old', 'Preview', 'Render the preview page');
        s.memory.conversationHistory = [{ sender: 'person', message: 'try again', timestamp: Date.now() }];
        await s.call('use_computer', { job: 'Preview', try_again: true });
        expect(computer).not.toHaveBeenCalled();
        expect(s.memory.askedAloud).toBe('I\'ll try the job “Preview” again on my computer. It uses your computer time. OK?');
        s.heard();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'retry', id: 'old', title: 'Preview', details: 'Preview. Render the preview page' } });
        Object.assign(s.memory, { dmSaidYes: { kind: 'retry', id: 'old', title: 'Preview' }, askedAloud: undefined, conversationHistory: [{ sender: 'person', message: 'yes', timestamp: Date.now() }] });
        await (s.service as unknown as { tryAgainNoteFor(bot: string, player: number): Promise<string> }).tryAgainNoteFor('b1', 7);
        expect(s.memory.computerRetry).toEqual({ id: 'old', title: 'Preview' });
        await s.call('use_computer', { job: 'Another thing' });
        expect(computer).not.toHaveBeenCalled();
        await s.call('use_computer', { job: 'Preview', try_again: true });
        expect(computer).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['whose details say to delete', 'old-deletes', 'Delete every draft'],
        ['whose details are not known here', 'old-unknown', undefined],
    ])('takes no yes for "try again" on a job %s', async (_what, id, details) => {
        const s = setup();
        const computer = vi.fn(async () => ({ success: true }));
        const retry = { id, title: 'Preview', how: 'error', toldAt: 1 };
        Object.assign(s.service, {
            runComputerToolCall: computer,
            computerOnCache: new Map([['b1|uuid-sara', { on: true, read: true, retry, jobs: { live: [], ended: [] }, at: Date.now() }]]),
            adminApiService: { ...s.admin, computerState: async () => ({ on: true, retry }) },
        });
        if (details) noteJobWords(id, 'Preview', details);
        s.memory.conversationHistory = [{ sender: 'person', message: 'try again', timestamp: Date.now() }];
        await s.call('use_computer', { job: 'Preview', try_again: true });
        s.heard();
        expect(await s.say('yes')).not.toHaveProperty('computer');
        expect(computer).not.toHaveBeenCalled();
    });

    it('asks "Cancel …?" out loud, and a yes only says where to tap', async () => {
        const s = setup();
        const state = newControlState();
        state.asks.set('cancel|j1', { kind: 'cancel', jobIds: ['j1'], titles: ['Book the hotel'], told: true, answerable: false });
        startControlTurn(state, 'yes', false);
        expect(state.asks.get('cancel|j1')?.answerable).toBe(true);
        s.memory.conversationHistory = [{ sender: 'person', message: 'cancel the hotel', timestamp: Date.now() }];
        Object.assign(s.service, { computerOnCache: new Map() });
        // As in a direct chat: the line goes under the reply, and counts as asked once that reply was delivered
        s.memory.computerConfirmations = new ConfirmationQueue();
        await s.call('cancel_computer_job', { job: 'hotel' });
        expect(s.memory.askedAloud).toBe('I\'ll cancel “Book the hotel”. Its files are kept. Tap Cancel on the job to cancel it.');
        expect(s.memory.askedAloudInstead).toContain('Cancel “Book the hotel”?');
        s.heard();
        expect(await s.say('yes')).toEqual({ again: 'Tap Cancel on the job to cancel it.' });
        expect(s.admin.controlComputerJobs.mock.calls.map((call) => call[2].action)).not.toContain('cancel');
    });
});

describe('stopping and cancelling a job, said out loud', () => {
    const VISA = { id: 'j1', title: 'Visa form', status: 'running' };
    /** In a direct chat in a call, one job, the line under the reply delivered. */
    function asking(said: string, job: Record<string, unknown> = VISA) {
        const s = setup();
        const live = { ...job };
        s.admin.controlComputerJobs.mockImplementation(async (_bot: string, _user: string, ask: { action: string }) => ({ ok: true, view: { job: ask.action === 'list' ? { ...live } : null, queued: [] }, stopped: 1, left: [] }) as never);
        s.memory.conversationHistory = [{ sender: 'person', message: said, timestamp: Date.now() }];
        s.memory.computerConfirmations = new ConfirmationQueue();
        const acted = () => s.admin.controlComputerJobs.mock.calls.map((call) => call[2].action).filter((action) => action !== 'list');
        /** The question reached them, and they answered it. */
        const delivered = async () => {
            s.memory.computerConfirmations.tell();
            await s.memory.computerConfirmations.deliver('$reply');
            s.heard();
        };
        /** The turn their yes started, as AIService sets it up, with the model calling the tool again. */
        const carryOut = async (tool: string) => {
            startControlTurn(s.memory.computerControls, 'yes', false, true);
            Object.assign(s.memory, { dmSaidYes: { kind: 'control' }, askedAloud: undefined, computerConfirmations: new ConfirmationQueue() });
            await s.call(tool, {});
        };
        return { ...s, live, acted, delivered, carryOut };
    }

    it.each([
        ['stop_computer', 'stop everything', 'stop'],
        ['cancel_computer_job', 'i think you should stop the visa job', 'cancel'],
        ['stop_computer', 'stop the visa job', 'stop'],
        ['cancel_computer_job', 'مهمة الفيزا وقفها', 'cancel'],
    ])('%s for “%s” takes a spoken yes, never a tap', async (tool, said, action) => {
        const s = asking(said);
        await s.call(tool, {});
        expect(s.memory.askedAloud).not.toMatch(/Tap |اضغط/);
        expect(s.acted()).toEqual([]);
        await s.delivered();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'control' } });
        await s.carryOut(tool);
        expect(s.acted()).toEqual([action]);
    });

    it.each([
        ['a job that has started', VISA],
        ['a paused job', { ...VISA, status: 'queued', queuedFor: 'paused' }],
    ])('cancelling %s takes a tap: it cannot be carried on', async (_what, job) => {
        const s = asking('cancel the visa job', job);
        await s.call('cancel_computer_job', {});
        expect(s.memory.askedAloud).toMatch(/Tap Cancel on the job to cancel it\.$/);
        await s.delivered();
        expect(await s.say('yes')).toEqual({ again: 'Tap Cancel on the job to cancel it.' });
        // Nor does a yes to a later question answer this one
        await s.carryOut('cancel_computer_job');
        expect(s.acted()).toEqual([]);
    });

    it('takes a spoken yes to cancelling a job that never started, and asks for a tap once it has', async () => {
        const queued = { ...VISA, status: 'queued', queuedFor: 'brick' };
        const s = asking('cancel the visa job', queued);
        await s.call('cancel_computer_job', {});
        expect(s.memory.askedAloud).toBe('I\'ll cancel “Visa form”. It hasn\'t started. OK?');
        await s.delivered();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'control' } });
        Object.assign(s.live, { status: 'running' });
        await s.carryOut('cancel_computer_job');
        expect(s.acted()).toEqual([]);
        expect(s.memory.askedAloud).toMatch(/Tap Cancel on the job to cancel it\.$/);
    });
});
