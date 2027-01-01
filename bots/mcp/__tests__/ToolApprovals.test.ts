/**
 * Tests for the card and its taps (game #1657): the card is shown and the call waits there, an approval runs the saved
 * call once after the checks run again, every other tap does what the mock says, and nothing that may have run is sent
 * again. Orbit is a small in-memory stand-in with the same moves (one winner per tap).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, answerFor, allowedMoreLine, type Outcome, type ProposeInput } from '../ToolApprovals';
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';

const ROOM = '!dm:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara', matrixUserId: '@sara:matrix.test', isGuest: false };
const ENTRY: ToolServerEntry = { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp-1', serverName: 'Linear', title: 'Create issue' };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ARGS = { team: 'WEB', title: 'Fix login' };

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

interface Setup {
    approvals: ToolApprovals;
    orbit: FakeOrbit;
    sent: Array<{ content: Record<string, any>; eventId: string }>;
    said: string[];
    outcomes: Outcome[];
    run: ReturnType<typeof vi.fn>;
    decide: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
}

function setup(options: { runResult?: unknown; followUp?: () => Promise<boolean>; alone?: () => boolean; sendFails?: boolean; entry?: ToolServerEntry | null; verdict?: GateDecision; hold?: { call: number; until: Promise<void> } } = {}): Setup {
    const orbit = new FakeOrbit();
    const sent: Setup['sent'] = [];
    const said: string[] = [];
    const outcomes: Outcome[] = [];
    let n = 0;
    let calls = 0;
    const run = vi.fn(async () => options.runResult ?? [{ type: 'text', text: 'Created WEB-12' }]);
    const decide = vi.fn(async (): Promise<GateDecision> => options.verdict ?? ASK);
    const find = vi.fn(async () => (options.entry === undefined ? ENTRY : options.entry));
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                if (options.sendFails) throw new Error('matrix down');
                // A send that the chat is slow to take: it lands (is recorded) only once released, after the later ones
                if (options.hold && calls++ === options.hold.call) await options.hold.until;
                const eventId = `$card${n++}`;
                sent.push({ content, eventId });
                return eventId;
            },
            say: async (_bot, _room, text) => void said.push(text),
        },
        gate: { decide } as never,
        roomStillTheirs: options.alone ?? (() => true),
        tools: { find, run },
        followUp: async (outcome) => {
            outcomes.push(outcome);
            return options.followUp?.();
        },
        now: () => 1_000,
    });
    return { approvals, orbit, sent, said, outcomes, run, decide, find };
}

const input = (overrides: Partial<ProposeInput> = {}): ProposeInput => ({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'create_issue', toolTitle: 'Create issue', entry: ENTRY, args: ARGS, decision: ASK, ...overrides });
const tap = (ask: string, revision: number, t: Record<string, unknown>) => ({ ask, revision, tap: t as never });
const field = (content: Record<string, any>): AskField => (content['m.new_content'] ?? content)[ASK_KEY];
/** Lets the detached run finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let s: Setup;
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    s = setup();
});

describe("an App's line on a direct chat's card", () => {
    const answer = [{ type: 'text', text: 'Your next meeting is at 3 PM.' }];
    const failed = { error: 'Tool error: no such team', outcome: 'failed' };
    const fails = async () => false;

    it('keeps the fallback line out of a chat someone joined before the reply finished', async () => {
        let alone = true;
        s = setup({ runResult: answer, alone: () => alone, followUp: async () => {
            alone = false;
            return false;
        } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.outcomes).toEqual([expect.objectContaining({ result: 'Your next meeting is at 3 PM.' })]);
        expect(JSON.stringify(s.sent)).not.toContain('Your next meeting');
    });

    it('checks the chat again when a slow edit would repeat the fallback result', async () => {
        let release: () => void = () => undefined;
        let alone = true;
        s = setup({ alone: () => alone, followUp: fails, hold: { call: 1, until: new Promise<void>((resolve) => (release = resolve)) } });
        await s.approvals.propose(input());
        const edited = s.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        await settle();
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe('Created WEB-12');
        const before = s.sent.length;
        alone = false;
        release();
        await edited;
        expect(JSON.stringify(s.sent.slice(before))).not.toContain('Created WEB-12');
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    const throws = async () => {
        throw new Error('provider down');
    };

    it.each([
        ['the Brick said it', answer, async () => true, undefined],
        ['the Brick could not say it', answer, fails, 'Your next meeting is at 3 PM.'],
        ['saying it threw', answer, throws, 'Your next meeting is at 3 PM.'],
        ['a failure the Brick could not explain', failed, fails, "It didn't work. No such team"],
        ['a line for the bot about what the service answered', { error: 'The service did not do it (it answered 404). Say so in one plain line.', outcome: 'failed' }, fails, "It didn't work."],
        ['a line for the bot about a key', { error: 'The service did not accept the key, so it may have stopped working. This was not done. Tell the person to open Apps and tap Replace key.', outcome: 'failed' }, fails, "It didn't work."],
        ["a shared job's line", { error: "That didn't work just now.", outcome: 'failed' }, fails, "It didn't work."],
        ['Orbit\'s GitHub line about access', { error: 'Tool error: GitHub said no to writing files (403: Resource not accessible by integration). Universe is not let into acme/site yet. Nothing was changed. Tell them in one short line that you can\'t reach site yet.', outcome: 'failed' }, fails, "It didn't work."],
        ['a GitHub refusal that comes with the access card', { error: 'Tool error: GitHub said no to writing files (404: Not Found).', outcome: 'failed', githubAccess: { repo: 'acme/site', account: 'acme', case: 'not_let_in' } }, fails, "It didn't work."],
        ['Orbit\'s line about a saved key that stopped working', { error: 'Tool error: GitHub no longer takes the key the person saved for site, so Universe forgot it. Nothing was changed. Tell them in one short line.', outcome: 'failed' }, fails, "It didn't work."],
        ['Orbit\'s line for an action that is off', { error: 'Tool error: Send email is off for Scout in Gmail. Nothing in this request was done. Tell the person, and offer what you may still do; do not ask for it again.', outcome: 'failed' }, fails, "It didn't work."],
        ['Orbit\'s line that only the Brick can act on', { error: 'Tool error: The person\'s OK for this change ran out before it could be made, so nothing was changed on GitHub. Ask for it again: the person gets a new card.', outcome: 'failed' }, fails, "It didn't work."],
        ['a line for the Brick that says so past the cut', { error: `Tool error: Universe is not let into acme/${'very-long-name-'.repeat(25)} yet. Tell them in one short line.`, outcome: 'failed' }, fails, "It didn't work."],
        ["Orbit's line when GitHub says no and Universe is let in", { error: 'Tool error: GitHub said no to writing files (404: Not Found). Universe is let into this repository and the person may change it, so what was asked may not exist (a file, a branch or a number), or a rule on the repository (like a protected branch) refused it. Say so plainly, and check the name with the person.', outcome: 'failed' }, fails, "It didn't work."],
        ["Orbit's line when it could not find out why", { error: 'Tool error: GitHub said no to writing files (403: Forbidden). Universe could not find out why just now. Tell the person plainly; if it is about access, Apps › GitHub › Where it works shows where Universe is let in.', outcome: 'failed' }, fails, "It didn't work."],
        ['an ordinary reason from GitHub', { error: 'Tool error: GitHub said no to adding a label (422: Validation Failed).', outcome: 'failed' }, fails, "It didn't work. GitHub said no to adding a label (422: Validation Failed)."],
        ['data, which is never a line', [{ type: 'text', text: '{"a":1}' }], fails, undefined],
    ])('is there only when nobody else says it: %s', async (_what, runResult, followUp, shown) => {
        s = setup({ runResult, followUp });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe(shown);
    });
});

describe('a card that also asks about changing a GitHub workflow (consensus 9 Dec 2026)', () => {
    const WORKFLOW = { ...ASK, coversWorkflows: true as const };
    const LINE = { text: "This changes a GitHub Actions workflow. It can run with this repository's secrets." };

    it('is one card with the added line last, saved as covering the workflow, and offers no "allow more"', async () => {
        await s.approvals.propose(input({ decision: WORKFLOW }));
        const saved = s.orbit.actions.get('act_1')!;
        expect(saved).toMatchObject({ coversWorkflows: true, rememberScope: null });
        const card = field(s.sent[0].content);
        expect(card.lines).toEqual([{ label: 'Team', text: 'WEB' }, { label: 'Title', text: 'Fix login' }, LINE]);
        expect(JSON.stringify(s.sent[0].content)).not.toContain('allow more');
    });

    it('is never covered by an "allow more" given before, and never joins a waiting card that did not ask about the workflow', async () => {
        s.orbit.grants.push({ id: 'g1', toolName: 'create_issue', fixed: { team: 'WEB' } });
        expect(await s.approvals.remembered(input({ decision: WORKFLOW }))).toBe(false);
        expect((await s.approvals.propose(input({ decision: WORKFLOW }))).kind).toBe('waiting');
        expect(s.sent).toHaveLength(1);
        // The same call without the workflow ask is another card
        s.orbit.grants = [];
        await s.approvals.propose(input());
        expect(s.sent).toHaveLength(2);
        expect(s.orbit.actions.get('act_2')!.coversWorkflows).toBeUndefined();
    });

    it('is saved under the Brick’s link the call goes through, and its tap runs on that same link with the claimed attempt as the call id (what Orbit binds the OK to)', async () => {
        await s.approvals.propose(input({ decision: WORKFLOW }));
        const saved = s.orbit.actions.get('act_1')!;
        // connectionRef is the Brick's server row (bot_mcp_servers id): Orbit's link takes the OK only for the server the call is sent to
        expect(saved.connectionRef).toBe(ENTRY.serverId);
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.find).toHaveBeenCalledWith('b1', 'create_issue', ENTRY.serverId);
        const [, ranOn, , , , use] = s.run.mock.calls[0] as [string, ToolServerEntry, string, unknown, string, { callId: string }];
        expect(ranOn.serverId).toBe(saved.connectionRef);
        expect(use.callId).toBe('att_act_1');
    });

    it('says plainly on the card that the check did not finish, with the call asking as it did before and no workflow line', async () => {
        const UNCHECKED = "Universe couldn't finish checking whether this changes a GitHub Actions workflow. If it does, Universe checks again before it goes ahead.";
        await s.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        const card = field(s.sent[0].content);
        expect(card.lines).toEqual([{ label: 'Team', text: 'WEB' }, { label: 'Title', text: 'Fix login' }, { text: UNCHECKED }]);
        expect(s.orbit.actions.get('act_1')!.coversWorkflows).toBeUndefined();
        // A finished check (the field absent) leaves the card as it was
        await s.approvals.propose(input({ decision: ASK, args: { ...ARGS, title: 'Other' } }));
        expect(JSON.stringify(field(s.sent[1].content).lines)).not.toContain('finish checking');
        const { withWorkflowLine } = await import('../ToolApprovals');
        const many = Array.from({ length: 25 }, (_, i) => ({ label: `F${i}`, text: 'x' }));
        expect(withWorkflowLine(many, false, true)[19]).toEqual({ text: UNCHECKED });
        // A card that asks about the workflow has its own line, never both
        expect(withWorkflowLine(many.slice(0, 2), true, true)).toEqual([...many.slice(0, 2), LINE]);
    });

    it('adds the line to a card that is already waiting when the same call asked again could not finish its check', async () => {
        const UNCHECKED = "Universe couldn't finish checking whether this changes a GitHub Actions workflow. If it does, Universe checks again before it goes ahead.";
        await s.approvals.propose(input());
        expect(JSON.stringify(field(s.sent[0].content).lines)).not.toContain('finish checking');
        const second = await s.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        expect(second.kind).toBe('waiting');
        // Still one card (one tap can never run it twice), now edited to carry the line once
        expect(s.orbit.actions.size).toBe(1);
        expect(field(s.sent.at(-1)!.content).lines).toEqual([{ label: 'Team', text: 'WEB' }, { label: 'Title', text: 'Fix login' }, { text: UNCHECKED }]);
        await s.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        expect(field(s.sent.at(-1)!.content).lines.filter((line: { text: string }) => line.text === UNCHECKED)).toHaveLength(1);
    });

    it('shows how the card ended even when the slow edit that adds the line lands after the tap settled it', async () => {
        let release: () => void = () => undefined;
        const held = setup({ hold: { call: 1, until: new Promise<void>((resolve) => (release = resolve)) } });
        await held.approvals.propose(input());
        // The edit (send 1) is slow; the tap is answered and run meanwhile
        const edited = held.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        await settle();
        await held.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(held.run).toHaveBeenCalledTimes(1);
        release();
        expect((await edited).kind).toBe('waiting');
        await settle();
        const last = field(held.sent.at(-1)!.content);
        // The last words the chat took show the result, not the question with its buttons again
        expect(last.answer).toEqual({ option: 'approve' });
        // A card that has been settled is never edited (the same call asked again is a new card)
        const ofFirst = () => held.sent.filter((m) => field(m.content).id === 'act_1').length;
        const edits = ofFirst();
        await held.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        expect(ofFirst()).toBe(edits);
    });

    it('does not draw the waiting card again when the slow edit returns while the tap is still running its tool; the end of the run draws it', async () => {
        let release: () => void = () => undefined;
        let finish: (value: unknown) => void = () => undefined;
        const held = setup({ hold: { call: 1, until: new Promise<void>((resolve) => (release = resolve)) } });
        held.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
        await held.approvals.propose(input());
        const edited = held.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        await settle();
        await held.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(held.run).toHaveBeenCalledTimes(1);
        const ofFirst = () => held.sent.filter((m) => field(m.content).id === 'act_1').length;
        const before = ofFirst();
        release();
        await edited;
        await settle();
        // Only the released edit itself landed: no second send of the waiting view while the tool runs
        expect(ofFirst()).toBe(before + 1);
        finish([{ type: 'text', text: 'Created WEB-12' }]);
        await settle();
        await settle();
        expect(field(held.sent.at(-1)!.content).answer).toEqual({ option: 'approve' });
    });

    it('stops a tap on a card that did not ask about a workflow when the check now finds the change touches one, and runs nothing', async () => {
        await s.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        s.decide.mockResolvedValue({ ...ASK, coversWorkflows: true });
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(JSON.stringify(s.sent.at(-1)!.content)).toContain("which this card didn't ask about, so nothing was changed");
        // A card that did ask about the workflow still runs
        const asked = setup({ verdict: { ...ASK, coversWorkflows: true } });
        await asked.approvals.propose(input({ decision: { ...ASK, coversWorkflows: true } }));
        await asked.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(asked.run).toHaveBeenCalledTimes(1);
    });

    it('keeps the line when the call’s own lines fill the card', async () => {
        const { withWorkflowLine } = await import('../ToolApprovals');
        const many = Array.from({ length: 25 }, (_, i) => ({ label: `F${i}`, text: 'x' }));
        const lines = withWorkflowLine(many, true);
        expect(lines).toHaveLength(20);
        expect(lines[19]).toEqual(LINE);
        expect(lines[18]).toEqual({ text: '…and 7 more details' });
        expect(withWorkflowLine(many.slice(0, 3), false)).toEqual(many.slice(0, 3));
    });
});

describe('showing the card', () => {
    it('saves the exact call, shows the card and tells the model it is waiting', async () => {
        const result = await s.approvals.propose(input());
        expect(result.kind).toBe('waiting');
        expect((result as unknown as { result: { status: string } }).result.status).toBe('waiting_for_ok');
        const saved = s.orbit.actions.get('act_1')!;
        expect(saved).toMatchObject({ requesterKey: 'uuid-sara', conversationKey: `dm:${ROOM}`, connectionRef: 's1', toolName: 'create_issue', heading: 'changesThings', toolFingerprint: 'fp-1', policyRevision: 4, arguments: ARGS });
        expect(saved.rememberScope).toEqual({ fixed: { team: 'WEB' }, varies: ['title'] });
        const card = field(s.sent[0].content);
        expect(card).toMatchObject({ id: 'act_1', revision: 1, title: 'Create issue', actsAs: 'Linear', waitMinutes: 10 });
        expect(card.lines).toEqual([{ label: 'Team', text: 'WEB' }, { label: 'Title', text: 'Fix login' }]);
        expect(s.run).not.toHaveBeenCalled();
    });

    it('uses the card wait the bot is set to', async () => {
        s.orbit.wait = 30;
        await s.approvals.propose(input());
        expect(field(s.sent[0].content).waitMinutes).toBe(30);
    });

    it('lets a remembered approval that covers the call run it with no card', async () => {
        s.orbit.grants.push({ id: 'g1', toolName: 'create_issue', fixed: { team: 'WEB' } });
        expect((await s.approvals.propose(input())).kind).toBe('run');
        expect(s.sent).toHaveLength(0);
        expect(s.orbit.log).not.toContain('create');
    });

    it('shows a card again for a team the approval does not cover', async () => {
        s.orbit.grants.push({ id: 'g1', toolName: 'create_issue', fixed: { team: 'WEB' } });
        expect((await s.approvals.propose(input({ args: { team: 'IOS', title: 'x' } }))).kind).toBe('waiting');
    });

    it('never looks for a remembered approval for deleting or sending, or for a tool nobody confirmed', async () => {
        s.orbit.grants.push({ id: 'g1', toolName: 'create_issue', fixed: { team: 'WEB' } });
        expect((await s.approvals.propose(input({ decision: { ...ASK, heading: 'deletesOrSends' } }))).kind).toBe('waiting');
        expect((await s.approvals.propose(input({ decision: { ...ASK, notReviewed: true } }))).kind).toBe('waiting');
        expect(s.orbit.actions.get('act_1')!.rememberScope).toBeNull();
        expect(s.orbit.actions.get('act_2')!.rememberScope).toBeNull();
        expect(field(s.sent[1].content)).toMatchObject({ notReviewed: true, everyTime: true });
    });

    it('does nothing when the card can not be shown, and closes the saved action so no tap can find it', async () => {
        s = setup({ sendFails: true });
        const result = await s.approvals.propose(input());
        expect(result.kind).toBe('failed');
        expect(s.orbit.actions.get('act_1')!.status).toBe('closed');
        expect(s.run).not.toHaveBeenCalled();
    });

    it('does nothing when Orbit can not be asked', async () => {
        s.orbit.down = true;
        expect((await s.approvals.propose(input())).kind).toBe('failed');
        expect(s.sent).toHaveLength(0);
    });
});

describe('Create (approve)', () => {
    it('runs the saved call once, tells Orbit it succeeded, and tells the bot what came back, never the card', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        // The call's id is the attempt's and the heading the saved action's: what an App on a connection is checked with (#2001)
        expect(s.run).toHaveBeenCalledWith('b1', ENTRY, 'create_issue', ARGS, 'uuid-sara', { callId: 'att_act_1', heading: 'changesThings', afterCard: expect.any(Function) });
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'succeeded' }]);
        const edit = s.sent.at(-1)!.content;
        expect(edit['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$card0' });
        expect(field(edit).answer).toEqual({ option: 'approve' });
        expect(JSON.stringify(edit)).not.toContain('Created WEB-12');
        expect(s.outcomes).toEqual([expect.objectContaining({ state: 'done', title: 'Create issue', result: 'Created WEB-12', person: SARA })]);
    });

    it.each([true, false])('shows the pick while the tool runs and leaves the other card waiting (reply delivered: %s)', async (delivered) => {
        s = setup({ followUp: async () => delivered });
        let finish: (value: unknown) => void = () => undefined;
        s.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
        await s.approvals.propose(input());
        await s.approvals.propose(input({ args: { team: 'IOS', title: 'Fix sign up' } }));
        const lastOf = (id: string) => [...s.sent].reverse().find((m) => field(m.content).id === id)!;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        // The tool has not answered yet: the tapped card is already answered (the game takes it off the waiting cards)
        const tapped = lastOf('act_1').content;
        expect(tapped['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: '$card0' });
        expect(field(tapped).answer).toEqual({ option: 'approve' });
        // The other card still waits for its own answer
        expect(field(lastOf('act_2').content).answer).toBeUndefined();
        finish([{ type: 'text', text: 'Created WEB-12' }]);
        await settle();
        await settle();
        expect(s.outcomes).toEqual([expect.objectContaining({ state: 'done', result: 'Created WEB-12' })]);
        if (delivered) expect(field(lastOf('act_1').content).answer).toEqual({ option: 'approve' });
        else expect(field(lastOf('act_1').content).answer).toEqual({ option: 'approve', result: 'Created WEB-12' });
        expect(field(lastOf('act_2').content).answer).toBeUndefined();
    });

    it('keeps data off the card but still tells the bot what came back', async () => {
        s = setup({ runResult: [{ type: 'text', text: '{"successful":true,"data":{"id":"WEB-12"}}' }] });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ option: 'approve' });
        expect(s.outcomes).toEqual([expect.objectContaining({ state: 'done', result: '{"successful":true,"data":{"id":"WEB-12"}}' })]);
    });

    it('tells the bot the whole answer of an approved action, not its first 300 characters', async () => {
        const messages = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, subject: `Subject ${i}`, snippet: 'a few plain words '.repeat(15) }));
        const json = JSON.stringify({ successful: true, data: { messages } });
        expect(json.length).toBeGreaterThan(5000);
        s = setup({ runResult: [{ type: 'text', text: json }] });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.outcomes).toHaveLength(1);
        expect(s.outcomes[0].result).toBe(json);
        expect(s.outcomes[0].result).toContain('Subject 24');
    });

    it('runs it once however many times it is tapped', async () => {
        await s.approvals.propose(input());
        const first = s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        const second = s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await Promise.all([first, second]);
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('checks the tool, the person and the settings again right before the call', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.decide).toHaveBeenCalledWith(expect.objectContaining({ botId: 'b1', toolName: 'create_issue', serverId: 's1', fingerprint: 'fp-1', person: { signedIn: true, identifier: 'uuid-sara' }, voice: false }));
    });

    it('does not run it when the gate now refuses, and says why', async () => {
        s = setup({ verdict: { kind: 'refuse', why: 'no_permission', line: "You can't have Linear change things here." } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe("You can't have Linear change things here.");
        expect(s.outcomes[0].state).toBe('failed');
    });

    it('does not run it when the tool changed since the card', async () => {
        s = setup({ entry: { ...ENTRY, fingerprint: 'fp-2' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'notSent' }]);
        expect(field(s.sent.at(-1)!.content).answer?.result).toContain('changed');
    });

    it('does not run it when the settings changed since the card', async () => {
        s = setup({ verdict: { ...ASK, policyRevision: 5 } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(field(s.sent.at(-1)!.content).answer?.result).toContain('settings changed');
    });

    it('never sends it again when it went out and got no answer, and tells the person to check', async () => {
        s = setup({ runResult: { error: 'The tool gave no answer', outcome: 'uncertain' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'uncertain' }]);
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ option: 'approve', unknown: true });
        expect(s.outcomes[0].state).toBe('unknown');
        // A second approval of the same card finds it already used
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 2, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('tells Orbit it is not known how it ended, once, when the call throws after it may have started', async () => {
        s.run.mockRejectedValueOnce(new Error('the settings could not be read'));
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'uncertain' }]);
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ option: 'approve', unknown: true });
        expect(s.outcomes).toHaveLength(1);
        expect(s.outcomes[0].state).toBe('unknown');
    });

    it('says when it did not work, and when it was proven not sent', async () => {
        s = setup({ runResult: { error: 'Tool error: no such team', outcome: 'failed' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.orbit.finished).toEqual([{ id: 'act_1', outcome: 'failed' }]);
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe("It didn't work.");
        expect(JSON.stringify(s.sent.at(-1)!.content)).not.toContain('no such team');
        expect(s.outcomes[0]).toMatchObject({ state: 'failed', result: 'Tool error: no such team' });
    });

    it("keeps the connector's own line for a call that did not run", async () => {
        s = setup({ runResult: { error: 'Sign-in expired. Nothing ran', outcome: 'failed' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe('Sign-in expired. Nothing ran');
    });

    it.each([
        ["an App's error", { error: 'Tool error: 2 of 5 sent', outcome: 'failed' }, undefined],
        ['a call that was never sent', { error: "Couldn't reach it. Nothing ran", outcome: 'not_sent' }, true],
        ['an expired sign-in', { error: 'Sign-in expired. Nothing ran', outcome: 'failed' }, true],
    ])('tells the follow-up whether nothing ran, after %s', async (_what, runResult, notSent) => {
        s = setup({ runResult });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.outcomes[0].state).toBe('failed');
        expect(s.outcomes[0].notSent).toBe(notSent);
    });

    it('keeps an error written for the model off the card, and still tells the bot', async () => {
        const raw = 'Tool error: {"code":"not_found","hint":"call list_teams first"}';
        s = setup({ runResult: { error: raw, outcome: 'failed' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        // Its data can mean part of it ran, so the card does not say nothing was done
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe("It didn't work.");
        expect(s.outcomes[0]).toMatchObject({ state: 'failed', result: raw });
    });

    it('says nothing was done under a kept-off error only when the call was proven not sent', async () => {
        s = setup({ runResult: { error: '{"code":"offline"}', outcome: 'not_sent' } });
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(field(s.sent.at(-1)!.content).answer?.result).toBe("It didn't work, so nothing was done.");
    });

    it('runs an approved call that nobody started when the person taps again after a lost answer, once', async () => {
        await s.approvals.propose(input());
        const real = s.orbit.decide.bind(s.orbit);
        let first = true;
        s.orbit.decide = (async (...args: Parameters<typeof real>) => {
            const answer = await real(...args);
            if (first) {
                first = false;
                throw new Error('answer lost');
            }
            return answer;
        }) as never;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('shows one card for the same call asked twice while it waits, such as a turn asked again', async () => {
        const first = await s.approvals.propose(input());
        const again = await s.approvals.propose(input());
        expect(first.kind).toBe('waiting');
        expect(again.kind).toBe('waiting');
        expect(s.orbit.actions.size).toBe(1);
        expect(s.sent).toHaveLength(1);
        // A different call is its own card
        await s.approvals.propose(input({ args: { team: 'IOS', title: 'x' } }));
        expect(s.orbit.actions.size).toBe(2);
    });

    it('shows a card for each App grant when two grants ask the same action with the same inputs', async () => {
        const other = { ...ENTRY, serverId: 's2' };
        await s.approvals.propose(input());
        await s.approvals.propose(input({ entry: other }));
        expect(s.orbit.actions.size).toBe(2);
        expect(s.sent).toHaveLength(2);
        // At the very same moment too: one question per grant
        const [a, b] = await Promise.all([s.approvals.propose(input({ args: { team: 'WEB', title: 'y' } })), s.approvals.propose(input({ args: { team: 'WEB', title: 'y' }, entry: other }))]);
        expect([a.kind, b.kind]).toEqual(['waiting', 'waiting']);
        expect(s.orbit.actions.size).toBe(4);
    });

    it('shows one card for the same call asked twice at the very same moment', async () => {
        const [a, b] = await Promise.all([s.approvals.propose(input()), s.approvals.propose(input())]);
        expect(a.kind).toBe('waiting');
        expect(b.kind).toBe('waiting');
        expect(s.orbit.actions.size).toBe(1);
        expect(s.sent).toHaveLength(1);
    });

    it('does not run an approved, unstarted call because of a stale tap that said no', async () => {
        await s.approvals.propose(input());
        s.orbit.actions.set('act_1', { ...s.orbit.actions.get('act_1')!, status: 'approved', revision: 2 });
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
    });

    it('says the tap did not count when Orbit answers a 409 that is not about the action', async () => {
        await s.approvals.propose(input());
        s.orbit.decide = (async () => ({ outcome: 'already_decided' })) as never;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.said.at(-1)).toContain('Tap again');
    });

    it('says nothing was done when the claim itself fails, and does not call the tool', async () => {
        await s.approvals.propose(input());
        s.orbit.claim = (async () => {
            throw new Error('timeout');
        }) as never;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        const answer = field(s.sent.at(-1)!.content).answer!;
        expect(answer.unknown).toBeUndefined();
        expect(answer.result).toContain('nothing was done');
        expect(s.outcomes[0]).toMatchObject({ state: 'failed' });
    });

    it('shows what the action is now when the claim is lost', async () => {
        await s.approvals.propose(input());
        s.orbit.claim = (async (_bot: string, id: string) => ({ claimed: false as const, reason: 'stale', action: { ...s.orbit.actions.get(id)!, status: 'closed' as const, closedReason: 'stale' as const, revision: 5 } })) as never;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ expired: true });
    });
});

/** What the game needs in every card it is given (game #1792): without all of it, it drops the edit. */
function expectWholeCard(content: Record<string, any>, firstEventId: string) {
    expect(content.msgtype).toBe('m.notice');
    expect(content['m.relates_to']).toEqual({ rel_type: 'm.replace', event_id: firstEventId });
    expect(String(content.body).startsWith('* ')).toBe(true);
    const outer = content['m.new_content'];
    expect(outer.msgtype).toBe('m.notice');
    const card = outer[ASK_KEY];
    expect(card.v).toBe(1);
    expect(card.kind).toBe('approval');
    expect(typeof card.id).toBe('string');
    expect(card.id.length).toBeGreaterThan(0);
    expect(typeof card.title).toBe('string');
    expect(card.title.length).toBeGreaterThan(0);
    expect(Number.isInteger(card.revision) && card.revision >= 0).toBe(true);
    expect(Number.isFinite(card.expiresAt)).toBe(true);
    expect(Number.isFinite(card.now)).toBe(true);
    expect(card.waitMinutes).toBeGreaterThan(0);
    expect(Array.isArray(card.lines)).toBe(true);
    expect(card.options.length).toBeGreaterThan(0);
    for (const option of card.options) {
        expect(['approve', 'approveAndRemember', 'decline']).toContain(option.id);
        expect(option.label.length).toBeGreaterThan(0);
    }
}

