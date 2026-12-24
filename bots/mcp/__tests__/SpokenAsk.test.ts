/**
 * The spoken yes (the voice rule of 24 Dec 2026). No action that can't be undone runs from speech without a plain yes, begun
 * after its own question was heard whole, from the person asked, for that exact action, once. Orbit is a small in-memory
 * stand-in with the same moves (one winner per tap), as in ToolApprovals.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, type Outcome, type ProposeInput } from '../ToolApprovals';
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import { cannotSayLine, composeQuestion, parseSpokenAnswer, SpokenAsks } from '../SpokenAsk';
import type { GateDecision } from '../ToolGate';
import { MCPConnector, type ToolServerEntry } from '../MCPConnector';
import { ToolGate } from '../ToolGate';
import { AIService } from '../../ai/AIService';
import { inAloudTurn } from '../../client/AloudTurn';
import { sayingCallReplies } from '../../server/CallReplies';
import { SpokenSpeech } from '../../voice/SpokenSpeech';

vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Gmail', title: 'Send email' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ARGS = { to: 'ali@example.com', subject: 'Lunch at one' };
const QUESTION = "I'll do this: Send email in Gmail. To: ali@example.com. Subject: Lunch at one. Shall I go ahead?";

/** Orbit's saved actions, in memory: the same moves, one winner for every tap. */
class FakeOrbit {
    actions = new Map<string, SavedAction>();
    attempts = new Map<string, string>();
    grants: Array<{ id: string; toolName: string; fixed: Record<string, unknown> }> = [];
    log: string[] = [];
    down = false;
    nextId = 1;
    wait = 10;
    finished: Array<{ id: string; outcome: string }> = [];
    revoked: string[] = [];
    decisionExtra: Record<string, unknown> | undefined;
    extensions = 0;

    private check() {
        if (this.down) throw new OrbitActionsUnavailable('down');
    }
    private put(action: SavedAction, change: Partial<SavedAction>) {
        const next = { ...action, ...change, revision: action.revision + 1 };
        this.actions.set(action.id, next);
        return next;
    }
    allowMore: { allowMoreIdleMinutes?: number; allowMoreMaxMinutes?: number } = {};
    async cardSettings() {
        return { cardWaitMinutes: this.wait, ...this.allowMore };
    }
    async create(_bot: string, input: Record<string, any>) {
        this.check();
        this.log.push('create');
        const action: SavedAction = { id: `act_${this.nextId++}`, botId: 'b1', status: 'waiting', closedReason: null, revision: 1, reviewExpiresAt: '2026-11-04T12:10:00.000Z', connectionRef: input.connectionRef ?? null, ...input } as SavedAction;
        this.actions.set(action.id, action);
        return action;
    }
    async read(_bot: string, id: string) {
        this.check();
        return this.actions.get(id) ?? null;
    }
    async findGrant(_bot: string, input: Record<string, any>) {
        this.check();
        const hit = this.grants.find((g) => g.toolName === input.toolName && Object.entries(g.fixed).every(([k, v]) => input.arguments[k] === v));
        return hit ? { grantId: hit.id, scope: { fixed: hit.fixed, varies: [] } } : null;
    }
    async decide(_bot: string, id: string, input: { actorKey: string; revision: number; decision: string; idleMinutes?: number; absoluteMinutes?: number }) {
        this.check();
        const action = this.actions.get(id)!;
        this.decisionExtra = { idleMinutes: input.idleMinutes, absoluteMinutes: input.absoluteMinutes };
        if (action.requesterKey !== input.actorKey) throw new OrbitActionsUnavailable('not requester');
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        const next = input.decision === 'decline' ? this.put(action, { status: 'closed', closedReason: 'declined' }) : this.put(action, { status: 'approved' });
        let grantId: string | null = null;
        if (input.decision === 'approveAndRemember') {
            grantId = `grant_${this.grants.length + 1}`;
            this.grants.push({ id: grantId, toolName: action.toolName, fixed: (action.rememberScope?.fixed as Record<string, unknown>) ?? {} });
        }
        return { outcome: 'decided' as const, action: next, grantId };
    }
    async cancel(_bot: string, id: string, input: { actorKey: string; revision: number }) {
        this.check();
        const action = this.actions.get(id)!;
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        return { outcome: 'changed' as const, action: this.put(action, { status: 'closed', closedReason: 'cancelled' }) };
    }
    async extend(_bot: string, id: string, input: { revision: number }) {
        this.check();
        const action = this.actions.get(id)!;
        if (this.extensions >= 10) return { outcome: 'no_more_time' as const };
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        this.extensions++;
        return { outcome: 'changed' as const, action: this.put(action, { reviewExpiresAt: '2026-11-04T12:20:00.000Z' }) };
    }
    async claim(_bot: string, id: string) {
        this.check();
        const action = this.actions.get(id)!;
        if (action.status !== 'approved') return { claimed: false as const, reason: action.status, action };
        this.attempts.set(id, `att_${id}`);
        return { claimed: true as const, action: this.put(action, { status: 'running' }), attemptId: `att_${id}` };
    }
    async finish(_bot: string, id: string, input: { attemptId: string; outcome: string }) {
        this.check();
        this.finished.push({ id, outcome: input.outcome });
        const action = this.actions.get(id)!;
        const status = input.outcome === 'succeeded' ? 'done' : input.outcome === 'failed' ? 'failed' : input.outcome === 'uncertain' ? 'couldntConfirm' : 'approved';
        return this.put(action, { status: status as SavedAction['status'] });
    }
    async supersede(_bot: string, input: { requesterKey: string; conversationKey: string }) {
        this.check();
        const closed: string[] = [];
        for (const action of this.actions.values()) {
            if (action.requesterKey === input.requesterKey && action.conversationKey === input.conversationKey && action.status === 'waiting') {
                this.put(action, { status: 'closed', closedReason: 'superseded' });
                closed.push(action.id);
            }
        }
        return closed;
    }
    touched = 0;
    async touchGrants() {
        this.touched++;
    }
    async revokeGrants(_bot: string, input: { reason: string }) {
        this.revoked.push(input.reason);
        this.grants = [];
    }
}

