/**
 * Tests for the card in nearby chat and voice (game #1658, mock 4): the card goes to the person who asked and nobody else,
 * everyone in the bubble reads one plain line made from the tool's title and the person's name only, a yes never sends,
 * and a person who comes back gets their cards and replies again. Orbit is a small in-memory stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, type Asker, type ProposeInput } from '../ToolApprovals';
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';
import type { AskField } from '../ApprovalCard';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';
import { QuestionCards } from '../QuestionCards';
import { inTurn, privateTurn } from '../../client/PrivateTurn';
import { AIService } from '../../ai/AIService';

vi.mock('../../client/BotClient', () => ({ BotClient: vi.fn() }));

const SPACE = 'room#bubble';
const KHALID: Asker = { uuid: 'uuid-khalid', name: 'Khalid', playerId: 7 };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Gmail', title: 'Send email' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ARGS = { to: 'Fahad at Alghanim', subject: 'New launch date', body: 'Hi Fahad, our launch moves two weeks.' };

class FakeOrbit {
    actions = new Map<string, SavedAction>();
    nextId = 1;
    expiresAt = '2026-11-04T12:10:00.000Z';
    touched: string[] = [];
    private put(action: SavedAction, change: Partial<SavedAction>) {
        const next = { ...action, ...change, revision: action.revision + 1 };
        this.actions.set(action.id, next);
        return next;
    }
    async cardSettings() {
        return { cardWaitMinutes: 10 };
    }
    async create(_bot: string, input: Record<string, any>) {
        const action = { id: `act_${this.nextId++}`, botId: 'b1', status: 'waiting', closedReason: null, revision: 1, reviewExpiresAt: this.expiresAt, connectionRef: input.connectionRef ?? null, ...input } as SavedAction;
        this.actions.set(action.id, action);
        return action;
    }
    async read(_bot: string, id: string) {
        return this.actions.get(id) ?? null;
    }
    async findGrant() {
        return null;
    }
    async decide(_bot: string, id: string, input: { actorKey: string; revision: number; decision: string }) {
        const action = this.actions.get(id)!;
        if (action.requesterKey !== input.actorKey) throw new OrbitActionsUnavailable('not requester');
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        const next = input.decision === 'decline' ? this.put(action, { status: 'closed', closedReason: 'declined' }) : this.put(action, { status: 'approved' });
        return { outcome: 'decided' as const, action: next, grantId: input.decision === 'approveAndRemember' ? 'g1' : null };
    }
    async cancel(_bot: string, id: string, input: { revision: number }) {
        const action = this.actions.get(id)!;
        if (action.status !== 'waiting' || action.revision !== input.revision) return { outcome: 'already_decided' as const, action };
        return { outcome: 'changed' as const, action: this.put(action, { status: 'closed', closedReason: 'cancelled' }) };
    }
    async extend(_bot: string, id: string, input: { revision: number }) {
        const action = this.actions.get(id)!;
        return { outcome: 'changed' as const, action: this.put(action, { reviewExpiresAt: '2026-11-04T12:20:00.000Z' }), input };
    }
    async claim(_bot: string, id: string) {
        const action = this.actions.get(id)!;
        if (action.status !== 'approved') return { claimed: false as const, reason: action.status, action };
        return { claimed: true as const, action: this.put(action, { status: 'running' }), attemptId: `att_${id}` };
    }
    async finish(_bot: string, id: string, input: { outcome: string }) {
        const action = this.actions.get(id)!;
        const status = input.outcome === 'succeeded' ? 'done' : input.outcome === 'failed' ? 'failed' : input.outcome === 'uncertain' ? 'couldntConfirm' : 'approved';
        return this.put(action, { status: status as SavedAction['status'] });
    }
    async supersede(_bot: string, input: { requesterKey: string; conversationKey: string }) {
        const closed: string[] = [];
        for (const action of this.actions.values()) {
            if (action.requesterKey === input.requesterKey && action.conversationKey === input.conversationKey && action.status === 'waiting') {
                this.put(action, { status: 'closed', closedReason: 'superseded' });
                closed.push(action.id);
            }
        }
        return closed;
    }
    async touchGrants(_bot: string, input: { conversationKey: string }) {
        this.touched.push(input.conversationKey);
    }
    revoked: string[] = [];
    async revokeGrants(_bot: string, input: { conversationKey: string }) {
        this.revoked.push(input.conversationKey);
    }
}

interface Setup {
    approvals: ToolApprovals;
    orbit: FakeOrbit;
    cards: Array<{ person: Asker; ask: AskField }>;
    replies: Array<{ person: Asker; text: string; id: string }>;
    lines: string[];
    dmSent: unknown[];
    written: Array<{ system: string; prompt: string }>;
    run: ReturnType<typeof vi.fn>;
    clock: { now: number };
    gitHub: Array<{ place: { botId: string; roomId: string; person: Asker; nearby: boolean }; card: unknown }>;
}

function setup(options: { write?: (prompt: string) => string | null | Promise<string | null>; runResult?: unknown; cardFails?: boolean; orbit?: FakeOrbit; audiences?: Map<string, string> } = {}): Setup {
    const orbit = options.orbit ?? new FakeOrbit();
    // The shared store: it outlives a bot server
    const audiences = options.audiences ?? new Map<string, string>();
    const cards: Setup['cards'] = [];
    const replies: Setup['replies'] = [];
    const lines: string[] = [];
    const dmSent: unknown[] = [];
    const written: Setup['written'] = [];
    const clock = { now: Date.parse('2026-11-04T12:00:00.000Z') };
    const run = vi.fn(async () => (typeof options.runResult === 'function' ? options.runResult() : options.runResult) ?? [{ type: 'text', text: 'Sent to fahad@example.com' }]);
    const gitHub: Setup['gitHub'] = [];
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (...args) => {
                dmSent.push(args);
                return '$dm';
            },
            say: async () => undefined,
        },
        nearby: {
            card: async (_bot, _space, person, ask) => {
                if (options.cardFails) throw new Error('not in the bubble');
                cards.push({ person, ask: ask as AskField });
            },
            reply: async (_bot, _space, person, text, id) => void replies.push({ person, text, id }),
            say: async (_bot, _space, line) => void lines.push(line),
            write: async (_bot, system, prompt) => {
                written.push({ system, prompt });
                return options.write ? options.write(prompt) : null;
            },
        },
        gate: { decide: async () => ASK } as never,
        tools: { find: async () => ENTRY, run },
        followUp: async () => undefined,
        gitHubCard: async (place, card) => void gitHub.push({ place, card }),
        cardAudience: { keep: async (id, audience) => void audiences.set(id, audience), read: async (id) => audiences.get(id) ?? null },
        now: () => clock.now,
    });
    return { approvals, orbit, cards, replies, lines, dmSent, written, run, clock, gitHub };
}

const input = (overrides: Partial<ProposeInput> = {}): ProposeInput => ({ botId: 'b1', roomId: SPACE, person: KHALID, toolName: 'send_email', toolTitle: 'Send email', entry: ENTRY, args: ARGS, decision: ASK, ...overrides });
const tap = (ask: string, revision: number, t: Record<string, unknown>) => ({ ask, revision, tap: t as never });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const fits = (prompt: string) => (prompt.includes('Say that you did it') ? 'Khalid, I sent the email for you.' : prompt.includes('did not do it') ? "Khalid, I didn't send the email." : prompt.includes('changed') ? 'Khalid, I changed the email and need your OK again.' : 'Khalid, I need your OK to send an email for you.');

let s: Setup;
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    s = setup({ write: fits });
});
afterEach(() => vi.useRealTimers());

/** Proposes, then says the line that asks, as the bot's reply does: what comes after it may be said now. */
async function proposeSaid(input: Parameters<ToolApprovals['propose']>[0]) {
    const proposed = await s.approvals.propose(input);
    if (proposed.kind === 'waiting' && proposed.lineId) s.approvals.askLineSaid([proposed.lineId]);
    return proposed;
}