describe('every edit of a card carries the whole card (the game drops one that does not)', () => {
    const scenarios: Array<[string, (t: Setup) => Promise<void>]> = [
        ['approved and done', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' })))],
        ['approved with allow more', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' })))],
        ['declined', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'decline' })))],
        ['closed with X', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' })))],
        ['more time', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' })))],
        ['ask me again', async (t) => void (await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'askAgain' })))],
        ['typed something else', async (t) => void (await t.approvals.onPersonMessage('b1', ROOM, SARA))],
        [
            'the claim is lost',
            async (t) => {
                t.orbit.claim = (async (_bot: string, id: string) => ({ claimed: false as const, reason: 'stale', action: { ...t.orbit.actions.get(id)!, status: 'closed' as const, closedReason: 'expired' as const, revision: 5 } })) as never;
                await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
            },
        ],
        [
            'the claim fails',
            async (t) => {
                t.orbit.claim = (async () => {
                    throw new Error('down');
                }) as never;
                await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
            },
        ],
        [
            'the tool fails',
            async (t) => {
                t.run.mockResolvedValue({ error: 'Tool error', outcome: 'failed' });
                await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
            },
        ],
        [
            'the tool gives no proof either way',
            async (t) => {
                t.run.mockResolvedValue({ error: 'timed out' });
                await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
            },
        ],
        [
            'the tool changed since',
            async (t) => {
                t.find.mockResolvedValue({ ...ENTRY, fingerprint: 'other' });
                await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
            },
        ],
    ];

    it.each(scenarios)('%s', async (_name, act) => {
        await s.approvals.propose(input());
        const first = s.sent[0];
        await act(s);
        await settle();
        await settle();
        const edits = s.sent.slice(1);
        expect(edits.length).toBeGreaterThan(0);
        for (const edit of edits) expectWholeCard(edit.content, first.eventId);
    });

    it('also when Orbit gives no usable end time, and when the card is rebuilt after a restart', async () => {
        await s.approvals.propose(input());
        s.orbit.actions.set('act_1', { ...s.orbit.actions.get('act_1')!, reviewExpiresAt: 'not a date' });
        const restarted = setup();
        restarted.orbit.actions = s.orbit.actions;
        await restarted.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' }));
        await settle();
        expect(restarted.sent.length).toBeGreaterThan(0);
        // The first card was sent by the other process, so this one starts a notice: whole as well
        const card = field(restarted.sent[0].content);
        expect(Number.isFinite(card.expiresAt)).toBe(true);
    });
});

