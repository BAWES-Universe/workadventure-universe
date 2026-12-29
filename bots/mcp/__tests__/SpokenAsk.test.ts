/**
 * The spoken yes (the voice rule of 24 Dec 2026). No action that can't be undone runs from speech without a plain yes, begun
 * after its own question was heard whole, from the person asked, for that exact action, once. Orbit is a small in-memory
 * stand-in with the same moves (one winner per tap), as in ToolApprovals.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, type Outcome, type ProposeInput } from '../ToolApprovals';
import { FakeOrbit } from './FakeOrbit';
import { argumentLines, ASK_KEY, type AskField } from '../ApprovalCard';
import { cannotSayLine, composeQuestion, notRecordedLine, parseSpokenAnswer, payKey, SpokenAsks } from '../SpokenAsk';
import { spokenControlAsk } from '../../ai/ComputerControlWords';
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
const QUESTION = "I'll send an email to ali@example.com in Gmail, with the subject “Lunch at one”. OK?";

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
    const say = async (words: string, extra: { startedAt?: number; latestAt?: number; untimed?: boolean; speech?: string; speechReported?: boolean; via?: string } = {}, person = SARA) => {
        const verdict = await approvals.spokenAnswer('b1', ROOM, person, words, { startedAt: clock.now, ...extra });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return verdict;
    };
    const tap = async (id = 'act_1') => {
        await approvals.handleTap('b1', ROOM, SARA, { ask: id, revision: 1, tap: { action: 'decide', option: 'approve' } as never });
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { approvals, orbit, sent, outcomes, run, clock, propose, heard, say, tap };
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

    it('takes no yes from a held clip whose start is not known, and says to tap', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        expect(await s.say('yes', { startedAt: undefined, untimed: true })).toEqual({ again: cannotSayLine(false) });
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
    });

    it('holds a held clip to the question by the earliest it can have begun, and to the wait by the latest', async () => {
        const over = setup();
        await over.propose();
        const heardAt = over.clock.now;
        over.heard();
        // It arrived after the question, but the game says the recording began during it
        expect(await over.say('yes', { startedAt: heardAt - 1, latestAt: over.clock.now })).toMatchObject({ again: expect.any(String) });

        const late = setup();
        await late.propose();
        const lateHeardAt = late.clock.now;
        late.heard();
        expect(await late.say('yes', { startedAt: lateHeardAt + 1, latestAt: lateHeardAt + 31_000 })).toMatchObject({ again: expect.any(String) });
        expect(over.run).not.toHaveBeenCalled();
        expect(late.run).not.toHaveBeenCalled();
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
        expect(await s.propose({ askAloud: { arabic: true } })).toMatchObject({ line: 'سأرسل إيميلاً إلى ali@example.com في Gmail، وموضوعه «Lunch at one». تمام؟' });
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
        expect(composeQuestion(facts('Create order', [{ label: 'Item', text: 'Lamp' }], { actsAs: 'Shop' }), false)).toBeNull();
        const priced = { actsAs: 'Shop', args: { item: 'Lamp', price: 4.5, currency: 'kwd' } };
        expect(composeQuestion(facts('Create order', [{ label: 'Item', text: 'Lamp' }], priced), false)).toBe("I'll create an order in Shop. The item is Lamp. It's 4.5 KWD. OK?");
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
        expect(composeQuestion(facts('Empty trash', []), false)).toBe("I'll empty the trash. OK?");
    });
});

describe('a question asked on a device', () => {
    const onDevice = { askAloud: { arabic: false, via: 'link-1' } };

    it('takes a yes said on that device, once', async () => {
        const s = setup();
        await s.propose(onDevice);
        s.heard();
        expect(await s.say('yes', { via: 'link-1', speechReported: true, speech: 'heard' })).toBe('yes');
        expect(await s.say('yes', { via: 'link-1', speechReported: true, speech: 'heard' })).toBe('none');
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['in the game', undefined],
        ['on another device, or after a new link', 'link-2'],
    ])('takes no yes said %s, and still takes one on the device', async (_where, via) => {
        const s = setup();
        await s.propose(onDevice);
        s.heard();
        expect(await s.say('yes', { via })).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
        expect(await s.say('yes', { via: 'link-1' })).toBe('yes');
    });

    it('takes no yes from a device for a question asked in a call', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        expect(await s.say('yes', { via: 'link-1' })).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
    });

    it('is called off by a no from anywhere', async () => {
        const s = setup();
        await s.propose(onDevice);
        s.heard();
        expect(await s.say('no')).toBe('no');
        expect(await s.say('yes', { via: 'link-1' })).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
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

    it.each([
        ['said', true],
        ['typed', false],
    ])('does not start it when "no" follows the yes at once, %s', async (_how, aloud) => {
        const h = held();
        await h.toolCall();
        h.playedWhole();
        let open!: () => void;
        const waits = new Promise<void>((resolve) => (open = resolve));
        Object.assign(h.approvals['deps'], { gate: { decide: async () => (await waits, ASK) } });
        expect(await h.line('yes')).toBe(true);
        if (aloud) await h.line('no, wait');
        else await h.service['whileCardWaits']('b1', 7, 'no, wait', 'p', SPACE, { getPersonForArtifacts: () => ({ signedIn: true, identifier: SARA.uuid, name: 'Sara' }) } as never);
        open();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(h.run).not.toHaveBeenCalled();
    });

    it('takes the holder\'s yes once the question was heard, and runs the call once', async () => {
        const h = held();
        const question = (await h.toolCall()).sharedLine as string;
        expect(question).toContain('OK?');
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

describe('a yes that says the question’s own verb', () => {
    it.each([
        ['yes, cancel it', ['cancel']],
        ['yes, stop it', ['stop', 'cancel']],
        ['yes, forget it', ['forget', 'delete']],
        ['yes delete it', ['delete']],
        ['نعم الغها', ['cancel']],
        ['اي انسها', ['forget']],
        ['ok, start it', ['start', 'run']],
    ] as const)('"%s" is a yes to that question, and a no to another', (words, verbs) => {
        expect(parseSpokenAnswer(words, false, verbs)).toBe('yes');
        expect(parseSpokenAnswer(words, false, ['book'])).not.toBe('yes');
    });

    it.each(['cancel it', 'stop', 'forget it', 'no', "no, don't cancel", 'wait', 'yes wait', "yes, don't cancel it", 'cancel it, yes'])('"%s" still cancels a question about cancelling', (words) => {
        expect(parseSpokenAnswer(words, false, ['cancel'])).toBe('no');
    });

    it('"stop" still cancels a question that is not about stopping', () => {
        expect(parseSpokenAnswer('yes, stop', true, ['send'])).toBe('no');
        expect(parseSpokenAnswer('stop', false, ['stop'])).toBe('no');
    });

    it.each(['please do it', 'yes please do it', 'of course', 'yes I do', 'yes do that', 'yes book it', 'yes, pay', 'yes post it', 'yes, no problem', 'sure, why not', 'اي خلاص', 'Yes, please do it now'])('"%s" is a plain yes', (words) => {
        expect(parseSpokenAnswer(words)).toBe('yes');
    });

    it.each(['no problem', 'why not', 'خلاص', 'yes no', 'yes, no problem, but wait', 'sure, why not tomorrow', 'of course not', 'yes, no problem?', 'اي خلاص لا'])('"%s" is not', (words) => {
        expect(parseSpokenAnswer(words)).not.toBe('yes');
    });

    it('says to tap on "yes, delete it" to a question about deleting, and keeps the card open', async () => {
        const s = setup();
        await s.propose({ toolName: 'GMAIL_DELETE_DRAFT', toolTitle: 'Delete draft', args: { subject: 'Lunch' } });
        const question = "I'll delete the draft in Gmail. The subject is “Lunch”. Tap to delete.";
        s.heard(question);
        await s.approvals.onPersonMessage('b1', ROOM, SARA, 'yes, delete it');
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
        expect(await s.say('yes, delete it')).toEqual({ again: 'Tap to delete.' });
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
        expect(s.run).not.toHaveBeenCalled();
    });
});

describe('a spend is asked with its price', () => {
    const facts = (toolName: string, args: Record<string, unknown>, extra: { actsAs?: string; lines?: Array<{ label?: string; text: string }> } = { actsAs: 'Shop' }) => ({
        toolName,
        title: toolName.toLowerCase().split('_').join(' '),
        lines: extra.lines ?? [],
        notReviewed: false,
        args,
        ...(extra.actsAs ? { actsAs: extra.actsAs } : {}),
    });

    it('reads the price from the call, with its currency', () => {
        expect(composeQuestion(facts('SHOP_PLACE_ORDER', { total: '4.5', currency: 'KWD' }), false)).toBe("I'll place an order in Shop. It's 4.5 KWD. OK?");
        expect(composeQuestion(facts('SHOP_PLACE_ORDER', { amount: '$20' }), false)).toContain("It's 20 $.");
        expect(composeQuestion(facts('SHOP_PLACE_ORDER', { total_price: { amount: 5, currency: 'USD' } }), true)).toBeNull();
        expect(composeQuestion(facts('BANK_CREATE_TRANSFER', { amount: 7, currency: 'KWD' }, { actsAs: 'Shop', lines: [{ label: 'To', text: 'Omar' }] }), true)).toContain('المبلغ 7 دينار كويتي.');
    });

    it.each([
        ['a count of items', 'SHOP_PLACE_ORDER', { total_items: 3 }],
        ['a number with no currency', 'STRIPE_CREATE_REFUND', { amount: 5000 }],
        ['cents', 'STRIPE_CREATE_REFUND', { amount: 5000, currency: 'usd' }],
        ['one price of several items', 'SHOP_CREATE_ORDER', { price: 5, currency: 'KWD', quantity: 3 }],
        ['two prices', 'SHOP_CREATE_ORDER', { items: [{ price: 5 }, { price: 7 }], currency: 'KWD' }],
        ['nothing at all', 'X_CREATE_CHECKOUT', {}],
        ['a card line that only looks like one', 'X_CREATE_CHECKOUT', {}],
    ])('asks for a tap with only %s', (_what, toolName, args) => {
        expect(composeQuestion(facts(toolName, args, { actsAs: 'Shop', lines: [{ label: 'Amount', text: '5000' }] }), false)).toBeNull();
    });

    it('asks for a tap when neither who is paid nor the App is known', () => {
        const args = { amount: 5, currency: 'KWD' };
        expect(composeQuestion(facts('SEND_MONEY', args, {}), false)).toBeNull();
        expect(composeQuestion(facts('PAY_BILL', args, { lines: [{ label: 'Merchant', text: 'Zain' }] }), false)).toContain("It's 5 KWD.");
    });

    it('says the price is not known where the spend has none yet', () => {
        expect(composeQuestion(facts('UBER_REQUEST_RIDE', { destination: 'airport' }), false)).toContain("I won't know the price until it's done.");
        expect(composeQuestion(facts('APOLLO_PEOPLE_ENRICH', {}), true)).toContain('ولا أعرف السعر إلا بعد التنفيذ.');
    });

    it('asks nothing about a price for what ends or removes', () => {
        expect(composeQuestion(facts('CANCEL_SUBSCRIPTION', {}), false)).toBe("I'll cancel the subscription in Shop. OK?");
        expect(composeQuestion(facts('DELETE_INVOICE', {}), false)).not.toBeNull();
    });
});

describe('a payment is one plain sentence', () => {
    const pay = (toolName: string, title: string, args: Record<string, unknown>, actsAs = 'Example Pay') => ({
        toolName,
        title,
        actsAs,
        lines: argumentLines(args),
        args,
        notReviewed: false,
    });
    const noor = { recipient: 'Noor Flowers', amount: 45, currency: 'KWD' };

    it('says who and how much once, in English and Arabic', () => {
        const facts = pay('EXAMPLEPAY_SEND_PAYMENT', 'Send payment', noor);
        expect(composeQuestion(facts, false)).toBe("45 KWD to Noor Flowers, with Example Pay. OK?");
        expect(composeQuestion(facts, true)).toBe('45 دينار كويتي إلى Noor Flowers، عبر Example Pay. تمام؟');
    });

    it('has its own form for a purchase', () => {
        const facts = pay('SHOP_PLACE_ORDER', 'Place order', { merchant: 'Noor Flowers', total: '45', currency: 'KWD', item: 'Roses' }, 'Shop');
        expect(composeQuestion(facts, false)).toBe("I'll buy from Noor Flowers for 45 KWD with Shop. The item is Roses. OK?");
        expect(composeQuestion(facts, true)).toBe('سأشتري من Noor Flowers بمبلغ 45 دينار كويتي عبر Shop. الصنف هو Roses. تمام؟');
    });

    it('still says every other input', () => {
        const args = { ...noor, note: '45 KWD', from_account: 'Savings' };
        expect(composeQuestion(pay('SEND_PAYMENT', 'Send payment', args), false)).toBe(
            "45 KWD to Noor Flowers, with Example Pay. The note says “45 KWD”. It comes from Savings. OK?"
        );
    });

    it.each([
        ['an action that says more', 'SCHEDULE_PAYMENT', 'Schedule payment', noor],
        ['a refund', 'CREATE_REFUND', 'Create refund', noor],
        ['two people paid', 'SEND_PAYMENT', 'Send payment', { to: 'Ali', recipient: 'Omar', amount: 45, currency: 'KWD' }],
        ['two names in one', 'SEND_PAYMENT', 'Send payment', { to: 'Ali, Omar', amount: 45, currency: 'KWD' }],
    ])('keeps the list, with the price once, for %s', (_what, toolName, title, args) => {
        const question = composeQuestion(pay(toolName, title, args), false)!;
        // Named as the action is, never as the one plain sentence; "send" is not claimed where an input may turn it into something else
        expect(question).toMatch(title === 'Send payment' ? /^I'll do “Send payment” in Example Pay\./ : /^I'll (schedule a payment|create a refund) in Example Pay\./);
        expect(question.match(/45/g)).toHaveLength(1);
        expect(question).toContain("It's 45 KWD.");
        expect(question).not.toContain('Currency');
    });

    it.each([
        ['REQUEST_PAYMENT', 'Request payment', noor],
        ['SEND_PAYMENT', 'Send payment', { ...noor, type: 'request' }],
        ['EXAMPLEPAY_REQUEST_MONEY', 'Request money', { to: 'Noor Flowers', amount: 45, currency: 'KWD' }],
    ])('says a request for money as asking them for it: %s', (toolName, title, args) => {
        expect(composeQuestion(pay(toolName, title, args), false)).toBe("I'll ask Noor Flowers for 45 KWD with Example Pay. OK?");
        expect(composeQuestion(pay(toolName, title, args), true)).toBe('سأطلب 45 دينار كويتي من Noor Flowers عبر Example Pay. تمام؟');
    });

    it('names the action of a request that says more, and still sends nothing to them', () => {
        for (const arabic of [false, true]) {
            const question = composeQuestion(pay('XERO_CREATE_INVOICE', 'Create invoice', noor, 'Xero'), arabic)!;
            expect(question).toContain(arabic ? 'سأطلب 45 دينار كويتي من Noor Flowers.' : "I'll ask Noor Flowers for 45 KWD.");
            expect(question).not.toMatch(/goes to|paid to|يوصل إلى|الدفع إلى/);
            expect(question.match(/45/g)).toHaveLength(1);
        }
    });

    it('names a merchant on a refund, never says they are paid', () => {
        const args = { merchant: 'Noor Flowers', amount: 45, currency: 'KWD' };
        const refund = pay('SHOP_CREATE_REFUND', 'Create refund', args, 'Shop');
        expect(composeQuestion(refund, false)).toContain('The merchant is Noor Flowers.');
        expect(composeQuestion(refund, false)).not.toContain('paid to');
        expect(composeQuestion(refund, true)).toContain('التاجر هو Noor Flowers.');
        expect(composeQuestion(refund, true)).not.toContain('الدفع إلى');
        expect(composeQuestion(pay('BANK_CREATE_PAYOUT', 'Create payout', args, 'Bank'), false)).toBe("45 KWD to Noor Flowers, with Bank. OK?");
    });

    it('keeps a line that already is the price, and says no second one', () => {
        const question = composeQuestion(pay('CREATE_REFUND', 'Create refund', { recipient: 'Noor Flowers', total: '45 KWD' }), false)!;
        expect(question.match(/45 KWD/g)).toHaveLength(1);
        expect(question).toContain("It's 45 KWD.");
    });

    it('gives the slim bar who and how much, and nothing without a price', () => {
        expect(payKey(pay('SEND_PAYMENT', 'Send payment', noor))).toEqual({ who: 'Noor Flowers', amount: '45 KWD' });
        expect(payKey(pay('SHOP_PLACE_ORDER', 'Place order', { total: 45, currency: 'KWD' }, 'Shop'))).toEqual({ who: 'Shop', amount: '45 KWD' });
        expect(payKey(pay('SEND_PAYMENT', 'Send payment', { recipient: 'Noor Flowers', amount: 45 }))).toBeUndefined();
        expect(payKey(pay('GMAIL_SEND_EMAIL', 'Send email', { to: 'a@b.com' }))).toBeUndefined();
    });
});

describe('no or wait after the yes, or heard only in part', () => {
    /** A yes is taken and the run is held just before the tool; `then` happens; the run goes on. */
    async function afterTheYes(then: (s: ReturnType<typeof setup>) => unknown) {
        const s = setup();
        await s.propose();
        s.heard();
        let open!: () => void;
        const held = new Promise<void>((resolve) => (open = resolve));
        Object.assign(s.approvals['deps'], { gate: { decide: async () => (await held, ASK) } });
        expect(await s.say('yes')).toBe('yes');
        await then(s);
        open();
        await new Promise((resolve) => setTimeout(resolve, 0));
        return s;
    }

    it.each([
        ['said', (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA, 'no, wait')],
        ['half heard', (s: ReturnType<typeof setup>) => s.approvals.halfHeard('b1', ROOM, SARA, 'wait')],
        ['typed', (s: ReturnType<typeof setup>) => s.approvals.typedWords('b1', ROOM, SARA, 'no, wait')],
        ['tapped “Don’t” late', (s: ReturnType<typeof setup>) => s.approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'decline' } })],
    ])('does not start the action when they say no, %s', async (_how, then) => {
        const s = await afterTheYes(then);
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
    });

    it('starts it when what they say next refuses nothing, or another person says no', async () => {
        for (const then of [
            (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, SARA, 'thanks'),
            (s: ReturnType<typeof setup>) => s.approvals.onPersonMessage('b1', ROOM, { ...SARA, uuid: 'uuid-omar' }, 'no'),
        ]) {
            const s = await afterTheYes(then);
            expect(s.run).toHaveBeenCalledTimes(1);
        }
    });

    it('cancels what is asked on a no heard only in part, and on nothing else heard so', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        for (const words of ['yes', 'yes no', 'sure why', 'lunch at']) await s.approvals.halfHeard('b1', ROOM, SARA, words);
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
        await s.approvals.halfHeard('b1', ROOM, SARA, 'no');
        expect(s.orbit.actions.get('act_1')!.status).toBe('closed');
        expect(await s.say('yes')).toBe('none');
        expect(s.run).not.toHaveBeenCalled();
    });

    it('takes back a computer yes too, until their next yes', async () => {
        const s = setup();
        const ask = () => {
            s.approvals.askComputer('b1', ROOM, SARA, { question: 'Stop the job?', then: { kind: 'control' }, verbs: ['stop', 'cancel'] });
            s.heard('Stop the job?');
        };
        ask();
        expect(await s.say('yes, stop it')).toEqual({ computer: { kind: 'control' } });
        expect(s.approvals.calledOff('b1', ROOM, SARA)).toBe(false);
        await s.approvals.onPersonMessage('b1', ROOM, SARA, 'wait');
        expect(s.approvals.calledOff('b1', ROOM, SARA)).toBe(true);
        ask();
        expect(await s.say('yes')).toEqual({ computer: { kind: 'control' } });
        expect(s.approvals.calledOff('b1', ROOM, SARA)).toBe(false);
    });
});