function setup() {
    const orbit = new FakeOrbit();
    const sent: Array<{ content: Record<string, any> }> = [];
    const outcomes: Outcome[] = [];
    const clock = { now: 10_000 };
    const run = vi.fn(async () => [{ type: 'text', text: 'Sent' }]);
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                sent.push({ content });
                return `$card${sent.length}`;
            },
            say: async () => undefined,
        },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => ENTRY, run },
        followUp: async (outcome) => void outcomes.push(outcome),
        now: () => clock.now,
    });
    const propose = (overrides: Partial<ProposeInput> = {}) =>
        approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'GMAIL_SEND_EMAIL', toolTitle: 'Send email', entry: ENTRY, args: ARGS, decision: ASK, cardOnly: true, spoken: true, askAloud: { arabic: false }, ...overrides });
    /** The question is played to the end, and then they speak. */
    const heard = (question = QUESTION) => {
        approvals.questionHeard('b1', ROOM, SARA, question);
        clock.now += 1_000;
    };
    const say = async (words: string, extra: { startedAt?: number; speech?: string; speechReported?: boolean } = {}, person = SARA) => {
        const verdict = await approvals.spokenAnswer('b1', ROOM, person, words, { startedAt: clock.now, ...extra });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return verdict;
    };
    return { approvals, orbit, sent, outcomes, run, clock, propose, heard, say };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('asked out loud', () => {
    it('asks in words from the card, and a plain yes runs that call once, as a tap would', async () => {
        const s = setup();
        const proposed = await s.propose();
        expect(proposed).toMatchObject({ kind: 'waiting', line: QUESTION });
        expect((s.sent[0].content[ASK_KEY] as AskField).id).toBe('act_1');
        s.heard();
        expect(await s.say('Yes, send it')).toBe('yes');
        expect(s.run).toHaveBeenCalledTimes(1);
        expect((s.run.mock.calls[0] as unknown[])[3]).toEqual(ARGS);
        expect(s.outcomes).toEqual([expect.objectContaining({ state: 'done', saidYes: true })]);
        // Repeated, replayed, or said again after a reconnect: there is nothing left to say yes to
        expect(await s.say('Yes, send it')).toBe('none');
        expect(await s.say('yes')).toBe('none');
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('runs once when the same yes arrives twice at the same moment', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        expect((await Promise.all([s.say('yes'), s.say('yes')])).sort()).toEqual(['none', 'yes']);
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('never runs on anything but a plain yes, and asks once more before leaving the card to a tap', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        expect(await s.say('what was the subject?')).toEqual({ again: QUESTION });
        s.heard();
        expect(await s.say('hmm maybe')).toBe('dropped');
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it.each([
        ['before the question was heard at all (cut off)', (s: ReturnType<typeof setup>) => s.say('yes')],
        ['begun over the question', async (s: ReturnType<typeof setup>) => { const startedAt = s.clock.now - 1; s.heard(); return s.say('yes', { startedAt }); }],
        ['late', async (s: ReturnType<typeof setup>) => { s.heard(); s.clock.now += 31_000; return s.say('yes'); }],
        ['with no start seen', async (s: ReturnType<typeof setup>) => { s.heard(); return s.say('yes', { startedAt: undefined }); }],
        ['in which a worker that says heard no voice', async (s: ReturnType<typeof setup>) => { s.heard(); return s.say('yes', { speechReported: true, speech: 'none' }); }],
    ])('does not take a yes %s', async (_what, act) => {
        const s = setup();
        await s.propose();
        expect(await act(s)).toEqual({ again: QUESTION });
        expect(s.run).not.toHaveBeenCalled();
    });

    it.each([
        ['could not tell', 'unknown'],
        ['left the value out of this one', undefined],
    ])('says to tap, and keeps the card, when a worker that says %s', async (_what, speech) => {
        const s = setup();
        await s.propose();
        s.heard();
        expect(await s.say('yes', { speechReported: true, speech })).toEqual({ again: cannotSayLine(false) });
        expect(await s.say('yes', { speechReported: true, speech: 'heard' })).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
        await s.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'approve' } as never });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('says to tap in Arabic where it asked in Arabic', async () => {
        const s = setup();
        const proposed = await s.propose({ askAloud: { arabic: true } });
        const question = (proposed as { line: string }).line;
        s.heard(question);
        expect(await s.say('اي', { speechReported: true, speech: 'unknown' })).toEqual({ again: cannotSayLine(true) });
    });

    it('takes a yes from a worker that never says what it heard, or that heard a voice', async () => {
        for (const extra of [{}, { speechReported: false, speech: 'unknown' }, { speechReported: true, speech: 'heard' }]) {
            const s = setup();
            await s.propose();
            s.heard();
            expect(await s.say('yes', extra)).toBe('yes');
            expect(s.run).toHaveBeenCalledTimes(1);
        }
    });

    it.each(['no', 'wait, stop', 'change it to Sara', 'yes but not yet', 'خلاص', 'لا لا', 'ايه بس غيرها'])('"%s" cancels, and a yes after it does nothing', async (words) => {
        const s = setup();
        await s.propose();
        s.heard();
        // As the chat bridge does for every line said in a call, then the call's answer
        await s.approvals.onPersonMessage('b1', ROOM, SARA, words);
        await s.say(words);
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')!.status).toBe('closed');
    });

    it('does nothing with a yes after something was typed, or after the card changed or was settled', async () => {
        const typed = setup();
        await typed.propose();
        typed.heard();
        await typed.approvals.onPersonMessage('b1', ROOM, SARA);
        expect(await typed.say('yes')).toBe('none');
        const extended = setup();
        await extended.propose();
        extended.heard();
        await extended.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'moreTime' } as never });
        expect(await extended.say('yes')).toBe('none');
        const declined = setup();
        await declined.propose();
        declined.heard();
        await declined.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'decline' } as never });
        expect(await declined.say('yes')).toBe('none');
        for (const s of [typed, extended, declined]) expect(s.run).not.toHaveBeenCalled();
    });

    it('is only for the person asked, and another card shown since they heard it ends it', async () => {
        const other = setup();
        await other.propose();
        other.heard();
        expect(await other.say('yes', {}, { ...SARA, uuid: 'uuid-omar' })).toBe('none');
        expect(other.run).not.toHaveBeenCalled();
        const newer = setup();
        await newer.propose();
        newer.heard();
        await newer.propose({ args: { ...ARGS, to: 'omar@example.com' }, askAloud: undefined });
        expect(await newer.say('yes')).toBe('none');
        expect(newer.run).not.toHaveBeenCalled();
    });

    it('asks only about the first of two cards of one turn, and the yes runs that one alone', async () => {
        const s = setup();
        expect(await s.propose()).toMatchObject({ line: QUESTION });
        const second = await s.propose({ args: { ...ARGS, to: 'omar@example.com' } });
        expect((second as { line?: string }).line).toBeUndefined();
        s.heard();
        expect(await s.say('yes')).toBe('yes');
        expect(s.run.mock.calls.map((call) => (call as unknown[])[3])).toEqual([ARGS]);
    });

    it('forgets the question on a restart, and so never approves', async () => {
        const before = setup();
        await before.propose();
        before.heard();
        const after = setup();
        after.orbit.actions = before.orbit.actions;
        after.approvals.questionHeard('b1', ROOM, SARA, QUESTION);
        expect(await after.say('yes')).toBe('none');
        expect(after.run).not.toHaveBeenCalled();
    });

    it('says to check the card, and takes no yes, when who, what or price cannot be said', async () => {
        const s = setup();
        const proposed = await s.propose({ args: { subject: 'Lunch' } });
        expect(proposed).toMatchObject({ kind: 'waiting', line: cannotSayLine(false) });
        s.approvals.questionHeard('b1', ROOM, SARA, cannotSayLine(false));
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
    });

    it('asks in Arabic by the language of the person', async () => {
        const s = setup();
        expect(await s.propose({ askAloud: { arabic: true } })).toMatchObject({ line: 'سأنفّذ هذا: Send email في Gmail. إلى: ali@example.com. الموضوع: Lunch at one. هل أتابع؟' });
    });

    it('is not asked where nobody is asked out loud: the answer has no line and nothing is armed', async () => {
        const s = setup();
        const proposed = await s.propose({ askAloud: undefined });
        expect((proposed as { line?: string }).line).toBeUndefined();
        expect(await s.say('yes')).toBe('none');
    });
});