describe('a card that waits, redrawn after a restart', () => {
    it('keeps the warning for a tool nobody checked and the tool\'s own title', async () => {
        const unchecked = setup({ verdict: { ...ASK, notReviewed: true } });
        await unchecked.approvals.propose(input({ decision: { ...ASK, notReviewed: true } }));
        const restarted = setup({ verdict: { ...ASK, notReviewed: true } });
        restarted.orbit.actions = unchecked.orbit.actions;
        await restarted.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        await settle();
        expect(restarted.sent.length).toBeGreaterThan(0);
        expect(field(restarted.sent.at(-1)!.content)).toMatchObject({ notReviewed: true, everyTime: true, title: 'Create issue' });
    });

    it('keeps the line that the workflow check did not finish, and drops it once the gate says it finished or can not be asked', async () => {
        const UNCHECKED = "Universe couldn't finish checking whether this changes a GitHub Actions workflow. If it does, Universe checks again before it goes ahead.";
        const first = setup({ verdict: { ...ASK, workflowUnchecked: true } });
        await first.approvals.propose(input({ decision: { ...ASK, workflowUnchecked: true } }));
        const restarted = setup({ verdict: { ...ASK, workflowUnchecked: true } });
        restarted.orbit.actions = first.orbit.actions;
        await restarted.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        await settle();
        expect(field(restarted.sent.at(-1)!.content).lines).toEqual(expect.arrayContaining([{ text: UNCHECKED }]));
        // The check finished by then: no line
        const finished = setup({ verdict: ASK });
        finished.orbit.actions = first.orbit.actions;
        await finished.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        await settle();
        expect(JSON.stringify(field(finished.sent.at(-1)!.content).lines)).not.toContain('finish checking');
        // The gate can not be asked: the card shows as it did before
        const down = setup();
        down.orbit.actions = first.orbit.actions;
        down.decide.mockRejectedValue(new Error('down'));
        await down.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        await settle();
        expect(JSON.stringify(field(down.sent.at(-1)!.content).lines)).not.toContain('finish checking');
    });

    it('shows no warning for a checked tool, and none when the gate can not be asked', async () => {
        await s.approvals.propose(input());
        const restarted = setup();
        restarted.orbit.actions = s.orbit.actions;
        restarted.decide.mockRejectedValue(new Error('down'));
        await restarted.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        await settle();
        expect(field(restarted.sent.at(-1)!.content).notReviewed).toBeUndefined();
    });
});

