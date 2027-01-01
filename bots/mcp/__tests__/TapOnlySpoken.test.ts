/**
 * Paying and deleting for good always need a tap (the rule of 27 Dec 2026): no way of saying yes runs them, on a call or held
 * to talk in a bubble, alone or in a batch. Sending keeps the spoken yes, unless the caller is seen with someone else.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, type ProposeInput } from '../ToolApprovals';
import { FakeOrbit } from './FakeOrbit';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import { cannotSayLine, type ComputerYes } from '../SpokenAsk';
import { ToolGate, type GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';
import { AIService } from '../../ai/AIService';
import { inAloudTurn } from '../../client/AloudTurn';

vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));

const ROOM = '!dm:matrix.test';
const SPACE = 'bubble-1';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Gmail', title: 'Do it' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };

type Call = { toolName: string; title: string; args: Record<string, unknown> };
const SEND: Call = { toolName: 'GMAIL_SEND_EMAIL', title: 'Send email', args: { to: 'ali@example.com', subject: 'Lunch at one' } };
const PAY: Call = { toolName: 'BANK_CREATE_TRANSFER', title: 'Create transfer', args: { to: 'Ali', amount: 500, currency: 'KWD' } };
const DELETE: Call = { toolName: 'GMAIL_DELETE_MESSAGE', title: 'Delete message', args: { message: 'Lunch at one' } };
const MIXED: Call = {
    toolName: 'COMPOSIO_MULTI_EXECUTE_TOOL',
    title: 'Run actions',
    args: { tools: [{ tool_slug: SEND.toolName, arguments: SEND.args }, { tool_slug: PAY.toolName, arguments: PAY.args }] },
};

function setup() {
    const orbit = new FakeOrbit();
    const sent: Array<{ content: Record<string, any> }> = [];
    const clock = { now: 10_000 };
    const run = vi.fn(async () => [{ type: 'text', text: 'Done' }]);
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                sent.push({ content });
                return `$card${sent.length}`;
            },
            say: async () => undefined,
        },
        nearby: { card: async () => undefined, reply: async () => undefined, say: async () => undefined, write: async () => null },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => ENTRY, run },
        followUp: async () => undefined,
        now: () => clock.now,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const propose = (call: Call, overrides: Partial<ProposeInput> = {}) =>
        approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: call.toolName, toolTitle: call.title, entry: ENTRY, args: call.args, decision: ASK, cardOnly: true, spoken: true, askAloud: { arabic: false }, ...overrides });
    /** Proposes the call and plays what was said about it to the end. */
    const asked = async (call: Call, arabic = false) => {
        const outcome = (await propose(call, { askAloud: { arabic } })) as { line?: string };
        approvals.questionHeard('b1', ROOM, SARA, outcome.line!);
        clock.now += 1_000;
        return outcome.line!;
    };
    const say = async (words: string, extra: { company?: boolean } = {}) => {
        const verdict = await approvals.spokenAnswer('b1', ROOM, SARA, words, { startedAt: clock.now, ...extra });
        await settle();
        return verdict;
    };
    const tap = async () => {
        await approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option: 'approve' } as never });
        await settle();
    };
    const card = () => sent[0].content[ASK_KEY] as AskField & { needsTap?: boolean };
    const status = () => orbit.actions.get('act_1')!.status;
    return { approvals, orbit, sent, run, clock, propose, asked, say, tap, card, status, settle };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('on a call', () => {
    it.each([
        ['a payment', PAY, 'Tap to pay.'],
        ['a delete', DELETE, 'Tap to delete.'],
        // Two actions are not said in one question: the card holds them
        ['a send and a payment in one batch', MIXED, 'Tap to pay.', cannotSayLine(false)],
    ])('never does %s on a spoken yes, says once to tap, and does it on the tap', async (_what, call, line, said?: string) => {
        const s = setup();
        const question = await s.asked(call);
        expect(question.endsWith(said ?? line)).toBe(true);
        expect(question).not.toContain('OK?');
        expect(s.card().sayYes).toBeFalsy();
        expect(s.card().needsTap).toBe(true);
        expect(await s.say('yes')).toEqual({ again: line });
        for (const words of ['yes', 'yes do it', 'yes, delete it', 'go ahead']) await s.say(words);
        expect(await s.say('yes')).toBe('dropped');
        expect(s.run).not.toHaveBeenCalled();
        expect(s.status()).toBe('waiting');
        await s.tap();
        expect(s.run).toHaveBeenCalled();
    });

    it('says who and how much before the tap line', async () => {
        const s = setup();
        const question = await s.asked(PAY);
        expect(question).toContain('Ali');
        expect(question).toContain('500');
    });

    it('asks for the tap in Arabic', async () => {
        const s = setup();
        const question = await s.asked(PAY, true);
        expect(question.endsWith('اضغط للدفع.')).toBe(true);
        expect(question).not.toContain('تمام');
        expect(await s.say('نعم')).toEqual({ again: 'اضغط للدفع.' });
        expect(s.run).not.toHaveBeenCalled();
    });

    it.each(['no', 'stop', 'wait'])('still cancels on "%s"', async (words) => {
        const s = setup();
        await s.asked(PAY);
        expect(await s.say(words)).toBe('no');
        // The line then goes on to the bot, which closes the card
        await s.approvals.onPersonMessage('b1', ROOM, SARA, words);
        await s.tap();
        expect(s.run).not.toHaveBeenCalled();
    });

    it('takes no yes on a card asked for a second time', async () => {
        const s = setup();
        await s.asked(PAY);
        await s.asked(PAY);
        await s.say('yes');
        expect(s.run).not.toHaveBeenCalled();
        expect(s.status()).toBe('waiting');
    });
});