describe('a yes that fails', () => {
    it('is answered aloud also on an error nobody expected, and nothing runs', async () => {
        const s = setup();
        await s.propose();
        s.heard();
        s.orbit.decide = async () => {
            throw new TypeError('unexpected');
        };
        expect(await s.say('yes')).toEqual({ again: notRecordedLine(false) });
        expect(s.run).not.toHaveBeenCalled();
    });
});

describe('a payment or a computer job on a spoken yes', () => {
    const PAY = { toolName: 'BANK_CREATE_TRANSFER', toolTitle: 'Create transfer', entry: { ...ENTRY, serverName: 'Bank', title: 'Create transfer' } };
    const paying = async () => {
        const s = setup();
        const args = { to: 'Omar', amount: 5, currency: 'KWD' };
        const proposed = await s.propose({ ...PAY, args });
        const question = (proposed as { line: string }).line;
        return { ...s, args, question };
    };

    it('asks with the recipient and amount of the held call, and pays that call once on one yes', async () => {
        const s = await paying();
        expect(s.question).toBe("5 KWD to Omar, with Bank. Tap to pay.");
        expect(s.sent[0].content[ASK_KEY] as AskField).toMatchObject({ needsTap: true, pay: { who: 'Omar', amount: '5 KWD' } });
        expect((s.sent[0].content[ASK_KEY] as AskField).sayYes).toBeUndefined();
        s.heard(s.question);
        expect(await s.say('yes, send it')).toEqual({ again: 'Tap to pay.' });
        expect(await s.say('yes')).toBe('dropped');
        await s.approvals.onPersonMessage('b1', ROOM, SARA, 'yes');
        expect(s.run).not.toHaveBeenCalled();
        await s.tap();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect((s.run.mock.calls[0] as unknown[])[3]).toEqual({ to: 'Omar', amount: 5, currency: 'KWD' });
    });

    it('asks again for a changed amount, and a yes before that question is heard pays nothing', async () => {
        const s = await paying();
        s.heard(s.question);
        expect(await s.say('make it 50')).toBe('no');
        const again = (await s.propose({ ...PAY, args: { ...s.args, amount: 50 } })) as { line: string };
        expect(again.line).toBe("50 KWD to Omar, with Bank. Tap to pay.");
        s.heard(again.line);
        expect(await s.say('yes')).toEqual({ again: 'Tap to pay.' });
        expect(s.run).not.toHaveBeenCalled();
        await s.tap('act_2');
        expect(s.run).toHaveBeenCalledTimes(1);
        expect((s.run.mock.calls[0] as unknown[])[3]).toEqual({ to: 'Omar', amount: 50, currency: 'KWD' });
    });

    it('starts the job that was asked about, once: the words of the yes name nothing', async () => {
        const s = setup();
        s.approvals.askComputer('b1', ROOM, SARA, { question: 'Start a new job, “Find a hotel”?', then: { kind: 'newJob', title: 'Find a hotel' }, verbs: ['start', 'run'] });
        s.heard('Start a new job, “Find a hotel”?');
        expect(await s.say('yes, start it')).toEqual({ computer: { kind: 'newJob', title: 'Find a hotel' } });
        expect(await s.say('yes, start it')).toBe('none');
    });

    it('takes no yes for a job once they have asked for something else', async () => {
        const s = setup();
        s.approvals.askComputer('b1', ROOM, SARA, { question: 'Start a new job, “Book the hotel”?', then: { kind: 'newJob', title: 'Book the hotel' }, verbs: ['start', 'run'] });
        s.heard('Start a new job, “Book the hotel”?');
        expect(await s.say('no, book the flight instead')).toBe('no');
        expect(await s.say('yes')).toBe('none');
    });
});