describe('Create, and allow more (approve and remember)', () => {
    it('saves the approval for the hours set, runs the call, and the card says how long it lasts', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        expect(s.orbit.decisionExtra).toEqual({ idleMinutes: 60, absoluteMinutes: 480 });
        expect(s.run).toHaveBeenCalledTimes(1);
        const answer = field(s.sent.at(-1)!.content).answer!;
        expect(answer.option).toBe('approveAndRemember');
        expect(answer.allowedMore).toBe(allowedMoreLine());
        expect(answer.allowedMore).toContain('1 hour');
        expect(answer.allowedMore).toContain('8 hours');
    });

    it("uses the bot's own allow-more times, for the saved approval and for the words on the card", async () => {
        s.orbit.allowMore = { allowMoreIdleMinutes: 120, allowMoreMaxMinutes: 1440 };
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        expect(s.orbit.decisionExtra).toEqual({ idleMinutes: 120, absoluteMinutes: 1440 });
        const line = field(s.sent.at(-1)!.content).answer!.allowedMore;
        expect(line).toContain('2 hours');
        expect(line).toContain('24 hours');
    });

    it('is ended by Ask me again, and the next call asks', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        const cardRevision = s.orbit.actions.get('act_1')!.revision;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', cardRevision, { action: 'askAgain' }));
        expect(s.orbit.revoked).toEqual(['ask_again']);
        expect(field(s.sent.at(-1)!.content).answer?.allowedMore).toBeUndefined();
        expect((await s.approvals.propose(input())).kind).toBe('waiting');
    });
});