describe('the card in a bubble', () => {
    it('asked by holding the button: how it ends is told to that person alone, never said to the bubble', async () => {
        await proposeSaid(input({ spoken: true, cardOnly: true, alone: true }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        await settle();
        expect(s.lines).toEqual([]);
        expect(s.replies.map((reply) => [reply.person.playerId, reply.text])).toEqual([[7, "Khalid, I didn't send the email."]]);
    });

    /** A card asked in one bot server, tapped "Don't send" in another that started since. */
    async function declinedAfterRestart(asked: Partial<ProposeInput>, store: 'kept' | 'lost' = 'kept') {
        const audiences = new Map<string, string>();
        s = setup({ write: fits, audiences });
        const before = s.orbit;
        await proposeSaid(input(asked));
        if (store === 'lost') audiences.clear();
        s = setup({ write: fits, orbit: before, audiences });
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        await settle();
        return { lines: s.lines, told: s.replies.map((reply) => [reply.person.playerId, reply.text]) };
    }

    it('asked by holding the button, stays its person\'s alone after a restart', async () => {
        expect(await declinedAfterRestart({ alone: true })).toEqual({ lines: [], told: [[7, "Khalid, I didn't send the email."]] });
    });

    /** A typed line answered while Khalid was alone with the Brick (see PrivateTurn). */
    const typedAlone = <T>(work: () => Promise<T>) => inTurn({ playerId: 7, spaceName: SPACE, typed: true }, work);
    /** Records, for each line said in the bubble, whose turn it was said in: BotClient sends it to that person alone. */
    function linesSaidFor() {
        const nearby = (s.approvals as unknown as { deps: { nearby: { say: (...args: unknown[]) => Promise<void> } } }).deps.nearby;
        const saidFor: Array<number | undefined> = [];
        vi.spyOn(nearby, 'say').mockImplementation(async () => void saidFor.push(privateTurn()?.playerId));
        return saidFor;
    }
    async function decline() {
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        await settle();
    }

    it('asked by a line typed while alone: how it ends is said as theirs alone, not as a private reply', async () => {
        const saidFor = linesSaidFor();
        await typedAlone(() => proposeSaid(input()));
        await decline();
        expect(saidFor).toEqual([7]);
        expect(s.replies).toEqual([]);
    });

    it('asked by a line typed while alone, stays so after a restart', async () => {
        const audiences = new Map<string, string>();
        s = setup({ write: fits, audiences });
        const before = s.orbit;
        await typedAlone(() => proposeSaid(input()));
        s = setup({ write: fits, orbit: before, audiences });
        const saidFor = linesSaidFor();
        await decline();
        expect(saidFor).toEqual([7]);
    });

    it('asked by a line typed while alone, is shown and said to them under the number a reload gave them', async () => {
        const nearby = (s.approvals as unknown as { deps: { nearby: { say: (...args: unknown[]) => Promise<void>; card: (...args: unknown[]) => Promise<void> } } }).deps.nearby;
        await typedAlone(() => proposeSaid(input()));
        const said: unknown[] = [];
        const shown: unknown[] = [];
        vi.spyOn(nearby, 'say').mockImplementation(async () => void said.push(privateTurn()));
        vi.spyOn(nearby, 'card').mockImplementation(async () => void shown.push(privateTurn()));
        const back = { ...KHALID, playerId: 12 };
        await s.approvals.personBack('b1', SPACE, back);
        shown.length = 0;
        await s.approvals.handleTap('b1', SPACE, back, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        await settle();
        const theirs = expect.objectContaining({ playerId: 12, who: 'uuid-khalid', typed: true });
        expect(said).toEqual([theirs]);
        expect(shown.length).toBeGreaterThan(0);
        for (const turn of shown) expect(turn).toEqual(theirs);
    });

    it.each([
        ['typed while alone', true],
        ['asked by holding the button', undefined],
    ] as const)('%s: a reload while the tool runs still shows them how it ended', async (_how, typed) => {
        let finish: (value: unknown) => void = () => {};
        s = setup({ write: fits, runResult: () => new Promise((resolve) => (finish = resolve)) });
        const nearby = (s.approvals as unknown as { deps: { nearby: { say: (...args: unknown[]) => Promise<void>; card: (...args: unknown[]) => Promise<void>; reply: (...args: unknown[]) => Promise<void> } } }).deps.nearby;
        await inTurn({ playerId: 7, spaceName: SPACE, ...(typed ? { typed } : {}) }, () => proposeSaid(input()));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        await s.approvals.personBack('b1', SPACE, { ...KHALID, playerId: 12 });
        const turns: unknown[] = [];
        for (const name of ['say', 'card', 'reply'] as const) vi.spyOn(nearby, name).mockImplementation(async () => void turns.push(privateTurn()?.playerId));
        finish([{ type: 'text', text: 'Sent' }]);
        for (let i = 0; i < 5; i++) await settle();
        // The card as it ended, and the line about it
        expect(turns).toEqual([12, 12]);
    });

    it('asked in front of everyone, is still said to everyone after a restart', async () => {
        expect(await declinedAfterRestart({})).toEqual({ lines: ["Khalid, I didn't send the email."], told: [] });
    });

    it('with nothing kept about it, is its person\'s alone after a restart', async () => {
        expect(await declinedAfterRestart({}, 'lost')).toEqual({ lines: [], told: [[7, "Khalid, I didn't send the email."]] });
    });

    it('asked again by holding the button, stays theirs alone after a restart', async () => {
        const audiences = new Map<string, string>();
        s = setup({ write: fits, audiences });
        await proposeSaid(input());
        await inTurn({ playerId: 7, spaceName: SPACE }, () => s.approvals.propose(input()));
        expect([...audiences.values()]).toEqual(['alone']);
    });

    it('asked in front of everyone and again by typing while alone, ends for that person alone, also after a restart', async () => {
        const audiences = new Map<string, string>();
        s = setup({ write: fits, audiences });
        await proposeSaid(input());
        await typedAlone(() => s.approvals.propose(input()));
        expect([...audiences.values()]).toEqual(['typed']);
        const saidFor = linesSaidFor();
        await decline();
        expect(saidFor).toEqual([7]);
    });

    it('asked in a held turn, is its person\'s alone without being told so', async () => {
        await inTurn({ playerId: 7, spaceName: SPACE }, () => proposeSaid(input()));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        await settle();
        expect(s.lines).toEqual([]);
        expect(s.replies).toHaveLength(1);
    });

    it('goes to the person who asked, as the same card, saved for a bubble and never as a direct message', async () => {
        const result = await proposeSaid(input());
        expect(result.kind).toBe('waiting');
        expect(s.dmSent).toHaveLength(0);
        expect(s.cards).toHaveLength(1);
        expect(s.cards[0].person.playerId).toBe(7);
        expect(s.cards[0].ask).toMatchObject({ id: 'act_1', revision: 1, title: 'Send email', actsAs: 'Gmail', everyTime: true });
        expect(s.cards[0].ask.lines.map((line) => line.text)).toContain('Hi Fahad, our launch moves two weeks.');
        expect(s.orbit.actions.get('act_1')).toMatchObject({ requesterKey: 'uuid-khalid', conversationKey: `near:${SPACE}`, toolName: 'send_email', arguments: ARGS });
        expect(s.run).not.toHaveBeenCalled();
    });

    it('tells the model one plain line for everyone to read is the whole reply, with nothing from the card in it', async () => {
        const result = (await proposeSaid(input())) as { kind: 'waiting'; result: { status: string; message: string }; line?: string };
        expect(result.result.status).toBe('waiting_for_ok');
        expect(result.result.message).toContain('Write nothing more');
        expect(result.line).toBe('Khalid, I need your OK to send an email for you.');
        // Nothing the person typed or the card holds reaches the line, or what words it
        expect(JSON.stringify(s.written)).not.toMatch(/Fahad|launch|example\.com/);
        expect(s.written[0].prompt).toContain('Tool: Send email');
        expect(s.written[0].prompt).toContain('Person: Khalid');
    });

    it('is not shown to a person who is not in the bubble: nothing is done and the saved action is closed', async () => {
        s = setup({ cardFails: true });
        const result = await proposeSaid(input());
        expect(result.kind).toBe('failed');
        expect(s.orbit.actions.get('act_1')!.status).toBe('closed');
    });

    it('asks again for nothing it already shows: the same call twice is one card', async () => {
        await proposeSaid(input());
        const again = await proposeSaid(input());
        expect(again.kind).toBe('waiting');
        expect(s.cards).toHaveLength(1);
    });

    it('is not shown at all where bubbles have no cards set up', async () => {
        const approvals = new ToolApprovals({ orbit: new FakeOrbit() as never, cards: { send: async () => '$', say: async () => undefined }, gate: { decide: async () => ASK } as never, tools: { find: async () => ENTRY, run: s.run } });
        expect((await approvals.propose(input())).kind).toBe('failed');
    });
});

describe('the line everyone reads', () => {
    it("is the title as it is when the extra AI reply fails or does not fit, never anything from the card", async () => {
        for (const write of [() => null, () => 'Khalid, I will email fahad@example.com about the launch!', () => 'Sure thing', () => { throw new Error('timeout'); }, () => '']) {
            s = setup({ write });
            const result = (await proposeSaid(input())) as { line?: string };
            expect(result.line).toBe('Khalid, I need your OK for Send email.');
        }
    });

    it('has no name to start with when the person has none', async () => {
        s = setup({ write: () => null });
        const result = (await proposeSaid(input({ person: { uuid: 'uuid-khalid', name: null, playerId: 7 } }))) as { line?: string };
        expect(result.line).toBe('I need your OK for Send email.');
    });

    it('says the email went out once it ran, for everyone, with what the tool said only on the card', async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.lines).toEqual(['Khalid, I sent the email for you.']);
        const ended = s.cards.at(-1)!.ask;
        expect(ended.answer).toMatchObject({ option: 'approve', result: 'Sent to fahad@example.com' });
        expect(s.lines.join(' ')).not.toContain('fahad');
    });

    it("says it didn't send after Don't send, after X and after no answer, so nobody can tell which", async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await proposeSaid(input({ args: { ...ARGS, subject: 'Other' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_2', 1, { action: 'close' }));
        expect(s.lines).toEqual(["Khalid, I didn't send the email.", "Khalid, I didn't send the email."]);
        expect(s.run).not.toHaveBeenCalled();
    });

    it('says how it ended only after the line that asks, even when the person taps first', async () => {
        const proposed = await s.approvals.propose(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        expect(s.lines).toEqual([]);
        s.approvals.askLineSaid([(proposed as { lineId?: string }).lineId!]);
        await settle();
        expect(s.lines).toEqual(["Khalid, I didn't send the email."]);
    });

    it('does not hold how it ended back for ever when the line that asks is never said', async () => {
        vi.useFakeTimers();
        try {
            await s.approvals.propose(input());
            const tapped = s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
            await vi.advanceTimersByTimeAsync(21_000);
            await tapped;
            expect(s.lines).toEqual(["Khalid, I didn't send the email."]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('says it once when nobody answers, and the card ends as closed for lack of an answer', async () => {
        vi.useFakeTimers();
        await proposeSaid(input());
        s.clock.now = Date.parse('2026-11-04T12:10:30.000Z');
        // Orbit still has it waiting, past its time
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect(s.lines).toEqual(["Khalid, I didn't send the email."]);
        expect(s.cards.at(-1)!.ask.answer).toEqual({ expired: true });
        // Another tap later says nothing more
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
        expect(s.lines).toHaveLength(1);
    });

    it('waits longer when the person asks for more time', async () => {
        vi.useFakeTimers();
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'moreTime' }));
        s.clock.now = Date.parse('2026-11-04T12:10:30.000Z');
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        // The new time (12:20) has not come, so the card is still waiting and nothing was said
        expect(s.lines).toEqual([]);
    });

    it('says nothing it cannot know when the call may have run', async () => {
        s = setup({ write: fits, runResult: { error: 'no answer', outcome: 'unknown' } });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.lines).toEqual([]);
    });

    it("says it didn't when the call failed", async () => {
        s = setup({ write: fits, runResult: { error: 'refused', outcome: 'failed' } });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.lines).toEqual(["Khalid, I didn't send the email."]);
    });
});

describe('what the person says while the card waits', () => {
    it('closes the card as something else said, and a new card for the same tool reads as a change', async () => {
        await proposeSaid(input());
        await s.approvals.onPersonMessage('b1', SPACE, KHALID);
        expect(s.cards.at(-1)!.ask.answer).toEqual({ typed: true });
        const result = (await proposeSaid(input({ args: { ...ARGS, body: 'Hi Fahad, it moves three weeks.' } }))) as { line?: string };
        expect(result.line).toBe('Khalid, I changed the email and need your OK again.');
        expect(s.written.at(-1)!.prompt).toContain('changed what you were going to do');
        expect(s.cards.at(-1)!.ask.id).toBe('act_2');
    });

    it('reads a new card long after as a new ask, not a change', async () => {
        await proposeSaid(input());
        await s.approvals.onPersonMessage('b1', SPACE, KHALID);
        s.clock.now += 10 * 60_000;
        const result = (await proposeSaid(input({ args: { ...ARGS, subject: 'Other' } }))) as { line?: string };
        expect(result.line).toBe('Khalid, I need your OK to send an email for you.');
    });

    it("keeps one card per tool: another person's words never close it", async () => {
        await proposeSaid(input());
        await s.approvals.onPersonMessage('b1', SPACE, { uuid: 'uuid-sara', name: 'Sara', playerId: 4 });
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('does not hold how a card ended back after Review again said the line that asks', async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
        await settle();
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 2, { action: 'reviewAgain' }));
        await settle();
        const shown = s.lines.length;
        expect(s.lines.at(-1)).toBe('Khalid, I need your OK to send an email for you.');
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_2', 1, { action: 'close' }));
        await settle();
        expect(s.lines).toHaveLength(shown + 1);
        expect(s.lines.at(-1)).toBe("Khalid, I didn't send the email.");
    });

    it("tells the label of the main button while a card waits, for the answer to a yes that never sends", async () => {
        expect(s.approvals.waitingLabel('b1', SPACE, KHALID)).toBeUndefined();
        await proposeSaid(input());
        expect(s.approvals.waitingLabel('b1', SPACE, KHALID)).toBe('Send email');
        expect(s.approvals.waitingLabel('b1', SPACE, { uuid: 'uuid-sara', name: 'Sara', playerId: 4 })).toBeUndefined();
        await s.approvals.replyPrivately('b1', SPACE, KHALID, 'Tap Send email on the card to go ahead.');
        expect(s.replies).toEqual([expect.objectContaining({ person: KHALID, text: 'Tap Send email on the card to go ahead.' })]);
        expect(s.lines).toEqual([]);
        expect(s.run).not.toHaveBeenCalled();
    });
});

describe('a tap in a bubble', () => {
    it('runs the saved call once, only for the person who asked', async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, { uuid: 'uuid-sara', name: 'Sara', playerId: 4 }, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.run.mock.calls[0][3]).toEqual(ARGS);
    });

    it('never shows a bubble card to a direct message or the other way round', async () => {
        await proposeSaid(input());
        // The same card id from a direct message with the same person does nothing
        await s.approvals.handleTap('b1', '!dm:matrix.test', { uuid: 'uuid-khalid', name: 'Khalid', matrixUserId: '@k:matrix.test' }, tap('act_1', 1, { action: 'close' }));
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('ends what allow more remembered in the bubble, not in a direct message, on Ask me again', async () => {
        await proposeSaid(input({ decision: { ...ASK, heading: 'changesThings' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 2, { action: 'askAgain' }));
        await settle();
        expect(s.orbit.revoked).toEqual([`near:${SPACE}`]);
    });

    it('keeps what allow more remembered alive when the person writes in the bubble', async () => {
        await proposeSaid(input({ decision: { ...ASK, heading: 'changesThings' } }));
        s.approvals.touch('b1', SPACE, KHALID);
        expect(s.orbit.touched).toEqual([]);
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        s.approvals.touch('b1', SPACE, KHALID);
        await settle();
        expect(s.orbit.touched).toEqual([`near:${SPACE}`]);
    });
});

describe('a person who comes back to the bubble', () => {
    it('gets the card that still waits again, as the same card', async () => {
        await proposeSaid(input());
        s.cards.length = 0;
        await s.approvals.personBack('b1', SPACE, { uuid: 'uuid-khalid', name: 'Khalid', playerId: 12 });
        expect(s.cards).toHaveLength(1);
        expect(s.cards[0].person.playerId).toBe(12);
        expect(s.cards[0].ask).toMatchObject({ id: 'act_1', revision: 1 });
        expect(s.cards[0].ask.answer).toBeUndefined();
    });

    it('gets a card that ended as it ended, and the replies only they saw, once each', async () => {
        await proposeSaid(input());
        await s.approvals.replyPrivately('b1', SPACE, KHALID, 'Tap Send email on the card to go ahead.');
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
        s.cards.length = 0;
        s.replies.length = 0;
        await s.approvals.personBack('b1', SPACE, { uuid: 'uuid-khalid', name: 'Khalid', playerId: 12 });
        expect(s.cards[0].ask.answer).toEqual({ closed: true });
        expect(s.replies).toHaveLength(1);
        expect(s.replies[0].text).toBe('Tap Send email on the card to go ahead.');
    });

    it("gives nobody else's cards or replies", async () => {
        await proposeSaid(input());
        s.cards.length = 0;
        await s.approvals.personBack('b1', SPACE, { uuid: 'uuid-sara', name: 'Sara', playerId: 4 });
        expect(s.cards).toHaveLength(0);
    });

    it('every card it sends is the whole card, so the game never drops it', async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
        await s.approvals.personBack('b1', SPACE, { uuid: 'uuid-khalid', name: 'Khalid', playerId: 12 });
        for (const { ask } of s.cards) {
            expect(ask).toMatchObject({ v: 1, kind: 'approval', id: expect.any(String), revision: expect.any(Number), title: expect.any(String), lines: expect.any(Array), options: expect.any(Array), expiresAt: expect.any(Number), now: expect.any(Number), waitMinutes: expect.any(Number) });
        }
    });
});

describe('a line written before the card appeared (#1661)', () => {
    /** What AIService does at the start of the bot's turn for a line from Khalid that reached it at `heardAt`. */
    function turnFor(approvals: ToolApprovals, heardAt: number) {
        const service = new AIService(null!, null!, '');
        service.useApprovals(approvals);
        vi.spyOn(service, 'quickGenerate').mockResolvedValue('OTHER');
        const botClient = {
            getPersonForArtifacts: () => ({ signedIn: true, identifier: 'uuid-khalid', name: 'Khalid' }),
            takeSpoken: () => false,
            lineHeardAt: () => heardAt,
        };
        return service['whileCardWaits']('b1', 7, 'and the budget too', 'prov', SPACE, botClient as never);
    }

    it('does not close an OK card it was written before, which goes on waiting for a tap', async () => {
        const writtenAt = s.clock.now;
        s.clock.now += 5_000;
        await proposeSaid(input());
        const shown = s.cards.length;

        expect(await turnFor(s.approvals, writtenAt)).toBe(false);
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
        expect(s.cards).toHaveLength(shown);

        // The tap still works on it
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('still closes it with a line written after it appeared', async () => {
        await proposeSaid(input());
        s.clock.now += 5_000;
        expect(await turnFor(s.approvals, s.clock.now)).toBe(false);
        expect(s.orbit.actions.get('act_1')!.status).toBe('closed');
        expect(s.cards.at(-1)!.ask.answer).toEqual({ typed: true });
    });

    it('does not answer a question card it was written before, and a line after it does', async () => {
        const clock = { now: Date.parse('2026-11-04T12:00:00.000Z') };
        const shownTo: Array<{ answer?: unknown }> = [];
        const nearby = { card: async (_b: string, _r: string, _p: Asker, field: { answer?: unknown }) => void shownTo.push(field), reply: async () => undefined, say: async () => undefined, write: async () => null };
        const questions = new QuestionCards({ cards: { send: async () => '$x', say: async () => undefined }, nearby: nearby as never, waitMinutes: async () => 10, picked: async () => undefined, now: () => clock.now });
        const approvals = new ToolApprovals({ orbit: new FakeOrbit() as never, cards: { send: async () => '$x', say: async () => undefined }, nearby: nearby as never, gate: { decide: async () => ASK } as never, tools: { find: async () => ENTRY, run: vi.fn() }, questions, now: () => clock.now });
        const writtenAt = clock.now;
        clock.now += 5_000;
        await approvals.askQuestion({ botId: 'b1', roomId: SPACE, person: KHALID, asked: { question: 'Which style?', choices: [{ id: 'c1', label: 'Pop' }, { id: 'c2', label: 'Lo-fi' }], multiple: false } });

        await turnFor(approvals, writtenAt);
        expect(questions.hasWaiting('b1', SPACE, KHALID)).toBe(true);
        expect(shownTo.at(-1)!.answer).toBeUndefined();

        clock.now += 5_000;
        await turnFor(approvals, clock.now);
        expect(questions.hasWaiting('b1', SPACE, KHALID)).toBe(false);
        expect(shownTo.at(-1)!.answer).toEqual({ typed: true });
    });
});

describe('GitHub saying no to a call the owner approved (permission card, 7 Dec 2026)', () => {
    const CARD = { repo: 'BAWES-Universe/universe-ux', account: 'BAWES-Universe', accountType: 'Organization', case: 'not_let_in', yours: false, partly: true };
    const refusedAnswer = () => ({ error: 'GitHub said no (403). Universe is not let into BAWES-Universe/universe-ux yet.', outcome: 'failed', githubAccess: { ...CARD } });

    it('shows the owner their card where the card that asked was, and nobody reads it in the line or on the card', async () => {
        s = setup({ write: fits, runResult: refusedAnswer });
        await proposeSaid(input({ ownersCard: true }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.gitHub).toEqual([{ place: { botId: 'b1', roomId: SPACE, person: KHALID, nearby: true }, card: CARD }]);
        expect(JSON.stringify(s.cards.at(-1)!.ask)).not.toContain('githubAccess');
        expect(s.lines.join(' ')).not.toContain('githubAccess');
    });

    it('shows no card when someone other than the owner asked (or the card was rebuilt without knowing)', async () => {
        s = setup({ write: fits, runResult: refusedAnswer });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.gitHub).toEqual([]);
        expect(JSON.stringify(s.cards.at(-1)!.ask)).not.toContain('githubAccess');
    });

    it('keeps the owner\'s card on the card Review again shows in its place', async () => {
        s = setup({ write: fits, runResult: refusedAnswer });
        await proposeSaid(input({ ownersCard: true }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'close' }));
        await settle();
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 2, { action: 'reviewAgain' }));
        await settle();
        const again = s.cards.at(-1)!.ask;
        expect(again.id).toBe('act_2');
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_2', again.revision, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.gitHub).toEqual([{ place: { botId: 'b1', roomId: SPACE, person: KHALID, nearby: true }, card: CARD }]);
    });

    it('takes the card out of an App batch answer too, and shows it to the owner', async () => {
        s = setup({ write: fits, runResult: () => ({ error: 'One of the actions failed.', outcome: 'failed', done: [{ ok: true }, { error: 'GitHub said no', githubAccess: { ...CARD } }] }) });
        await proposeSaid(input({ ownersCard: true }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.gitHub.map((one) => one.card)).toEqual([CARD]);
        expect(JSON.stringify(s.cards.at(-1)!.ask)).not.toContain('githubAccess');
    });
});
