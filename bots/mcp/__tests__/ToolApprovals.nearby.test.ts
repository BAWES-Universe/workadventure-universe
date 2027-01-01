/**
 * Tests for the card in nearby chat and voice (game #1658, mock 4): the card goes to the person who asked and nobody else,
 * everyone in the bubble reads one plain line made from the tool's title and the person's name only, a yes never sends,
 * and a person who comes back gets their cards and replies again. Orbit is a small in-memory stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_BATCH_TOOL } from '../AppActions';
import { ToolApprovals, type Asker, type ProposeInput } from '../ToolApprovals';
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';
import type { AskField } from '../ApprovalCard';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';
import { QuestionCards } from '../QuestionCards';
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

function setup(options: { write?: (prompt: string) => string | null | Promise<string | null>; runResult?: unknown; cardFails?: boolean; ownChat?: (botId: string, personUuid: string) => Promise<string | undefined> } = {}): Setup {
    const orbit = new FakeOrbit();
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
        ownChat: options.ownChat,
        gitHubCard: async (place, card) => void gitHub.push({ place, card }),
        now: () => clock.now,
    });
    return { approvals, orbit, cards, replies, lines, dmSent, written, run, clock, gitHub };
}

const input = (overrides: Partial<ProposeInput> = {}): ProposeInput => ({ botId: 'b1', roomId: SPACE, person: KHALID, toolName: 'send_email', toolTitle: 'Send email', entry: ENTRY, args: ARGS, decision: ASK, ...overrides });
const tap = (ask: string, revision: number, t: Record<string, unknown>) => ({ ask, revision, tap: t as never });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const fits = (prompt: string) => (prompt.includes('Say that you did it') ? 'Khalid, I sent the email for you.' : prompt.includes('did not do it') ? "Khalid, I didn't send the email." : prompt.includes('did not work') ? "Khalid, the email didn't work." : prompt.includes('changed') ? 'Khalid, I changed the email and need your OK again.' : 'Khalid, I need your OK to send an email for you.');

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

    it("says the email went out once it ran, for everyone, with what the tool said only on the asker's card", async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.lines).toEqual(['Khalid, I sent the email for you.']);
        const ended = s.cards.at(-1)!.ask;
        expect(ended.answer).toMatchObject({ option: 'approve', result: 'It worked. Sent to fahad@example.com' });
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

    it("says it did not work when the call failed", async () => {
        s = setup({ write: fits, runResult: { error: 'refused', outcome: 'failed' } });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.lines).toEqual(["Khalid, the email didn't work."]);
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

describe('the line that says how it ended', () => {
    it('says it did not work when the run failed, never that it was not done', async () => {
        s = setup({ runResult: { error: 'Tool error: 2 of 5 sent', outcome: 'failed' } });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.written.at(-1)!.prompt).toContain('Say that you tried and it did not work.');
        expect(s.lines.at(-1)).toBe("Khalid, Send email didn't work.");
    });

    it.each([
        ['an App\'s own reason, which follows our words', { error: 'Tool error: no such address', outcome: 'failed' }, "It didn't work. No such address"],
        ['a line for the bot about what the service answered', { error: 'The service did not do it (it answered 404). Say so in one plain line.', outcome: 'failed' }, "It didn't work."],
        ['a line for the bot about a key', { error: 'The service did not accept the key, so it may have stopped working. This was not done. Tell the person to open Apps and tap Replace key.', outcome: 'failed' }, "It didn't work."],
        ["a shared job's line", { error: "That didn't work just now.", outcome: 'failed' }, "It didn't work."],
        ['Orbit\'s GitHub line about access', { error: 'Tool error: GitHub said no to writing files (403: Resource not accessible by integration). Universe is not let into acme/site yet. Nothing was changed. Tell them in one short line that you can\'t reach site yet.', outcome: 'failed' }, "It didn't work."],
        ['a GitHub refusal that comes with the access card', { error: 'Tool error: GitHub said no to writing files (404: Not Found).', outcome: 'failed', githubAccess: { repo: 'acme/site', account: 'acme', case: 'not_let_in' } }, "It didn't work."],
        ['Orbit\'s line about a saved key that stopped working', { error: 'Tool error: GitHub no longer takes the key the person saved for site, so Universe forgot it. Nothing was changed. Tell them in one short line.', outcome: 'failed' }, "It didn't work."],
        ['Orbit\'s line for an action that is off', { error: 'Tool error: Send email is off for Scout in Gmail. Nothing in this request was done. Tell the person, and offer what you may still do; do not ask for it again.', outcome: 'failed' }, "It didn't work."],
        ['Orbit\'s line that only the Brick can act on', { error: 'Tool error: The person\'s OK for this change ran out before it could be made, so nothing was changed on GitHub. Ask for it again: the person gets a new card.', outcome: 'failed' }, "It didn't work."],
        ['a line for the Brick that says so past the cut', { error: `Tool error: Universe is not let into acme/${'very-long-name-'.repeat(25)} yet. Tell them in one short line.`, outcome: 'failed' }, "It didn't work."],
        ["Orbit's line when GitHub says no and Universe is let in", { error: 'Tool error: GitHub said no to writing files (404: Not Found). Universe is let into this repository and the person may change it, so what was asked may not exist (a file, a branch or a number), or a rule on the repository (like a protected branch) refused it. Say so plainly, and check the name with the person.', outcome: 'failed' }, "It didn't work."],
        ["Orbit's line when it could not find out why", { error: 'Tool error: GitHub said no to writing files (403: Forbidden). Universe could not find out why just now. Tell the person plainly; if it is about access, Apps › GitHub › Where it works shows where Universe is let in.', outcome: 'failed' }, "It didn't work."],
        ['an ordinary reason from GitHub', { error: 'Tool error: GitHub said no to adding a label (422: Validation Failed).', outcome: 'failed' }, "It didn't work. GitHub said no to adding a label (422: Validation Failed)."],
        ['a reason written for the model', { error: 'Tool error: {"code":"bad_to"}', outcome: 'failed' }, "It didn't work."],
        ['a line that is not the App\'s', { error: 'That App is off. Carry on without it.', outcome: 'not_sent' }, "It didn't work, so nothing was done."],
        ["the connector's own line", { error: "Couldn't reach it. Nothing ran", outcome: 'not_sent' }, "Couldn't reach it. Nothing ran"],
    ])("puts on the asker's card after a failure: %s", async (_what, runResult, shown) => {
        s = setup({ runResult });
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.cards.at(-1)!.ask.answer?.result).toBe(shown);
        expect(s.lines.join(' ')).not.toContain('address');
    });

    it.each([
        ['a look-up, when their own chat would answer it', 'looksUp', 'Scout', 'It worked. Ask Scout in your own chat to read the answer.'],
        ['a look-up, when it would not', 'looksUp', undefined, 'It worked.'],
        ['anything else', 'changesThings', 'Scout', 'It worked.'],
    ] as const)("puts only Universe's words on the asker's card after %s", async (_what, heading, name, shown) => {
        const asked: string[] = [];
        // An answer that is data, so there is none to show
        s = setup({ runResult: [{ type: 'text', text: '{"to":"fahad@example.com"}' }], ownChat: async (_bot, person) => (asked.push(person), name) });
        await proposeSaid(input({ decision: { ...ASK, heading } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.cards.at(-1)!.ask.answer?.result).toBe(shown);
        expect(JSON.stringify(s.cards.at(-1)!.ask.answer)).not.toContain('fahad');
        expect(asked).toEqual(heading === 'looksUp' ? ['uuid-khalid'] : []);
        expect(s.cards.at(-1)!.ask.answer?.resultKind).toBe(heading === 'looksUp' && name ? 'ownChat' : 'worked');
    });

    const short = 'Your next meeting is at 3 PM.';
    const middling = `Here is the week. ${'Standup every morning. '.repeat(8)}`.trim();
    const long = `Here is the month. ${'Standup every morning. '.repeat(20)}`.trim();
    const hint = 'It worked. Ask Scout in your own chat to read the answer.';
    it.each([
        ['a short answer, the Brick\'s owner', short, 'Scout', short],
        ['a short answer, someone else', short, undefined, short],
        ['a longer answer, whole', middling, undefined, middling],
        ['a very long answer, cut', long, undefined, `${long.slice(0, 299).trimEnd()}…`],
        ['data, the owner', '{"events":[{"title":"Standup"}]}', 'Scout', hint],
        ['data, someone else', '{"events":[{"title":"Standup"}]}', undefined, 'It worked.'],
        ['text written for the model', 'Found 3. Call get_event with next_cursor.', undefined, 'It worked.'],
    ])("shows a look-up's answer on the asker's card and nowhere else: %s", async (_what, text, name, shown) => {
        s = setup({ runResult: [{ type: 'text', text }], ownChat: async () => name });
        await proposeSaid(input({ decision: { ...ASK, heading: 'looksUp' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.cards.at(-1)!.ask.answer?.result).toBe(shown);
        // What everyone reads or hears, and what the extra reply that writes it was given
        const shared = JSON.stringify([s.lines, s.written]);
        for (const words of ['meeting is at', 'Standup', 'get_event']) expect(shared).not.toContain(words);
    });

    it('keeps a look-up answer that matches a card message as the App supplied it', async () => {
        s = setup({ runResult: [{ type: 'text', text: 'It worked.' }] });
        await proposeSaid(input({ decision: { ...ASK, heading: 'looksUp' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.cards.at(-1)!.ask.answer?.result).toBe('It worked.');
        expect(s.cards.at(-1)!.ask.answer?.resultKind).toBeUndefined();
    });

    it('keeps the whole result under the existing card limit with its introduction', async () => {
        s = setup({ runResult: [{ type: 'text', text: 'x'.repeat(300) }] });
        await proposeSaid(input({ decision: { ...ASK, heading: 'changesThings' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        const result = s.cards.at(-1)!.ask.answer?.result;
        expect(result).toHaveLength(300);
        expect(result).toMatch(/^It worked\. x+…$/);
    });

    it("says it worked before the App's line after anything that is not a look-up", async () => {
        s = setup({ runResult: [{ type: 'text', text: short }] });
        await proposeSaid(input({ decision: { ...ASK, heading: 'changesThings' } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.cards.at(-1)!.ask.answer?.result).toBe(`It worked. ${short}`);
        expect(JSON.stringify(s.lines)).not.toContain('meeting is at');
    });

    it('does not say it worked when the App answered that an action of it failed', async () => {
        const answer = [{ type: 'text', text: JSON.stringify({ successful: false, data: { results: [{ index: 0, tool_slug: 'send_email', error: 'bounced' }] } }) }];
        s = setup({ runResult: answer });
        await proposeSaid(input({ toolName: APP_BATCH_TOOL, args: { tools: [{ tool_slug: 'send_email', arguments: ARGS }] } }));
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.cards.at(-1)!.ask.answer?.result).toBeUndefined();
    });

    it('still says it was not done after a no', async () => {
        await proposeSaid(input());
        await s.approvals.handleTap('b1', SPACE, KHALID, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        expect(s.written.at(-1)!.prompt).toContain('Say that you did not do it.');
        expect(s.lines.at(-1)).toBe("Khalid, I didn't send the email.");
    });

    it('still says it was not done when nobody answered', async () => {
        vi.useFakeTimers();
        await proposeSaid(input());
        s.clock.now += 11 * 60_000;
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        expect(s.cards.at(-1)!.ask.answer).toEqual({ expired: true });
        expect(s.written.at(-1)!.prompt).toContain('Say that you did not do it.');
        expect(s.lines.at(-1)).toBe("Khalid, I didn't send the email.");
        expect(s.run).not.toHaveBeenCalled();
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