describe("Don't create, X, More time", () => {
    it('does nothing when declined', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ option: 'decline' });
        expect(s.outcomes).toHaveLength(0);
    });

    it('closes the card with X and does nothing', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' }));
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')).toMatchObject({ status: 'closed', closedReason: 'cancelled' });
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ closed: true });
    });

    it('gives the card another wait and redraws it at its new end, without answering it', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        const card = field(s.sent.at(-1)!.content);
        expect(card.revision).toBe(2);
        expect(card.expiresAt).toBe(Date.parse('2026-11-04T12:20:00.000Z'));
        expect(card.answer).toBeUndefined();
        expect(s.run).not.toHaveBeenCalled();
    });

    it('says so when a card can not wait any longer', async () => {
        await s.approvals.propose(input());
        s.orbit.extensions = 10;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'moreTime' }));
        expect(s.said[0]).toContain('cannot wait any longer');
    });

    it('shows what won when a tap lost to another one (a second device)', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(field(s.sent.at(-1)!.content).answer).toEqual({ option: 'decline' });
    });
});

describe('Review again', () => {
    it('makes a fresh card from the saved call after the checks pass again', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' }));
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 2, { action: 'reviewAgain' }));
        expect(s.orbit.actions.get('act_2')).toMatchObject({ status: 'waiting', arguments: ARGS, toolFingerprint: 'fp-1' });
        expect(field(s.sent.at(-1)!.content)).toMatchObject({ id: 'act_2', revision: 1 });
        expect(s.run).not.toHaveBeenCalled();
    });

    it('still shows a card when a remembered approval now covers the call, so the tap is never silent', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' }));
        s.orbit.grants.push({ id: 'g1', toolName: 'create_issue', fixed: { team: 'WEB' } });
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 2, { action: 'reviewAgain' }));
        expect(s.orbit.actions.get('act_2')).toMatchObject({ status: 'waiting' });
        expect(s.run).not.toHaveBeenCalled();
    });

    it('does not bring back a call the person declined', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'decline' }));
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 2, { action: 'reviewAgain' }));
        expect(s.orbit.actions.has('act_2')).toBe(false);
    });

    it('says why when the tool changed or the person may not any more, instead of a card', async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'close' }));
        s.decide.mockResolvedValue({ kind: 'refuse', why: 'off', line: 'Create issue is turned off for this bot.' });
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 2, { action: 'reviewAgain' }));
        expect(s.said).toEqual(['Create issue is turned off for this bot.']);
        expect(s.orbit.actions.has('act_2')).toBe(false);
    });
});