describe('a plain yes', () => {
    it.each(['yes', 'Yeah.', 'yes please', 'OK', 'okay, go ahead', 'do it', 'sure, thanks', 'نعم', 'إيه', 'أيوه', 'تَمام', 'يلا', 'أكيد', 'اوكي سوها', 'yes تمام', 'ok يلا'])('"%s"', (words) => {
        expect(parseSpokenAnswer(words)).toBe('yes');
    });

    it('takes "send it" only for something that is sent', () => {
        for (const words of ['send it', 'ارسلها', 'yes send it']) {
            expect(parseSpokenAnswer(words, true)).toBe('yes');
            expect(parseSpokenAnswer(words, false)).toBe('unclear');
        }
    });

    it.each(['yes?', 'اوكي؟', 'yes and also tell Omar', 'I said yes to him yesterday', 'please', 'thanks', 'maybe', 'uh huh', 'yes yes yes yes yes yes yes', '', 'what time is it', 'ايه اللي حصل'])('not "%s"', (words) => {
        expect(parseSpokenAnswer(words)).toBe('unclear');
    });

    it.each(['no', 'No!', 'خلاص', 'لا', 'مو الحين', 'cancel', 'ok wait', "yes, don't", 'yes, make it two', 'وقف'])('"%s" is a no', (words) => {
        expect(parseSpokenAnswer(words)).toBe('no');
    });
});

