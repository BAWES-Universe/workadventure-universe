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
import { newControlState, startControlTurn } from '../../ai/ComputerControlTools';
import { ConfirmationQueue } from '../../ai/ComputerTools';
import { rememberingAsks, sayingCallReplies } from '../../server/CallReplies';
import { PRIVATE_WORDS_KEY, privateWordsStore, stillShowsLine } from '../PrivateWords';

vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));
const keyApps = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock('../KeyApps', async (original) => ({ ...(await original<Record<string, unknown>>()), loadKeyAppList: async () => ({ apps: keyApps.list, services: [] }) }));

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };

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
    let items = [{ id: 'i1', kind: 'reminder', words: 'Call Ali', state: 'on' }];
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
    /** A look for words to take out, this much later. */
    const later = async (ms: number) => {
        clock.now += ms;
        await approvals['words']!.sweep();
        await flush();
    };
    return { service, approvals, orbit, sent, said, chat, redacted, left, shared, flush, later, clock, memory, forget, changed, admin, call, heard, say, setItems: (next: typeof items) => (items = next) };
}

const CANCEL = ['change_task', { id: 'i1', action: 'cancel' }] as const;
const CANCEL_QUESTION = 'I\'ll cancel the reminder “Call Ali” for good. Shall I go ahead?';

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('cancelling a kept thing, said out loud', () => {
    it('waits on a card that names it, and a plain yes cancels it once', async () => {
        const s = setup();
        await s.call(...CANCEL);
        expect(s.memory.askedAloud).toBe(CANCEL_QUESTION);
        expect(s.changed).not.toHaveBeenCalled();
        expect(s.sent[0][ASK_KEY] as AskField).toMatchObject({ title: 'Cancel a reminder', sayYes: true, lines: [{ label: 'Reminder', text: 'Call Ali' }] });
        s.heard();
        expect(await s.say('yes')).toBe('yes');
        expect(await s.say('yes')).toBe('none');
        expect(s.changed).toHaveBeenCalledTimes(1);
        expect(s.changed.mock.calls[0]).toEqual(['change_task', { id: 'i1', action: 'cancel' }, expect.anything()]);
    });

    it('does nothing when it changed since it was asked', async () => {
        const s = setup();
        await s.call(...CANCEL);
        s.heard();
        s.setItems([{ id: 'i1', kind: 'reminder', words: 'Call the bank', state: 'on' }]);
        await s.say('yes');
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

describe('forgetting, said out loud', () => {
    it('names what would go, and forgets exactly that on their yes', async () => {
        const s = setup();
        await s.call('forget_memory', { about: 'tea' });
        expect(s.memory.askedAloud).toBe("I'll forget this for good: that you like tea. Shall I go ahead?");
        expect(s.forget).not.toHaveBeenCalled();
        s.heard();
        await s.say('yes');
        expect(s.forget).toHaveBeenCalledTimes(1);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'succeeded' }]);
    });

    it('forgets nothing when what is remembered changed, or the chat is no longer theirs', async () => {
        for (const change of [(m: Record<string, any>) => (m.personalInfo.preferences = []), (m: Record<string, any>) => (m.userUuid = 'uuid-omar')]) {
            const s = setup();
            await s.call('forget_memory', { about: 'tea' });
            s.heard();
            change(s.memory);
            await s.say('yes');
            expect(s.forget).not.toHaveBeenCalled();
        }
    });
});

describe('a remembered fact, said and drawn', () => {
    it('has one colon in the question, and its name as the card line label', async () => {
        const s = setup();
        s.memory.personalInfo = { preferences: [], facts: new Map([['home_address', 'Salmiya, block 4']]) };
        await s.call('forget_memory', { about: 'home address' });
        expect(s.memory.askedAloud).toBe("I'll forget this for good: home address, Salmiya, block 4. Shall I go ahead?");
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
        await s.say('yes');
        expect(s.forget).toHaveBeenCalledTimes(1);
        expect(drawn(s.sent.at(-1)!)).not.toContain('tea');
        expect(drawn(s.sent.at(-1)!)).toContain('1 thing I remember about you');
        expect(s.memory.askedPrivate).toBe("I'll forget this for good: that you like tea. Shall I go ahead?");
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
        await s.say('yes');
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
    const QUESTION = "I'll forget this for good: that you like tea. Shall I go ahead?";
    const asked = async (options: Parameters<typeof setup>[0] = {}) => {
        const s = setup(options);
        await s.call('forget_memory', { about: 'tea' });
        return s;
    };
    const readable = (s: ReturnType<typeof setup>) => JSON.stringify(s.left());
    const drawnNow = (s: ReturnType<typeof setup>) => ((s.left().at(-1)!['m.new_content'] ?? s.left().at(-1)!)[ASK_KEY] as AskField);

    it('redacts them once answered yes, and the notice stays and says it was done', async () => {
        const s = await asked();
        s.heard();
        await s.say('yes');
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
        const s = setup();
        await s.call(...CANCEL);
        s.heard();
        s.orbit.down = true;
        expect(await s.say('yes')).toEqual({ again: "I couldn't record your yes, so nothing was done. Tap the card in a moment." });
        expect(s.changed).not.toHaveBeenCalled();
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
    it('is carried on only after their yes to a question that names it', async () => {
        const s = setup();
        await s.call('resume_computer_job', { job: 'hotel' });
        expect(s.memory.askedAloud).toBe('I\'ll carry on the job “Book the hotel” on my computer. It uses your computer time. Shall I go ahead?');
        expect((s.sent[0][ASK_KEY] as AskField).lines).toEqual([{ label: 'Job', text: 'Book the hotel' }, { text: 'Uses your computer time' }]);
        expect(s.admin.controlComputerJobs.mock.calls.filter(([, , ask]) => ask.action !== 'list')).toHaveLength(0);
        s.heard();
        await s.say('yes');
        const acted = s.admin.controlComputerJobs.mock.calls.filter(([, , ask]) => ask.action !== 'list');
        expect(acted).toHaveLength(1);
        expect(acted[0][2]).toMatchObject({ action: 'resume', jobId: 'j1' });
    });

    it('asks "start a new job" out loud, and the yes goes to the turn that starts it', async () => {
        const s = setup();
        const computer = vi.fn(async () => ({ success: true }));
        Object.assign(s.service, { runComputerToolCall: computer, computerOnCache: new Map([['b1|uuid-sara', { on: true, read: true, retry: null, jobs: { live: [], ended: [] }, at: Date.now() }]]) });
        await s.call('use_computer', { job: 'Find flights' });
        expect(computer).not.toHaveBeenCalled();
        expect(s.memory.askedAloud).toBe("I'll start a new job on my computer: Find flights. It uses your computer time. Shall I go ahead?");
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

    it('asks about a file job from what the card holds', () => {
        const shown = { file: 'f1', name: 'visa.pdf', bytes: 10, job: 'Fill in the form.', details: '', writes: true, room: ROOM, archive: false };
        const question = fileQuestion(COMPUTER_FILE_JOB_TOOL, shown, false);
        expect(question).toBe("I'll use the file visa.pdf on my computer: Fill in the form. It may change or send things. It uses your computer time. Shall I go ahead?");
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
        expect(s.memory.askedAloud).toBe('I\'ll set up the page “Join the club” to take 4.500 KWD through MyFatoorah. Shall I go ahead?');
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
        expect(s.memory.askedAloud).toContain('not known before it runs');
        expect(s.memory.askedAloud).toContain('hotels in Muscat');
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
            expect(question).toContain(arabic ? 'السعر: غير معروف قبل التشغيل' : 'Price: not known before it runs');
            expect(question).not.toMatch(arabic ? /السعر غير معروف/ : /price isn't known/i);
        }
    });

    it('capitalises an action named after its App, and one that is not', async () => {
        const s = instant({ ...TOOL, name: 'GENERATE_IMAGE', app: 'Example Studio' });
        await s.call('instant_app_generate_image', { prompt: 'A poster' });
        expect((s.sent[0][ASK_KEY] as AskField).title).toBe('Example Studio: Generate image');
    });

    it('words the question as other App questions, "<action> in <App>", with one colon before it', async () => {
        for (const [name, app, said] of [
            ['EXA_SEARCH', 'Exa', 'Search in Exa'],
            ['GENERATE_IMAGE', 'Example Studio', 'Generate image in Example Studio'],
        ]) {
            const s = instant({ ...TOOL, name, app });
            await s.call(`instant_app_${name.toLowerCase()}`, { query: 'hotels' });
            const own = [...s.orbit.actions.values()][0] as unknown as { arguments: { say: { en: string; ar: string } } };
            expect(own.arguments.say.en.startsWith(`I'll do this: ${said}. `)).toBe(true);
            expect(own.arguments.say.ar.startsWith(`سأنفّذ هذا: ${said.replace(' in ', ' في ')}. `)).toBe(true);
        }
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
        await s.say('yes');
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
        s.memory.conversationHistory = [{ sender: 'person', message: 'try again', timestamp: Date.now() }];
        await s.call('use_computer', { job: 'Preview', try_again: true });
        expect(computer).not.toHaveBeenCalled();
        expect(s.memory.askedAloud).toBe('I\'ll try the job “Preview” again on my computer. It uses your computer time. Shall I go ahead?');
        s.heard();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'retry', id: 'old', title: 'Preview' } });
        Object.assign(s.memory, { dmSaidYes: { kind: 'retry', id: 'old', title: 'Preview' }, askedAloud: undefined, conversationHistory: [{ sender: 'person', message: 'yes', timestamp: Date.now() }] });
        await (s.service as unknown as { tryAgainNoteFor(bot: string, player: number): Promise<string> }).tryAgainNoteFor('b1', 7);
        expect(s.memory.computerRetry).toEqual({ id: 'old', title: 'Preview' });
        await s.call('use_computer', { job: 'Another thing' });
        expect(computer).not.toHaveBeenCalled();
        await s.call('use_computer', { job: 'Preview', try_again: true });
        expect(computer).toHaveBeenCalledTimes(1);
    });

    it('asks "Cancel …?" out loud, and their yes makes it answerable', async () => {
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
        expect(s.memory.askedAloud).toBe('Cancel “Book the hotel”? Its files are kept, and the time it used is on its receipt. To come back to it later, I can pause it instead.');
        s.heard();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'control' } });
    });
});