describe('typing something else', () => {
    it('closes the cards still waiting for that person, and nothing is done', async () => {
        await s.approvals.propose(input());
        await s.approvals.propose(input({ args: { team: 'IOS', title: 'x' } }));
        await s.approvals.onPersonMessage('b1', ROOM, SARA);
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')!.closedReason).toBe('superseded');
        expect(s.orbit.actions.get('act_2')!.closedReason).toBe('superseded');
        const ended = s.sent.slice(2).map((s2) => field(s2.content));
        expect(ended.map((card) => card.answer)).toEqual([{ typed: true }, { typed: true }]);
    });

    it('does not fold a repeated call into a card that is being closed because the person wrote again', async () => {
        await s.approvals.propose(input());
        const real = s.orbit.supersede.bind(s.orbit);
        let release: () => void = () => undefined;
        s.orbit.supersede = (async (...args: Parameters<typeof real>) => {
            await new Promise<void>((resolve) => (release = resolve));
            return real(...args);
        }) as never;
        const closing = s.approvals.onPersonMessage('b1', ROOM, SARA);
        await settle();
        // The reply went on while Orbit was slow, and the model asks for the same thing again
        await s.approvals.propose(input());
        expect(s.orbit.actions.size).toBe(2);
        release();
        await closing;
        expect(s.orbit.actions.get('act_1')!.closedReason).toBe('superseded');
    });

    it('keeps their remembered approvals alive', async () => {
        await s.approvals.onPersonMessage('b1', ROOM, SARA);
        expect(s.orbit.touched).toBe(1);
    });

    it('still has Orbit close their waiting cards when this server no longer holds them (after a restart)', async () => {
        await s.approvals.propose(input());
        const restarted = setup();
        restarted.orbit.actions = s.orbit.actions;
        await restarted.approvals.onPersonMessage('b1', ROOM, SARA);
        expect(s.orbit.actions.get('act_1')!.closedReason).toBe('superseded');
    });

    it("leaves another person's cards and other chats alone", async () => {
        await s.approvals.propose(input());
        await s.approvals.onPersonMessage('b1', ROOM, { uuid: 'uuid-other' });
        await s.approvals.onPersonMessage('b1', '!other:matrix.test', SARA);
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
    });
});