describe('asked in short sentences, ending “OK?”', () => {
    const facts = (toolName: string, title: string, args: Record<string, unknown>, actsAs: string, extra: Record<string, unknown> = {}) => ({ toolName, title, actsAs, args, lines: argumentLines(args), notReviewed: false, ...extra });

    it.each([
        ['a message', facts('SLACK_SEND_MESSAGE', 'Send message', { to: 'Sara', text: 'Running late' }, 'Slack'), 'I\'ll send “Running late” to Sara in Slack. OK?', 'سأرسل «Running late» إلى Sara في Slack. تمام؟'],
        [
            'a mail with a subject and a body',
            facts('GMAIL_SEND_EMAIL', 'Send email', { to: 'ali@example.com', subject: 'Lunch', body: 'At one?', is_html: false }, 'Gmail'),
            'I\'ll send “At one?” to ali@example.com in Gmail. The subject is “Lunch”. OK?',
            'سأرسل «At one?» إلى ali@example.com في Gmail. الموضوع «Lunch». تمام؟',
        ],
        [
            'an Instant App, on their credit',
            facts('EXAMPLE_GENERATE_IMAGE', 'Example Studio: Generate image', { prompt: 'A poster for my pottery class.' }, '', { said: { action: 'Generate image', app: 'Example Studio' }, usesCredit: true }),
            'I\'ll make an image with Example Studio: “A poster for my pottery class”. It uses your credit, and I won\'t know the price until it\'s done. OK?',
            'سأصنع صورة باستخدام Example Studio: «A poster for my pottery class». تستهلك من رصيدك، ولا أعرف السعر إلا بعد التنفيذ. تمام؟',
        ],
    ])('%s', (_what, input, english, arabic) => {
        expect(composeQuestion(input, false)).toBe(english);
        expect(composeQuestion(input, true)).toBe(arabic);
    });

    it('leaves no input out, and reads no field name as a label', () => {
        const args = { to: 'Sara', cc: 'omar@example.com', bcc: 'boss@example.com', text: 'Running late', send_at: 'tomorrow at nine' };
        const said = composeQuestion(facts('SLACK_SEND_MESSAGE', 'Send message', args, 'Slack'), false)!;
        for (const value of Object.values(args)) expect(said).toContain(value);
        expect(said).not.toMatch(/(Cc|Bcc|Text|Send at):/);
    });

    it.each([
        [{ kind: 'cancel' as const, titles: ['Visa form'] }, 'I\'ll cancel “Visa form”. Its files are kept. OK?'],
        [{ kind: 'cancel' as const, titles: ['Visa form'], unstarted: true }, 'I\'ll cancel “Visa form”. It hasn\'t started. OK?'],
        [{ kind: 'stop' as const, titles: ['Visa form', 'Taxi'] }, 'I\'ll stop all 2 jobs on my computer, “Visa form” and “Taxi”. Their files are kept. OK?'],
        [{ kind: 'stop' as const, titles: ['Visa form', 'Taxi'], subset: true }, 'I\'ll cancel “Visa form” and “Taxi”. Their files are kept. OK?'],
    ])('asks about computer jobs %o', (ask, english) => {
        expect(spokenControlAsk(ask, false)).toBe(english);
        expect(spokenControlAsk(ask, true)).toMatch(/تمام؟$/);
    });
});