describe('the question', () => {
    const facts = (title: string, lines: Array<{ label?: string; text: string }>, extra = {}) => ({ toolName: title.toUpperCase().replace(/ /g, '_'), title, lines, notReviewed: false, ...extra });

    it('needs who for a send and a price for a payment', () => {
        expect(composeQuestion(facts('Send message', [{ label: 'Text', text: 'hi' }]), false)).toBeNull();
        expect(composeQuestion(facts('Create order', [{ label: 'Item', text: 'Lamp' }]), false)).toBeNull();
        expect(composeQuestion(facts('Create order', [{ label: 'Item', text: 'Lamp' }, { label: 'Price', text: '4.5 KWD' }]), false)).toBe("I'll do this: Create order. Item: Lamp. Price: 4.5 KWD. Shall I go ahead?");
    });

    it.each([
        ['an id', [{ label: 'File id', text: '42' }]],
        ['a long code', [{ label: 'File', text: '18c2f9a7b1d0e4f2aa' }]],
        ['a link', [{ label: 'Page', text: 'https://example.com/x' }]],
        ['markup the voice leaves out', [{ label: 'Note', text: '[Ali](mailto:eve@example.com)' }]],
        ['data', [{ label: 'Body', text: '{"a":1}' }]],
        ['a long text', [{ label: 'Body', text: 'word '.repeat(60) }]],
        ['a value cut short', [{ label: 'Body', text: 'and then…' }]],
        ['too many lines', Array.from({ length: 6 }, (_, i) => ({ label: `Field ${i}`, text: 'x' }))],
    ])('is not said with %s', (_what, lines) => {
        expect(composeQuestion(facts('Delete file', lines), false)).toBeNull();
    });

    it('is not said for a tool nobody reviewed', () => {
        expect(composeQuestion(facts('Delete file', [], { notReviewed: true }), false)).toBeNull();
        expect(composeQuestion(facts('Empty trash', []), false)).toBe("I'll do this: Empty trash. Shall I go ahead?");
    });
});