describe('what the bot is told about cards no longer waiting', () => {
    const note = (person = SARA.uuid, room = ROOM) => s.approvals.closedNote('b1', room, person);
    /** A message from the person, as the direct chat takes it in: a new request first, then the close. */
    const writes = async (approvals: ToolApprovals, person = SARA) => {
        approvals.newRequest('b1', ROOM, person);
        await approvals.onPersonMessage('b1', ROOM, person);
    };

    it('says none is waiting once their message closed them, in that chat and for that person only', async () => {
        await s.approvals.propose(input());
        expect(note()).toBe('');
        await writes(s.approvals);
        expect(note()).toContain('no card you showed them in this chat before their last message is waiting');
        expect(note()).toContain("a goal's or task's step is not covered");
        expect(note('uuid-other')).toBe('');
        expect(note(SARA.uuid, '!other:matrix.test')).toBe('');
    });

    it.each([
        ['closed it', { action: 'close' }],
        ['said no', { action: 'decide', option: 'decline' }],
        ['typed something else', null],
    ])('says none is waiting, and never to call one done, after they %s', async (_what, how) => {
        await s.approvals.propose(input());
        if (how) await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, how));
        await writes(s.approvals);
        expect(s.run).not.toHaveBeenCalled();
        expect(note()).toContain('is waiting for an answer');
        expect(note()).toContain('Never say one of them was done unless this chat says how it ended.');
    });

    it('says so after a restart, for a card this server no longer holds', async () => {
        await s.approvals.propose(input());
        const fresh = setup();
        fresh.orbit.actions = s.orbit.actions;
        await writes(fresh.approvals);
        expect(fresh.orbit.actions.get('act_1')!.status).toBe('closed');
        expect(fresh.approvals.closedNote('b1', ROOM, SARA.uuid)).toContain('is waiting for an answer');
    });

    it('says nothing when the close failed', async () => {
        await s.approvals.propose(input());
        await writes(s.approvals);
        s.orbit.down = true;
        await writes(s.approvals);
        expect(note()).toBe('');
    });

    it('says nothing for a message answered late, which closes nothing', async () => {
        await writes(s.approvals);
        s.approvals.newRequest('b1', ROOM, SARA);
        expect(note()).toBe('');
    });

    it("says nothing when an earlier message's slow close ends after a newer message", async () => {
        let release!: () => void;
        const real = s.orbit.supersede.bind(s.orbit);
        s.orbit.supersede = (async (...args: Parameters<typeof real>) => {
            await new Promise<void>((resolve) => (release = resolve));
            return real(...args);
        }) as typeof real;
        s.approvals.newRequest('b1', ROOM, SARA);
        const closing = s.approvals.onPersonMessage('b1', ROOM, SARA);
        await settle();
        s.approvals.newRequest('b1', ROOM, SARA);
        release();
        await closing;
        expect(note()).toBe('');
    });
});