describe('a send', () => {
    it('keeps the spoken yes', async () => {
        const s = setup();
        const question = await s.asked(SEND);
        expect(question).toContain('OK?');
        expect(await s.say('yes')).toBe('yes');
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('is left to a tap when the caller is seen with someone else', async () => {
        const s = setup();
        await s.asked(SEND);
        expect(await s.say('yes', { company: true })).toEqual({ again: cannotSayLine(false) });
        await s.say('yes');
        expect(s.run).not.toHaveBeenCalled();
        await s.tap();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('is still cancelled by a no in company', async () => {
        const s = setup();
        await s.asked(SEND);
        expect(await s.say('no', { company: true })).toBe('no');
    });
});

describe('the computer, asked about on a call', () => {
    const ask = (then: ComputerYes) => {
        const s = setup();
        const question = 'Find flights. OK?';
        expect(s.approvals.askComputer('b1', ROOM, SARA, { question, then })).toBe(true);
        s.approvals.questionHeard('b1', ROOM, SARA, question);
        s.clock.now += 1_000;
        return s;
    };

    it.each([
        ['a new job', { kind: 'newJob' as const, title: 'Find flights' }],
        ['a retry', { kind: 'retry' as const, id: 'j1', title: 'Find flights', details: 'Kuwait to Cairo' }],
        ['stopping a job', { kind: 'control' as const }],
    ])('takes a spoken yes for %s, also with someone else there', async (_what, then) => {
        expect(await ask(then).say('yes')).toEqual({ computer: then });
        expect(await ask(then).say('yes', { company: true })).toEqual({ computer: then });
    });

    it.each([
        ['cancelling a job that cannot be carried on', { kind: 'control' as const, loses: true as const }, 'Tap to confirm.'],
        ['a job that is to buy something', { kind: 'newJob' as const, title: 'Buy flowers' }, 'Tap to start.'],
        ['a retry of a job whose first words are not known here', { kind: 'retry' as const, id: 'j1', title: 'Find flights' }, 'Tap to start.'],
        ['a new job asked for in a language the words cannot be read in', { kind: 'newJob' as const, title: 'Trouver des vols', unread: true as const }, 'Tap to start.'],
        ['a retry asked for in such a language', { kind: 'retry' as const, id: 'j1', title: 'Find flights', details: 'Kuwait to Cairo', unread: true as const }, 'Tap to start.'],
    ])('does not take a spoken yes for %s', async (_what, then, line) => {
        const verdict = await ask(then).say('yes');
        expect(verdict).toMatchObject({ again: line });
        expect(verdict).not.toHaveProperty('computer');
    });
});

describe('in a bubble', () => {
    function bubble(call: Call, held: boolean) {
        const s = setup();
        const service = new AIService({ getMemory: () => ({ conversationHistory: [{ sender: 'person', message: 'do it', timestamp: Date.now() }] }) } as never, null!, '');
        const policy = {
            kind: 'tools',
            state: 'checked',
            policyRevision: 4,
            settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' },
            tools: new Map([[call.toolName, { confirmed: true, heading: 'deletesOrSends', fingerprint: 'fp-1', setting: null }]]),
        };
        service['toolGate'] = new ToolGate({ read: async () => policy } as never, { check: async () => ({ kind: 'allowed' }) } as never, { canManageBotTools: async () => true });
        service.useApprovals(s.approvals);
        let armed: (() => void) | undefined;
        const botClient = {
            answersHeld: () => held,
            getPersonForArtifacts: () => ({ signedIn: true, identifier: SARA.uuid, name: 'Sara' }),
            whenHeardWhole: (_player: number, _words: string, then: () => void) => (armed = then),
            getFullConfig: () => undefined,
        };
        const servers = new Map([[call.toolName, { ...ENTRY, title: call.title }]]);
        const toolCall = () =>
            inAloudTurn(true, () =>
                service['executeToolCalls']([{ id: 'c1', name: call.toolName, arguments: JSON.stringify(call.args) }], botClient as never, undefined, servers as never, undefined, SPACE, 'b1', 7)
            );
        const yes = async () => {
            armed?.();
            armed = undefined;
            s.clock.now += 1_000;
            await inAloudTurn(true, () => service['whileCardWaits']('b1', 7, 'yes', 'p', SPACE, botClient as never), { startedAt: s.clock.now });
            await s.settle();
        };
        return { ...s, toolCall, yes };
    }

    it.each([
        ['a payment', PAY],
        ['a delete', DELETE],
    ])('never does %s on a yes held to talk, with its setting on Right away', async (_what, call) => {
        const b = bubble(call, true);
        await b.toolCall();
        await b.yes();
        await b.yes();
        expect(b.run).not.toHaveBeenCalled();
        expect(b.status()).toBe('waiting');
    });

    it('never sends on a yes that was not held to talk, which may be to a friend', async () => {
        const b = bubble(SEND, false);
        await b.toolCall();
        await b.yes();
        expect(b.run).not.toHaveBeenCalled();
    });
});

describe('a tool its server flags destructive', () => {
    const gate = () =>
        new ToolGate(
            {
                read: async () => ({
                    kind: 'tools',
                    state: 'checked',
                    policyRevision: 4,
                    settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' },
                    tools: new Map([['list_notes', { confirmed: true, heading: 'looksUp', fingerprint: 'fp-1', setting: null }]]),
                }),
            } as never,
            { check: async () => ({ kind: 'allowed' }) } as never,
            { canManageBotTools: async () => true }
        );
    const asked = { botId: 'b1', toolName: 'list_notes', serverId: 's1', fingerprint: 'fp-1', person: { signedIn: true, identifier: SARA.uuid }, voice: false, spoken: true, args: {} };

    it('waits for a tap when asked for by voice, also set to Right away', async () => {
        expect(await gate().decide(asked)).toMatchObject({ kind: 'run' });
        expect(await gate().decide({ ...asked, destructive: true })).toMatchObject({ kind: 'ask' });
    });
});