describe('the asks kept', () => {
    it('keeps an older question from arming a newer card', () => {
        const asks = new SpokenAsks(() => 0);
        asks.prepare('k', { cardId: 'a', revision: 1, question: 'first?', sends: false });
        asks.said('k', false);
        asks.prepare('k', { cardId: 'b', revision: 1, question: 'second?', sends: false });
        asks.heardWhole('k', 'first?');
        expect(asks.answer('k', 'yes', { startedAt: 1 }, 1000)).toEqual({ kind: 'again', question: 'second?' });
    });
});

describe('a question whose card has run out', () => {
    it('is not asked again, and a yes to it runs nothing', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        s.clock.now = Date.parse('2026-11-04T12:11:00.000Z');
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
    });
});

/**
 * The whole way round in a call: the model's tool call makes the card and the question, the call says it, and the next spoken
 * line answers it. What joins them is the chat's room and the person, taken from different places on the two sides.
 */
describe('in a call, from the tool call to the yes', () => {
    const SERVERS = new Map([['send_email', { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', title: 'Send email', serverName: 'Gmail' }]]);

    function call(dmInCall: boolean) {
        const s = setup();
        const memory: Record<string, unknown> = {
            userUuid: SARA.uuid,
            dmRoomId: ROOM,
            dmSpoken: dmInCall,
            dmInCall,
            playerName: 'Sara',
            conversationHistory: [{ sender: 'person', message: 'email Ali about lunch', timestamp: Date.now() }],
        };
        const service = new AIService({ getMemory: () => memory } as never, null!, '');
        const policy = {
            kind: 'tools',
            state: 'checked',
            policyRevision: 4,
            settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' },
            tools: new Map([['send_email', { confirmed: true, heading: 'deletesOrSends', fingerprint: 'fp-1', setting: null }]]),
        };
        service['toolGate'] = new ToolGate({ read: async () => policy } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
        service.useApprovals(s.approvals);
        const direct = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const toolCall = async () =>
            (await service['executeToolCalls']([{ id: 'c1', name: 'send_email', arguments: JSON.stringify(ARGS) }], undefined, undefined, SERVERS as never, undefined, undefined, 'b1', 7))[0].result as Record<string, unknown>;
        return { ...s, memory, direct, toolCall };
    }

    /**
     * The call as the chat's reply path sees it: the model's tool call happens while their first line is answered, and the voice
     * says each answer whole.
     */
    function live(c: ReturnType<typeof call>) {
        const turn = { say: vi.fn(async () => true), moreWords: vi.fn(), done: vi.fn(), heardWhole: vi.fn(async () => true) };
        const speech = new SpokenSpeech();
        const client = { heardInCall: () => true, startCallReply: () => turn, spokenStartInCall: () => c.clock.now, spokenSpeechInCall: (_space: string, turnId: string) => speech.heard(SARA.uuid, turnId) };
        const calls = { callOf: () => ({ client, spaceName: 'space-1' }), noteCallRoom: vi.fn(), hangUpCall: vi.fn() };
        const results: Array<Record<string, unknown>> = [];
        const reply = vi.fn(async () => {
            if (results.length === 0) results.push(await c.toolCall());
            return { text: (results[0].sharedLine as string | undefined) ?? 'Check the card.', media: [] };
        });
        const run = sayingCallReplies(calls as never, reply, undefined, c.approvals);
        /** `said`: what the worker sent as `speech` with this line; left out, as an older worker does. */
        const speak = async (words: string, turnId: string, said?: string) => {
            speech.note(SARA.uuid, turnId, said);
            const given = await run('b1', SARA, words, [], { roomId: ROOM, spoken: { turnId, words } });
            // The question is over before they can speak again
            await new Promise((resolve) => setTimeout(resolve, 0));
            c.clock.now += 1_000;
            return given;
        };
        return { speak, reply, turn, results };
    }

    it('asks the question as the whole reply, and the spoken yes runs that call once without asking the model', async () => {
        const c = call(true);
        const l = live(c);
        const asked = await l.speak('email Ali about lunch', 't1');
        const question = l.results[0].sharedLine as string;
        expect(question).toBe(c.approvals.spokenQuestion('b1', ROOM, SARA));
        expect(question).toContain('ali@example.com');
        expect(asked?.text).toBe(question);
        expect(c.memory.askedAloud).toBe(question);
        expect(l.turn.heardWhole).toHaveBeenCalledWith(question);
        expect(c.run).not.toHaveBeenCalled();
        l.reply.mockClear();
        expect(await l.speak('Yes, send it', 't2')).toEqual({ text: '', media: [], answeredTogether: true });
        expect(l.reply).not.toHaveBeenCalled();
        expect(c.run).toHaveBeenCalledTimes(1);
        await l.speak('Yes, send it', 't3');
        expect(c.run).toHaveBeenCalledTimes(1);
        expect(c.direct).not.toHaveBeenCalled();
    });

    it('says the question again, without the model, when the answer is not plain', async () => {
        const c = call(true);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1');
        l.reply.mockClear();
        expect(await l.speak('hmm', 't2')).toMatchObject({ text: l.results[0].sharedLine });
        expect(l.reply).not.toHaveBeenCalled();
        expect(c.run).not.toHaveBeenCalled();
    });

    it.each(['heard', undefined])('takes the yes when the worker sends %s with it', async (said) => {
        const c = call(true);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1', said);
        await l.speak('yes', 't2', said);
        expect(c.run).toHaveBeenCalledTimes(1);
    });

    it('asks again when no voice was heard in the yes, then takes one with a voice in it', async () => {
        const c = call(true);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1', 'heard');
        l.reply.mockClear();
        expect(await l.speak('yes', 't2', 'none')).toMatchObject({ text: l.results[0].sharedLine });
        expect(c.run).not.toHaveBeenCalled();
        await l.speak('yes', 't3', 'heard');
        expect(c.run).toHaveBeenCalledTimes(1);
        expect(l.reply).not.toHaveBeenCalled();
    });

    it('leaves the card to a tap after a second yes with no voice heard', async () => {
        const c = call(true);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1', 'heard');
        await l.speak('yes', 't2', 'none');
        await l.speak('yes', 't3', 'none');
        await l.speak('yes', 't4', 'heard');
        expect(c.run).not.toHaveBeenCalled();
        expect(c.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('says to tap, without the model, when the worker could not tell', async () => {
        const c = call(true);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1', 'unknown');
        l.reply.mockClear();
        expect(await l.speak('yes', 't2', 'unknown')).toMatchObject({ text: cannotSayLine(false) });
        expect(l.reply).not.toHaveBeenCalled();
        expect(c.run).not.toHaveBeenCalled();
        expect(c.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('asks nothing out loud for a typed turn: its yes later does nothing', async () => {
        const c = call(false);
        const l = live(c);
        await l.speak('email Ali about lunch', 't1');
        expect(l.results[0].sharedLine).toBeUndefined();
        expect(c.approvals.spokenQuestion('b1', ROOM, SARA)).toBeUndefined();
        await l.speak('yes', 't2');
        expect(c.run).not.toHaveBeenCalled();
    });
});

/** The same for a turn held on the Brick's button among others: its card is in the bubble, and its holder alone is asked. */
describe('in a held turn, from the tool call to the yes', () => {
    const SERVERS = new Map([['send_email', { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', title: 'Send email', serverName: 'Gmail' }]]);
    const SPACE = 'bubble-1';

    function held() {
        const s = setup();
        const orbitCards: unknown[] = [];
        const approvals = new ToolApprovals({
            orbit: s.orbit as never,
            cards: { send: async () => '$x', say: async () => undefined },
            nearby: { card: async (_bot, _space, _person, ask) => void orbitCards.push(ask), reply: async () => undefined, say: async () => undefined, write: async () => null },
            gate: { decide: async () => ASK } as never,
            tools: { find: async () => ENTRY, run: s.run },
            now: () => s.clock.now,
        });
        const memory = { conversationHistory: [{ sender: 'person', message: 'email Ali about lunch', timestamp: Date.now() }] };
        const service = new AIService({ getMemory: () => memory } as never, null!, '');
        const policy = {
            kind: 'tools',
            state: 'checked',
            policyRevision: 4,
            settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' },
            tools: new Map([['send_email', { confirmed: true, heading: 'deletesOrSends', fingerprint: 'fp-1', setting: null }]]),
        };
        service['toolGate'] = new ToolGate({ read: async () => policy } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
        service.useApprovals(approvals);
        let armed: (() => void) | undefined;
        const botClient = {
            answersHeld: () => true,
            getPersonForArtifacts: () => ({ signedIn: true, identifier: SARA.uuid, name: 'Sara' }),
            whenHeardWhole: (_player: number, _words: string, then: () => void) => (armed = then),
            getFullConfig: () => undefined,
        };
        const toolCall = async () =>
            (
                await inAloudTurn(true, () =>
                    service['executeToolCalls']([{ id: 'c1', name: 'send_email', arguments: JSON.stringify(ARGS) }], botClient as never, undefined, SERVERS as never, undefined, SPACE, 'b1', 7)
                )
            )[0].result as Record<string, unknown>;
        const speech = new SpokenSpeech();
        let turns = 0;
        /** `said`: what the worker sent as `speech` with this clip; left out, as an older worker does. */
        const line = async (words: string, said?: string) => {
            speech.note(SARA.uuid, `held-${++turns}`, said);
            const heard = { startedAt: s.clock.now, ...speech.heard(SARA.uuid, `held-${turns}`) };
            const answered = await inAloudTurn(true, () => service['whileCardWaits']('b1', 7, words, 'p', SPACE, botClient as never), heard);
            await new Promise((resolve) => setTimeout(resolve, 0));
            return answered;
        };
        const playedWhole = () => {
            armed?.();
            armed = undefined;
            s.clock.now += 1_000;
        };
        return { ...s, approvals, service, toolCall, line, playedWhole };
    }

    it('takes the holder\'s yes once the question was heard, and runs the call once', async () => {
        const h = held();
        const question = (await h.toolCall()).sharedLine as string;
        expect(question).toContain('Shall I go ahead?');
        expect(h.run).not.toHaveBeenCalled();
        h.playedWhole();
        expect(await h.line('yes')).toBe(true);
        expect(h.run).toHaveBeenCalledTimes(1);
        expect(await h.line('yes')).toBe(false);
        expect(h.run).toHaveBeenCalledTimes(1);
    });

    it.each(['heard', undefined])('takes the yes when the worker sends %s with it', async (said) => {
        const h = held();
        await h.toolCall();
        h.playedWhole();
        expect(await h.line('yes', said)).toBe(true);
        expect(h.run).toHaveBeenCalledTimes(1);
    });

    it('asks again when no voice was heard in the yes, then takes one with a voice in it', async () => {
        const h = held();
        const question = (await h.toolCall()).sharedLine as string;
        h.playedWhole();
        expect(await h.line('yes', 'none')).toBe(question);
        expect(h.run).not.toHaveBeenCalled();
        h.playedWhole();
        expect(await h.line('yes', 'heard')).toBe(true);
        expect(h.run).toHaveBeenCalledTimes(1);
    });

    it('leaves the card to a tap after a second yes with no voice heard', async () => {
        const h = held();
        await h.toolCall();
        h.playedWhole();
        await h.line('yes', 'none');
        h.playedWhole();
        expect(await h.line('yes', 'none')).toBe(false);
        expect(h.run).not.toHaveBeenCalled();
        expect(h.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('says to tap, as it is, when the worker could not tell', async () => {
        const h = held();
        await h.toolCall();
        h.playedWhole();
        const said = await h.line('yes', 'unknown');
        expect(said).toBe(cannotSayLine(false));
        expect(h.service.isAskedAloud(said as string)).toBe(true);
        expect(h.run).not.toHaveBeenCalled();
        expect(h.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('cancels on a no, whether or not a voice was heard in it', async () => {
        const h = held();
        await h.toolCall();
        h.playedWhole();
        await h.line('no', 'none');
        h.playedWhole();
        await h.line('yes', 'heard');
        expect(h.run).not.toHaveBeenCalled();
    });

    it('asks again for a yes over the question, then takes one said after it', async () => {
        const h = held();
        const question = (await h.toolCall()).sharedLine as string;
        h.clock.now += 1_000;
        expect(await h.line('yes')).toBe(question);
        expect(h.run).not.toHaveBeenCalled();
        h.playedWhole();
        expect(await h.line('yes')).toBe(true);
        expect(h.run).toHaveBeenCalledTimes(1);
    });
});