describe('whose tap counts', () => {
    it("ignores a tap from someone who did not ask, or in another chat", async () => {
        await s.approvals.propose(input());
        await s.approvals.handleTap('b1', ROOM, { uuid: 'uuid-other' }, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await s.approvals.handleTap('b1', '!other:matrix.test', SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.orbit.actions.get('act_1')!.status).toBe('waiting');
    });

    it('tells the person when their answer could not be recorded', async () => {
        await s.approvals.propose(input());
        s.orbit.down = true;
        await s.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        expect(s.said[0]).toContain("couldn't record");
        expect(s.run).not.toHaveBeenCalled();
    });

    it('takes a tap on a card from before a restart from what Orbit saved, and shows the ended card as a new notice', async () => {
        await s.approvals.propose(input());
        const fresh = setup();
        fresh.orbit.actions = s.orbit.actions;
        fresh.orbit.nextId = 2;
        await fresh.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(fresh.run).toHaveBeenCalledTimes(1);
        expect(fresh.sent[0].content['m.relates_to']).toBeUndefined();
        expect(field(fresh.sent[0].content).answer).toEqual({ option: 'approve' });
    });

    it("ignores a tap on someone else's saved action after a restart", async () => {
        await s.approvals.propose(input());
        const fresh = setup();
        fresh.orbit.actions = s.orbit.actions;
        await fresh.approvals.handleTap('b1', ROOM, { uuid: 'uuid-other' }, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        expect(fresh.run).not.toHaveBeenCalled();
    });
});

describe('answerFor', () => {
    const closed = (closedReason: SavedAction['closedReason']): SavedAction => ({ id: 'a', status: 'closed', closedReason } as SavedAction);
    it('reads how an action that is past waiting ended', () => {
        expect(answerFor(closed('declined'))).toEqual({ option: 'decline' });
        expect(answerFor(closed('cancelled'))).toEqual({ closed: true });
        expect(answerFor(closed('superseded'))).toEqual({ typed: true });
        expect(answerFor(closed('expired'))).toEqual({ expired: true });
        expect(answerFor(closed('stale'))).toEqual({ expired: true });
        expect(answerFor({ status: 'couldntConfirm' } as SavedAction)).toEqual({ option: 'approve', unknown: true });
        expect(answerFor({ status: 'done' } as SavedAction)).toEqual({ option: 'approve' });
    });
});

describe("a ready-made App's actions on a Brick (Ask, Do, Ignore)", () => {
    const GMAIL: ToolServerEntry = { serverId: 'g1', serverUrl: 'https://link.example', authType: 'none', fingerprint: 'fp-batch', serverName: 'Gmail', readyMade: true, orbitUrl: 'https://orbit.example' };
    const LABEL_ENTRY: ToolServerEntry = { ...GMAIL, title: 'Add label to email', appAction: { slug: 'GMAIL_ADD_LABEL_TO_EMAIL', batchTool: 'COMPOSIO_MULTI_EXECUTE_TOOL' } };
    const LABEL_ARGS = { message_id: 'm1', label: 'Receipts', note: 'from the shop' };
    const ASK_LABEL: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 9, fingerprint: 'fp-batch' };
    const labelInput = (over: Partial<ProposeInput> = {}) => input({ toolName: 'GMAIL_ADD_LABEL_TO_EMAIL', toolTitle: 'Add label to email', entry: LABEL_ENTRY, args: LABEL_ARGS, decision: ASK_LABEL, ...over });

    it('saves one action by its own slug, names the card by it, and links to what the Brick may do with the App', async () => {
        const t = setup({ entry: LABEL_ENTRY, verdict: ASK_LABEL });
        await t.approvals.propose(labelInput());
        expect(t.orbit.actions.get('act_1')).toMatchObject({ toolName: 'GMAIL_ADD_LABEL_TO_EMAIL', connectionRef: 'g1', toolFingerprint: 'fp-batch', arguments: LABEL_ARGS });
        const card = field(t.sent[0].content);
        expect(card.title).toBe('Add label to email');
        expect(card.app).toEqual({ botId: 'b1', serverId: 'g1', name: 'Gmail' });
    });

    it('checks that action again in its own App before it runs', async () => {
        const t = setup({ entry: LABEL_ENTRY, verdict: ASK_LABEL });
        await t.approvals.propose(labelInput());
        await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(t.find).toHaveBeenCalledWith('b1', 'GMAIL_ADD_LABEL_TO_EMAIL', 'g1');
        expect(t.decide).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'GMAIL_ADD_LABEL_TO_EMAIL', serverId: 'g1', appName: 'Gmail', args: LABEL_ARGS }));
        expect(t.run).toHaveBeenCalledWith('b1', LABEL_ENTRY, 'GMAIL_ADD_LABEL_TO_EMAIL', LABEL_ARGS, 'uuid-sara', { callId: 'att_act_1', heading: 'changesThings', afterCard: expect.any(Function) });
    });

    it('runs nothing when the action was turned off since the card was shown', async () => {
        const t = setup({ entry: LABEL_ENTRY, verdict: ASK_LABEL });
        await t.approvals.propose(labelInput());
        t.decide.mockResolvedValue({ kind: 'refuse', why: 'off', line: 'Add label to email is off for Sam in Gmail.' });
        await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approve' }));
        await settle();
        expect(t.run).not.toHaveBeenCalled();
        expect(field(t.sent.at(-1)!.content).answer?.result).toBe('Add label to email is off for Sam in Gmail.');
    });

    it('remembers "allow more" for that action, not for the App’s batch tool', async () => {
        const t = setup({ entry: LABEL_ENTRY, verdict: ASK_LABEL });
        await t.approvals.propose(labelInput());
        await t.approvals.handleTap('b1', ROOM, SARA, tap('act_1', 1, { action: 'decide', option: 'approveAndRemember' }));
        await settle();
        expect(t.orbit.grants.map((grant) => grant.toolName)).toEqual(['GMAIL_ADD_LABEL_TO_EMAIL']);
        expect(await t.approvals.remembered(labelInput({ args: { ...LABEL_ARGS, note: 'another' } }))).toBe(true);
        expect(await t.approvals.remembered(labelInput({ toolName: 'GMAIL_MOVE_TO_FOLDER' }))).toBe(false);
        // Sending or deleting is never remembered
        expect(await t.approvals.remembered(labelInput({ decision: { ...ASK_LABEL, heading: 'deletesOrSends' } }))).toBe(false);
    });

    it('offers no "allow more" on a card that holds several actions', async () => {
        const t = setup({ entry: GMAIL });
        const args = { tools: [{ tool_slug: 'GMAIL_ADD_LABEL_TO_EMAIL', arguments: LABEL_ARGS }, { tool_slug: 'GMAIL_MOVE_TO_FOLDER', arguments: { folder: 'Archive' } }] };
        await t.approvals.propose(input({ toolName: 'COMPOSIO_MULTI_EXECUTE_TOOL', entry: GMAIL, args, decision: ASK_LABEL, toolTitle: undefined }));
        const card = field(t.sent[0].content);
        expect(card.options.map((option) => option.id)).toEqual(['approve', 'decline']);
        expect(card.title).toBe('Add label to email and move to folder');
        expect(t.orbit.actions.get('act_1')!.rememberScope).toBeNull();
    });
});
