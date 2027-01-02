/**
 * The cases of the fifth review of the spoken yes (25 Dec 2026): a card that ends while its edit is on the way stays ended and is
 * not asked about again, a slow edit holds no words back, and the "Start a new job?" card goes out again with a question asked again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));

import { ASK_KEY, type AskField } from '../ApprovalCard';
import { cannotSayLine } from '../SpokenAsk';
import { ToolApprovals } from '../ToolApprovals';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';
import { FakeOrbit } from './FakeOrbit';

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
// Asking someone else for money is sending, so a spoken yes still does it (TapOnly.ts)
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Bank', title: 'Request money' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ALI = { to: 'Ali', amount: 5, currency: 'KWD' };

const settle = async () => {
    for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => setImmediate(resolve));
};

function setup() {
    const orbit = new FakeOrbit();
    /** What the chat took, in the order it took it. */
    const landed: Array<Record<string, any>> = [];
    const clock = { now: 10_000 };
    let held: Promise<void> | undefined;
    const run = vi.fn(async () => [{ type: 'text', text: 'Sent' }]);
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                const wait = held;
                held = undefined;
                await wait;
                landed.push(content);
                return `$card${landed.length}`;
            },
            say: async () => undefined,
        },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => ENTRY, run },
        now: () => clock.now,
    });
    /** The next edit reaches the chat only when released. */
    const holdNext = () => {
        let release!: () => void;
        held = new Promise<void>((resolve) => (release = resolve));
        return release;
    };
    const card = () => {
        const content = landed[landed.length - 1];
        return (content['m.new_content'] ?? content)[ASK_KEY] as AskField;
    };
    /** Asks for the transfer out loud, and the question is heard. */
    const asked = async () => {
        const proposed = await approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'BANK_REQUEST_MONEY', toolTitle: 'Request money', entry: ENTRY, args: ALI, decision: ASK, cardOnly: true, spoken: true, askAloud: { arabic: false } });
        const question = (proposed as { line: string }).line;
        approvals.questionHeard('b1', ROOM, SARA, question);
        clock.now += 1_000;
        return question;
    };
    /** A yes that began before the question was heard: it is asked once more. */
    const early = () => approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: clock.now - 5_000 });
    const tap = (option: 'approve' | 'decline') => approvals.handleTap('b1', ROOM, SARA, { ask: 'act_1', revision: 1, tap: { action: 'decide', option } });
    return { approvals, landed, clock, run, holdNext, card, asked, early, tap };
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
    vi.useRealTimers();
});

describe('a card that ends while its edit is on the way', () => {
    it.each(['decline', 'approve'] as const)('stays ended and is not asked about again: tap %s', async (option) => {
        const s = setup();
        await s.asked();
        const release = s.holdNext();
        const answer = s.early();
        await settle();
        await s.tap(option);
        await settle();
        release();
        expect(await answer).toBe('none');
        await settle();
        expect(s.card().answer).toMatchObject({ option });
        expect(s.run).toHaveBeenCalledTimes(option === 'approve' ? 1 : 0);
    });

    it('holds no words back on a slow edit, and is drawn as it ended when that edit lands', async () => {
        const s = setup();
        const question = await s.asked();
        vi.useFakeTimers();
        const release = s.holdNext();
        let answer: unknown;
        void s.early().then((verdict) => (answer = verdict));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(answer).toEqual({ again: question });
        await s.tap('decline');
        release();
        await vi.advanceTimersByTimeAsync(1);
        expect(s.card().answer).toMatchObject({ option: 'decline' });
    });

    it('stays ended when the edit that takes "say yes" off it lands after the tap', async () => {
        const s = setup();
        await s.asked();
        const release = s.holdNext();
        s.approvals.askComputer('b1', ROOM, SARA, { question: 'Stop the job?', then: { kind: 'control' } });
        await settle();
        await s.tap('decline');
        release();
        await settle();
        expect(s.card().answer).toMatchObject({ option: 'decline' });
    });
});

describe('the "Start a new job?" card when its question is asked again', () => {
    const QUESTION = 'Start “Find flights” as a new job?';
    const OFFER = { title: 'Find flights', ask: true, sayYes: true };
    const UNSAID = { msgtype: 'm.text', body: '* Find flights', 'm.relates_to': { rel_type: 'm.replace', event_id: '$job' } };

    it('goes out again after the words, saying a yes starts it, and the one before stops saying so', async () => {
        const s = setup();
        s.approvals.askComputer('b1', ROOM, SARA, { question: QUESTION, then: { kind: 'newJob', title: 'Find flights' } });
        s.approvals.questionHeard('b1', ROOM, SARA, QUESTION);
        await s.approvals.jobCardSaysYes('b1', ROOM, SARA, 'Find flights', UNSAID, OFFER);
        s.clock.now += 120_000;
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: s.clock.now })).toEqual({ again: QUESTION, newJob: OFFER });
        expect(s.landed).toEqual([UNSAID]);
        // The card sent with those words is the one a yes now answers
        await s.approvals.jobCardSaysYes('b1', ROOM, SARA, 'Find flights', { ...UNSAID, body: '* second' }, OFFER);
        expect(s.landed).toHaveLength(1);
        s.approvals.questionHeard('b1', ROOM, SARA, QUESTION);
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: s.clock.now })).toEqual({ computer: { kind: 'newJob', title: 'Find flights' } });
    });
});

describe('the "Start a new job?" card when their yes is left to a tap', () => {
    const QUESTION = 'Start “Find flights” as a new job?';
    const OFFER = { title: 'Find flights', ask: true, sayYes: true };
    const AGAIN = { title: 'Find flights', ask: true, sayYes: undefined };
    const UNSAID = { msgtype: 'm.text', body: '* Find flights', 'm.relates_to': { rel_type: 'm.replace', event_id: '$job' } };

    async function offered() {
        const s = setup();
        s.approvals.askComputer('b1', ROOM, SARA, { question: QUESTION, then: { kind: 'newJob', title: 'Find flights' } });
        s.approvals.questionHeard('b1', ROOM, SARA, QUESTION);
        await s.approvals.jobCardSaysYes('b1', ROOM, SARA, 'Find flights', UNSAID, OFFER);
        s.clock.now += 1_000;
        return s;
    }

    it.each([
        ['the worker had no view of the voice', { speechReported: true, speech: 'off' }],
        ['when the words began is not known', { untimed: true }],
    ])('goes out again without "say yes" after the line that says to tap: %s', async (_why, heard) => {
        const s = await offered();
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'yes', { startedAt: s.clock.now, ...heard })).toEqual({ again: cannotSayLine(false), newJob: AGAIN });
        await settle();
        expect(s.landed).toEqual([UNSAID]);
    });

    it('goes out again without "say yes" after the answer to a second unclear line', async () => {
        const s = await offered();
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'what was that', { startedAt: s.clock.now })).toEqual({ again: QUESTION, newJob: OFFER });
        // The card sent with the question asked again is the one the next line is about
        await s.approvals.jobCardSaysYes('b1', ROOM, SARA, 'Find flights', UNSAID, OFFER);
        s.approvals.questionHeard('b1', ROOM, SARA, QUESTION);
        s.clock.now += 1_000;
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'hmm the weather', { startedAt: s.clock.now })).toEqual({ newJobAgain: AGAIN });
        await settle();
        expect(s.landed).toEqual([UNSAID, UNSAID]);
    });

    it('is not sent again after a no', async () => {
        const s = await offered();
        expect(await s.approvals.spokenAnswer('b1', ROOM, SARA, 'no', { startedAt: s.clock.now })).toBe('no');
    });
});
