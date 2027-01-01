/**
 * An App its owner shared on a map Brick (approved 24 Dec 2026): an Ask goes to the owner in the owner's own chat, not to the person
 * talking; only the owner's tap runs it; the person who asked hears how it ended.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovals, withWorkflowLine } from '../ToolApprovals';
import { OrbitActionsUnavailable, type SavedAction } from '../OrbitActions';
import type { AppUseAnswer } from '../AppUse';
import { ASK_KEY, type AskField } from '../ApprovalCard';
import type { GateDecision } from '../ToolGate';
import type { ToolServerEntry } from '../MCPConnector';

const ROOM = '!sara:matrix.test';
const OWNER_ROOM = '!owner:matrix.test';
const SARA = { uuid: 'uuid-sara', name: 'Sara' };
const OWNER = { uuid: 'uuid-owner', name: 'Omar', matrixUserId: '@owner:matrix.test', isGuest: false };
const ENTRY: ToolServerEntry = { serverId: 'grant-1', serverUrl: '', authType: 'oauth', fingerprint: 'fp-1', serverName: 'Gmail', title: 'Send email', connectionId: 'c1', sharedByOwner: true };
const ASK: Extract<GateDecision, { kind: 'ask' }> = { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 4, fingerprint: 'fp-1' };
const ARGS = { to: 'supplier@example.com', subject: 'Delivery on Monday' };
const ALLOWED: AppUseAnswer = { allowed: true, askOwner: { ownerUuid: OWNER.uuid, ownerMatrixUserId: OWNER.matrixUserId, askerLabel: 'Sara (Staff)', place: 'Headquarters' } };

class FakeOrbit {
    actions = new Map<string, SavedAction>();
    created: Array<Record<string, any>> = [];
    cancelled: string[] = [];
    superseded: Array<Record<string, any>> = [];
    async cardSettings() {
        return { cardWaitMinutes: 10 };
    }
    async createOrJoin(_bot: string, input: Record<string, any>) {
        const waiting = [...this.actions.values()].find((action) => action.status === 'waiting' && action.conversationKey === input.conversationKey);
        if (waiting) return { action: waiting, created: false };
        this.created.push(input);
        const action = {
            id: `act_${this.actions.size + 1}`,
            botId: 'b1',
            status: 'waiting',
            closedReason: null,
            revision: 1,
            reviewExpiresAt: new Date(3_600_000).toISOString(),
            ...input,
            asked: { key: input.askedByKey, in: input.askedIn, label: 'Sara (Staff)', place: 'Headquarters' },
        } as unknown as SavedAction;
        this.actions.set(action.id, action);
        return { action, created: true };
    }
    async read(_bot: string, id: string) {
        return this.actions.get(id) ?? null;
    }
    private put(id: string, change: Partial<SavedAction>) {
        const action = this.actions.get(id)!;
        const next = { ...action, ...change, revision: action.revision + 1 };
        this.actions.set(id, next);
        return next;
    }
    async decide(_bot: string, id: string, input: { decision: string }) {
        const action = input.decision === 'decline' ? this.put(id, { status: 'closed', closedReason: 'declined' }) : this.put(id, { status: 'approved' });
        return { outcome: 'decided' as const, action, grantId: null };
    }
    async claim(_bot: string, id: string) {
        return { claimed: true as const, action: this.put(id, { status: 'running' }), attemptId: `att_${id}` };
    }
    async finish(_bot: string, id: string) {
        return this.put(id, { status: 'done' });
    }
    async cancel(_bot: string, id: string) {
        this.cancelled.push(id);
        return { outcome: 'changed' as const, action: this.put(id, { status: 'closed', closedReason: 'declined' }) };
    }
    async supersede(_bot: string, input: Record<string, any>) {
        this.superseded.push(input);
        return [] as string[];
    }
    async touchGrants() {}
    async findGrant() {
        return null;
    }
}

function setup(use: AppUseAnswer = ALLOWED, over: { ownerRoom?: boolean; ownChat?: boolean; orbit?: FakeOrbit; failSends?: number } = {}) {
    let failSends = over.failSends ?? 0;
    const orbit = over.orbit ?? new FakeOrbit();
    const sent: Array<{ room: string; content: Record<string, any> }> = [];
    const said: Array<{ room: string; text: string }> = [];
    const run = vi.fn(async () => [{ type: 'text', text: 'Sent' }]);
    const followUp = vi.fn(async () => undefined);
    const appUse = vi.fn(async () => use);
    const followUpPrivately = vi.fn(async () => over.ownChat === true);
    const replies: string[] = [];
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, room, content) => {
                if (failSends-- > 0) throw new Error('chat is down');
                sent.push({ room, content });
                return `$card${sent.length}`;
            },
            say: async (_bot, room, text) => {
                said.push({ room, text });
            },
        },
        gate: { decide: vi.fn(async () => ASK) } as never,
        tools: { find: async () => ENTRY, run },
        followUp,
        followUpPrivately,
        appUse,
        nearby: {
            reply: async (_bot: string, _space: string, _person: unknown, text: string) => {
                replies.push(text);
            },
            say: async () => {},
        } as never,
        ownerRoom: async () => (over.ownerRoom === false ? { ok: false } : { ok: true, roomId: OWNER_ROOM }),
        now: () => 1_000,
    });
    const propose = (person: Parameters<ToolApprovals['propose']>[0]['person'] = SARA) => approvals.propose({ botId: 'b1', roomId: ROOM, person, toolName: 'send_email', toolTitle: 'Send email', entry: ENTRY, args: ARGS, decision: ASK });
    const tap = (option: 'approve' | 'decline', person: Parameters<ToolApprovals['handleTap']>[2] = OWNER, room = OWNER_ROOM) =>
        approvals.handleTap('b1', room, person, { ask: 'act_1', revision: 1, tap: { action: 'decide', option } });
    return { approvals, orbit, sent, said, run, followUp, followUpPrivately, replies, appUse, propose, tap };
}

const field = (content: Record<string, any>): AskField => (content['m.new_content'] ?? content)[ASK_KEY];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('an Ask on an App shared on a map Brick', () => {
    it('puts the card in the owner’s chat, naming who asked, and tells the asker’s run that nothing is done yet', async () => {
        const s = setup();
        const result = await s.propose();
        expect(result).toMatchObject({ kind: 'waiting', result: { status: 'waiting_for_ok' } });
        expect(JSON.stringify(result)).toContain('asked the owner');
        expect(s.sent).toHaveLength(1);
        expect(s.sent[0].room).toBe(OWNER_ROOM);
        const card = field(s.sent[0].content);
        expect(card.lines[0]).toEqual({ text: 'Sara (Staff) asked in Headquarters' });
        expect(card.appPrompt).toEqual({ kind: 'owner', name: 'Sara (Staff)', place: 'Headquarters' });
        expect(card.options.map((option) => option.label)).toEqual(['Allow once', 'No']);
        expect(s.orbit.created[0]).toMatchObject({ requesterKey: OWNER.uuid, askedByKey: SARA.uuid, askedIn: `dm:${ROOM}`, conversationKey: `owner:${SARA.uuid}`, rememberScope: null });
        expect(s.run).not.toHaveBeenCalled();
    });

    it('does not ask the owner twice for the same thing', async () => {
        const s = setup();
        await s.propose();
        await s.propose();
        expect(s.sent).toHaveLength(1);
    });

    it('shows the card on the next ask when it could not be shown and the saved step could not be closed, and only once after that', async () => {
        const s = setup(ALLOWED, { failSends: 1 });
        s.orbit.cancel = async () => {
            throw new Error('Orbit is down');
        };
        expect(await s.propose()).toMatchObject({ kind: 'failed' });
        expect(s.sent).toHaveLength(0);
        expect(await s.propose()).toMatchObject({ kind: 'waiting', result: { status: 'waiting_for_ok' } });
        expect(s.sent).toHaveLength(1);
        await s.propose();
        expect(s.sent).toHaveLength(1);
    });

    it('keeps the line about who asked and the workflow line when the details fill the card, and counts what is left out', async () => {
        const s = setup();
        const args = Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`field_${index}`, `value ${index}`]));
        await s.approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'send_email', toolTitle: 'Send email', entry: ENTRY, args, decision: { ...ASK, coversWorkflows: true } });
        const lines = field(s.sent[0].content).lines.map((line) => line.text);
        expect(lines).toHaveLength(20);
        expect(lines[0]).toBe('Sara (Staff) asked in Headquarters');
        expect(lines[19]).toBe(withWorkflowLine([], true)[0].text);
        // 17 details are shown, so 7 of the 24 are said to be left out
        expect(lines[18]).toBe('…and 7 more details');
    });

    it('asks nobody and runs nothing when the person may not use the App, or the owner cannot be reached', async () => {
        const refused = setup({ allowed: false, reason: 'not_owner' });
        expect((await refused.propose()).kind).toBe('failed');
        expect(refused.orbit.created).toHaveLength(0);
        const unreachable = setup(ALLOWED, { ownerRoom: false });
        expect((await unreachable.propose()).kind).toBe('failed');
        expect(unreachable.orbit.created).toHaveLength(0);
    });

    it('runs only on the owner’s tap, and tells the person who asked how it ended', async () => {
        const s = setup();
        await s.propose();
        // The asker cannot answer it, from their own chat or the owner's
        await s.tap('approve', SARA, ROOM);
        await s.tap('approve', SARA, OWNER_ROOM);
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.run.mock.calls[0]).toEqual(expect.arrayContaining(['b1', ENTRY, 'send_email', ARGS, OWNER.uuid]));
        expect(s.followUp).toHaveBeenCalledWith(expect.objectContaining({ roomId: ROOM, person: expect.objectContaining({ uuid: SARA.uuid }), state: 'done', byOwner: true }));
    });

    it('tells the person who asked when the owner says no', async () => {
        const s = setup();
        await s.propose();
        await s.tap('decline');
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.said).toContainEqual({ room: ROOM, text: 'The owner said no, so nothing was done.' });
    });

    it('is not closed by what the owner writes in their chat', async () => {
        const s = setup();
        await s.propose();
        await s.approvals.onPersonMessage('b1', OWNER_ROOM, OWNER);
        await s.tap('approve');
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
    });

    it('still knows who asked after a restart', async () => {
        const first = setup();
        await first.propose();
        const later = setup();
        later.orbit.actions = first.orbit.actions;
        await later.tap('approve');
        await settle();
        await settle();
        expect(later.run).toHaveBeenCalledTimes(1);
        expect(later.followUp).toHaveBeenCalledWith(expect.objectContaining({ roomId: ROOM, person: { uuid: SARA.uuid } }));
    });

    const ENDED = 'You can’t use that App here any more, so I can’t pass anything on about that request.';

    it('asks again who may use it right before running: a role lost while the card waited runs nothing', async () => {
        const s = setup();
        await s.propose();
        s.appUse.mockResolvedValue({ allowed: false, reason: 'not_owner' });
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.appUse).toHaveBeenLastCalledWith('b1', ENTRY.serverId, expect.objectContaining({ requesterKey: SARA.uuid }));
        expect(s.run).not.toHaveBeenCalled();
        expect(s.followUp).not.toHaveBeenCalled();
        expect(s.said).toContainEqual({ room: ROOM, text: ENDED });
    });

    it('asks once more before giving anything back: a role lost while it ran gets nothing of the run', async () => {
        const s = setup();
        await s.propose();
        s.run.mockImplementation(async () => {
            s.appUse.mockResolvedValue({ allowed: false, reason: 'not_owner' });
            return [{ type: 'text', text: 'Sent' }];
        });
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.run).toHaveBeenCalledTimes(1);
        expect(s.followUp).not.toHaveBeenCalled();
        expect(s.said).toContainEqual({ room: ROOM, text: ENDED });
    });

    const UNCHECKED = 'I can’t check that App right now, so I can’t pass anything on about that request.';

    it('says only how it ended when the check cannot be made after the run, never that the asker lost the App', async () => {
        const s = setup();
        await s.propose();
        s.run.mockImplementation(async () => {
            s.appUse.mockResolvedValue({ allowed: false, reason: 'unavailable' });
            return [{ type: 'text', text: 'Sent' }];
        });
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.followUp).not.toHaveBeenCalled();
        // They hear it is done, so they do not ask again and have it done twice
        expect(s.said).toContainEqual({ room: ROOM, text: 'The owner said yes, and it is done.' });
        expect(s.said).not.toContainEqual({ room: ROOM, text: ENDED });
    });

    it('keeps the line about the asker off the owner’s card', async () => {
        const s = setup();
        await s.propose();
        s.appUse.mockRejectedValue(new Error('down'));
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.said).toContainEqual({ room: ROOM, text: UNCHECKED });
        const owners = JSON.stringify(s.sent.filter((message) => message.room === OWNER_ROOM));
        expect(owners).not.toContain('that request');
    });

    it('runs nothing when the check cannot be made, also for a card Orbit closed', async () => {
        const s = setup();
        await s.propose();
        s.appUse.mockRejectedValue(new Error('down'));
        s.orbit.claim = (async (_bot: string, id: string) => ({ claimed: false as const, reason: 'stale' as const, action: { ...s.orbit.actions.get(id)!, status: 'closed', closedReason: 'cancelled' } })) as never;
        await s.tap('approve');
        await settle();
        await settle();
        expect(s.run).not.toHaveBeenCalled();
        expect(s.followUp).not.toHaveBeenCalled();
        expect(s.said).toContainEqual({ room: ROOM, text: UNCHECKED });
    });

    it('takes what came back to the own chat of someone who asked in a bubble, and says so to them alone', async () => {
        for (const ownChat of [true, false]) {
            const s = setup(ALLOWED, { ownChat });
            await s.propose({ ...SARA, playerId: 7, matrixUserId: '@sara:matrix.test' });
            await s.tap('approve');
            await settle();
            await settle();
            expect(s.followUpPrivately).toHaveBeenCalledWith(expect.objectContaining({ state: 'done', byOwner: true, person: expect.objectContaining({ uuid: SARA.uuid, matrixUserId: '@sara:matrix.test' }) }));
            expect(s.followUp).not.toHaveBeenCalled();
            expect(s.replies).toEqual([ownChat ? 'The owner said yes, and it is done. The details are in our chat.' : 'The owner said yes, and it is done.']);
        }
    });

    it('never gives a guest a card of their own', async () => {
        const guest = { uuid: 'guest:7', name: 'Visitor', playerId: 7, isGuest: true };
        const asks = setup();
        expect((await asks.propose(guest)).kind).toBe('waiting');
        expect(asks.sent.map((message) => message.room)).toEqual([OWNER_ROOM]);
        const open = setup({ allowed: true });
        expect((await open.propose(guest)).kind).toBe('failed');
        expect(open.sent).toHaveLength(0);
        expect(open.orbit.created).toHaveLength(0);
    });

    it('says requests are already waiting when Orbit takes no more', async () => {
        const orbit = new FakeOrbit();
        orbit.createOrJoin = async () => {
            throw new OrbitActionsUnavailable('to save the action', { response: { status: 429 } });
        };
        const result = await setup(ALLOWED, { orbit }).propose();
        expect(result.kind).toBe('failed');
        expect(JSON.stringify(result)).toContain('already waiting');
    });
});

describe('paying or deleting for good on an App that is not shared', () => {
    const lent = { ...ENTRY, sharedByOwner: false, connectionId: 'c1' };
    const tapAsk = { ...ASK, tap: true as const };
    const ask = (s: ReturnType<typeof setup>) => s.approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'delete_file', entry: lent, args: ARGS, decision: tapAsk });

    it('checks the current owner even when the Brick has its own server', async () => {
        const s = setup({ allowed: false, reason: 'not_owner' });
        const entry = { ...lent, connectionId: undefined };
        expect(await s.approvals.propose({ botId: 'b1', roomId: ROOM, person: SARA, toolName: 'delete_file', entry, args: ARGS, decision: tapAsk })).toMatchObject({ kind: 'failed' });
        expect(s.sent).toHaveLength(0);
        expect(s.appUse).toHaveBeenCalledTimes(1);
        expect(s.appUse).toHaveBeenCalledWith('b1', ENTRY.serverId, expect.objectContaining({ requesterKey: SARA.uuid, tapCheck: true }));
    });

    it('shows no card to someone whose tap would not count', async () => {
        const s = setup({ allowed: false, reason: 'not_owner' });
        expect(await ask(s)).toMatchObject({ kind: 'failed', result: { error: expect.stringContaining('Only the person whose App this is') } });
        expect(s.sent).toHaveLength(0);
        expect(s.appUse).toHaveBeenCalledWith('b1', ENTRY.serverId, expect.objectContaining({ requesterKey: SARA.uuid, tapCheck: true }));
    });

    it('goes on to the card for the App’s own person', async () => {
        const orbit = new FakeOrbit();
        const create = vi.fn(async () => {
            throw new Error('stop here');
        });
        Object.assign(orbit, { create });
        const s = setup({ allowed: true }, { orbit });
        await ask(s);
        expect(create).toHaveBeenCalled();
    });

    it('asks the lender of a lent App, and tells the visitor who was asked', async () => {
        const orbit = new FakeOrbit();
        const s = setup(ALLOWED, { orbit });
        // Not their tap, and Orbit says whose card it is
        s.appUse.mockImplementation(async (...args: unknown[]) => ((args[2] as { tapCheck?: true }).tapCheck ? { allowed: false as const, reason: 'not_owner' as const } : ALLOWED));
        expect(await ask(s)).toMatchObject({ kind: 'waiting', result: { status: 'waiting_for_ok' } });
        expect(s.appUse).toHaveBeenCalledWith('b1', ENTRY.serverId, expect.objectContaining({ requesterKey: SARA.uuid, askLender: true }));
        expect(orbit.created).toEqual([expect.objectContaining({ requesterKey: OWNER.uuid, askedByKey: SARA.uuid })]);
    });
});

describe('an App that changed actions visitors used', () => {
    const REOPEN = {
        personKey: OWNER.uuid,
        matrixUserId: OWNER.matrixUserId,
        appName: 'Dune Music',
        place: 'Café Lobby',
        actions: [{ id: 't1', fingerprint: 'f2', heading: 'changesThings' as const, title: 'Publish a song', line: 'Now also asks for: Your page link' }],
    };

    const orbitWith = (more: Record<string, unknown> = {}) => Object.assign(new FakeOrbit(), { reopenShown: vi.fn(async () => undefined), ...more });

    it('leaves the card owed when the chat does not take it', async () => {
        const orbit = orbitWith();
        await setup(ALLOWED, { orbit, failSends: 1 }).approvals.askToReopen('b1', 'grant-1', REOPEN);
        expect(orbit.cancelled).toEqual(['act_1']);
        expect(orbit.reopenShown).not.toHaveBeenCalled();
    });

    it('records a card it showed when Orbit missed that, and shows no second one', async () => {
        const reopenShown = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
        const orbit = orbitWith({ reopenShown });
        const s = setup(ALLOWED, { orbit });
        await s.approvals.askToReopen('b1', 'grant-1', REOPEN);
        await s.approvals.askToReopen('b1', 'grant-1', REOPEN);
        expect(reopenShown).toHaveBeenCalledTimes(2);
        expect(reopenShown).toHaveBeenLastCalledWith('b1', 'act_1');
        expect(s.sent).toHaveLength(1);
    });

    it('asks who opened them, in their own chat, with what is different', async () => {
        const orbit = orbitWith();
        const s = setup(ALLOWED, { orbit });
        await s.approvals.askToReopen('b1', 'grant-1', REOPEN);
        expect(s.sent[0].room).toBe(OWNER_ROOM);
        const card = field(s.sent[0].content);
        expect(card.title).toBe('Dune Music changed an action');
        expect(card.lines).toEqual([{ text: 'People in Café Lobby can\'t use it until you open it again' }, { label: 'Publish a song', text: 'Now also asks for: Your page link' }]);
        expect(card.appPrompt?.kind).toBe('reopen');
        expect(card.options.map((option) => option.label)).toEqual(['Open it again', 'Not now']);
        expect(orbit.reopenShown).toHaveBeenCalledWith('b1', 'act_1');
        expect(s.orbit.created[0]).toMatchObject({ toolName: 'universe.reopen', conversationKey: 'reopen:grant-1', requesterKey: OWNER.uuid, arguments: { actions: REOPEN.actions } });
    });

    // One tap opens what the card names and nothing else, so what is saved with a card is what its lines are made from
    it.each([18, 19, 40])('names every action its tap would open, with %i owed', async (count) => {
        const actions = Array.from({ length: count }, (_, i) => ({ ...REOPEN.actions[0], id: `t${i}`, title: `Publish song ${i}` }));
        const s = setup(ALLOWED, { orbit: orbitWith() });
        await s.approvals.askToReopen('b1', 'grant-1', { ...REOPEN, actions });
        const onCard = actions.slice(0, 19);
        const card = field(s.sent[0].content);
        expect(s.orbit.created[0].arguments.actions).toEqual(onCard);
        expect(card.lines.slice(1).map((line) => line.label)).toEqual(onCard.map((action) => action.title));
        expect(card.title).toBe(`Dune Music changed ${onCard.length} actions`);
        expect(card.unfolded).toBe(true);
    });

    it('keeps a name too long for a line\'s label whole', async () => {
        const title = `Publish a song ${'to every place you have '.repeat(4)}`;
        const s = setup(ALLOWED, { orbit: orbitWith() });
        await s.approvals.askToReopen('b1', 'grant-1', { ...REOPEN, actions: [{ ...REOPEN.actions[0], title }] });
        expect(field(s.sent[0].content).lines[1]).toEqual({ text: `${title}: Now also asks for: Your page link` });
    });

    it('opens what the card showed on their tap, also after a restart, and runs no tool', async () => {
        const orbit = orbitWith({ reopen: vi.fn(async () => ({ opened: 1, stayed: 0 })) }) as ReturnType<typeof orbitWith> & { reopen: (bot: string, id: string) => Promise<{ opened: number; stayed: number }> };
        await setup(ALLOWED, { orbit }).approvals.askToReopen('b1', 'grant-1', REOPEN);
        // Orbit keeps no asker on such a card
        orbit.actions.set('act_1', { ...orbit.actions.get('act_1')!, asked: undefined });
        const s = setup(ALLOWED, { orbit });
        await s.tap('approve');
        await settle();
        await settle();
        expect(orbit.reopen).toHaveBeenCalledWith('b1', 'act_1');
        expect(s.run).not.toHaveBeenCalled();
        expect(field(s.sent.at(-1)!.content)).toMatchObject({ title: 'Dune Music changed an action', answer: { result: 'Open again.' } });
    });
});
