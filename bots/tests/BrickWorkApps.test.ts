import { describe, expect, it, vi } from 'vitest';
import { WorkApps, needsCard } from '../server/BrickWorkApps';
import type { WorkRun } from '../server/BrickWorkClient';
import type { TaskAppsDeps } from '../server/BrickTaskApps';
import { ToolApprovals } from '../mcp/ToolApprovals';
import { ASK_KEY } from '../mcp/ApprovalCard';
import type { NewAction, SavedAction, OrbitActions } from '../mcp/OrbitActions';
import type { GateCall, GateDecision } from '../mcp/ToolGate';
import type { ToolServerEntry } from '../mcp/MCPConnector';

const person = { uuid: 'test-owner', matrixUserId: '@test-owner:example.test', isGuest: false };
const run: WorkRun = {
    id: '96461af1-82c0-4a1e-89ae-30c0d559cd4e', claim: 'private-claim', attempt: 1,
    fromId: 'start', toId: 'helper', roomId: '!start:example.test', userId: person.uuid, matrixUserId: person.matrixUserId,
    files: [], ask: 'Create a draft', effects: [],
};
const entry: ToolServerEntry = { serverId: 'drafts-app', serverUrl: 'https://example.test', authType: 'none', fingerprint: 'fingerprint', title: 'Create draft' };
const permission: GateDecision = { kind: 'ask', heading: 'makesNew', notReviewed: false, policyRevision: 5, fingerprint: entry.fingerprint! };
const tap = { ask: 'proposal', revision: 1, tap: { action: 'decide' as const, option: 'approve' as const } };
/** Lets the detached run finish: the card shows the pick before the App is called, so one turn of the loop is not enough. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
    let saved: SavedAction;
    const state = { active: true, visible: true, theirs: true, expectedRoom: run.roomId, allowed: true, permission, stoppedDuringCheck: false, stopDuringRoom: false, stopAfterClaim: false, savedWork: undefined as undefined | Record<string, string>, rebind: false, ownersCard: false, access: false };
    const read = async (botId?: string) => {
        if (!state.active) return null;
        if (state.stopAfterClaim && saved.status === 'running') return { ...saved, status: 'closed' as const };
        if (state.rebind && botId) return { ...saved, botId, work: { ...saved.work!, toId: botId } };
        return saved;
    };
    const createOrJoin = vi.fn(async (botId: string, input: NewAction) => {
        const { work: _work, ...rest } = input;
        saved = {
            ...rest, id: tap.ask, botId, status: 'waiting', closedReason: null, revision: 1, reviewExpiresAt: new Date().toISOString(),
            work: { toId: run.toId, roomId: run.roomId, matrixUserId: run.matrixUserId, ...state.savedWork },
        };
        return { action: saved, created: true };
    });
    const decide = vi.fn(async () => {
        if (saved.status !== 'waiting') return { outcome: 'already_decided', action: saved };
        saved = { ...saved, status: 'approved', revision: saved.revision + 1 };
        return { outcome: 'decided', action: saved };
    });
    const claim = vi.fn(async () => {
        if (saved.status !== 'approved') return { claimed: false, action: saved };
        saved = { ...saved, status: 'running', revision: saved.revision + 1 };
        return { claimed: true, attemptId: 'attempt', action: { ...saved, work: undefined } };
    });
    const finish = vi.fn(async () => ({ ...saved, status: 'done' }));
    const findGrant = vi.fn(async () => ({ grantId: 'must-never-use' }));
    const cancel = vi.fn(async () => undefined);
    const orbit = { createOrJoin, read, decide, claim, finish, findGrant, cancel, cardSettings: async () => ({ cardWaitMinutes: 5 }) };
    const send = vi.fn(async () => '$approval');
    const execute = vi.fn(async (..._args: unknown[]): Promise<unknown> => state.access
        ? { done: { githubAccess: { repo: 'owner/repo', account: 'owner', case: 'not_let_in' } } }
        : [{ type: 'text', text: 'Draft created' }]);
    const gitHubCard = vi.fn(async () => undefined);
    const followUp = vi.fn(async () => undefined);
    const find = vi.fn(async () => entry);
    const gate = { decide: vi.fn(async ({ botId }: { botId: string }): Promise<GateDecision> => {
        if (state.stoppedDuringCheck) state.active = false;
        if (botId !== run.toId) return { kind: 'refuse', why: 'off', line: 'Off' };
        return state.permission;
    }) };
    const approvals = () => new ToolApprovals({
        orbit: orbit as unknown as OrbitActions, gate, tools: { run: execute, find }, followUp,
        cards: { send, say: async () => undefined }, directRoomIs: async () => {
            if (state.stopDuringRoom && saved?.status === 'running') state.active = false;
            return state.visible;
        }, roomStillTheirs: () => state.visible && state.theirs, gitHubCard,
    });
    const original = approvals();
    const room = vi.fn<TaskAppsDeps['room']>(async () => ({ ok: true, roomId: state.expectedRoom }));
    const direct = vi.fn();
    const discover = vi.fn<TaskAppsDeps['discover']>(async () => ({
        tools: ['create_draft', 'brick_work_ask'].map(name => ({ type: 'function', function: { name, description: name, parameters: {} } })),
        servers: new Map([['create_draft', entry], ['brick_work_ask', entry]]),
    }));
    const asOwner = { propose: (input: Parameters<ToolApprovals['propose']>[0]) => original.propose(state.ownersCard ? { ...input, ownersCard: true } : input) };
    const app = new WorkApps({ gate, discover, room, call: direct, approvals: asOwner as never });
    const open = (work = run) => app.open(work, async () => state.allowed);
    async function propose() {
        const session = await open();
        expect(session?.definitions.map(t => t.function.name)).toEqual(['create_draft']);
        await session!.call('create_draft', { title: 'The draft' });
        expect(session!.waiting()).toBe(true);
        return session!;
    }
    return { state, orbit, open, propose, original, approvals, room, direct, discover, send, find, execute, followUp, gate, gitHubCard, app };
}

/** The card was asked once, then edited once to show the owner's pick, with nothing about how the step went. */
function showsOnlyThePick(send: ReturnType<typeof setup>['send']) {
    expect(send).toHaveBeenCalledTimes(2);
    const content = (send.mock.calls[1] as unknown[])[2] as Record<string, any>;
    expect((content['m.new_content'] ?? content)[ASK_KEY].answer).toEqual({ option: 'approve' });
}

describe('work card App approval', () => {
    it('shows only in the starting chat, uses the helper App, and survives a restart with no second DM', async () => {
        const s = setup();
        const session = await s.propose();
        await session.call('create_draft', {});
        expect(s.discover).toHaveBeenCalledWith('helper');
        expect(s.room).toHaveBeenCalledWith('start', person.matrixUserId);
        expect(s.orbit.createOrJoin).toHaveBeenCalledWith('start', expect.objectContaining({
            conversationKey: `work:${run.id}`, rememberScope: null,
            work: { claim: run.claim, toId: 'helper', roomId: run.roomId },
        }));
        expect(s.send).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(s.send.mock.calls)).not.toContain(run.claim);
        expect(s.orbit.findGrant).not.toHaveBeenCalled();
        expect(s.direct).not.toHaveBeenCalled();
        const restarted = s.approvals();
        await restarted.handleTap('start', run.roomId, person, tap);
        await settle();
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.find).toHaveBeenCalledWith('helper', 'create_draft', entry.serverId);
        expect(s.execute).toHaveBeenCalledTimes(1);
        expect(s.execute).toHaveBeenCalledWith('helper', entry, 'create_draft', { title: 'The draft' }, person.uuid, expect.objectContaining({ callId: 'attempt' }));
        expect(s.send.mock.calls.every(args => (args as unknown[])[0] === 'start' && (args as unknown[])[1] === run.roomId)).toBe(true);
        expect(s.followUp).not.toHaveBeenCalled();
    });

    it('does not offer calls the model could run without the exact owner tap, or schedule another action on resumption', async () => {
        const s = setup();
        expect(await s.open({ ...run, effects: ['done'] })).toBeNull();
        expect(await s.open({ ...run, fromId: run.toId })).toBeNull();
        s.state.permission = { kind: 'run', heading: 'changesThings', policyRevision: 5, fingerprint: entry.fingerprint! };
        expect(await s.open()).toBeNull();
        s.state.permission = { kind: 'run', heading: 'makesNew', policyRevision: 5, fingerprint: entry.fingerprint! };
        await s.propose();
        expect(s.direct).not.toHaveBeenCalled();
    });

    it.each(['claim', 'room'])('rechecks %s before proposing', async (lost) => {
        const s = setup();
        const session = await s.open();
        if (lost === 'room') s.state.expectedRoom = '!elsewhere:example.test';
        else s.state.allowed = false;
        const refused = await session!.call('create_draft', {});
        if (lost === 'room') expect(refused).toContain('there is no chat');
        expect(s.orbit.createOrJoin).not.toHaveBeenCalled();
    });

    it('refuses a visitor, a forwarded tap, an expired job, and attempts to remember or detach the action', async () => {
        const s = setup();
        await s.propose();
        await s.original.handleTap('start', run.roomId, { ...person, isGuest: true }, tap);
        await s.approvals().handleTap('start', '!other:example.test', person, tap);
        await s.original.handleTap('start', run.roomId, person, { ...tap, tap: { action: 'decide', option: 'approveAndRemember' } });
        await s.original.handleTap('start', run.roomId, person, { ...tap, tap: { action: 'reviewAgain' } });
        s.state.active = false;
        await s.original.handleTap('start', run.roomId, person, tap);
        expect(s.orbit.decide).not.toHaveBeenCalled();
        expect(s.send).toHaveBeenCalledTimes(1);
        expect(s.execute).not.toHaveBeenCalled();
    });

    it('does not redraw with a late result after Stop', async () => {
        const s = setup();
        await s.propose();
        s.orbit.finish.mockResolvedValueOnce({ ...(await s.orbit.read())!, status: 'running' });
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.execute).toHaveBeenCalledOnce();
        showsOnlyThePick(s.send);
    });

    it('leaves no buttons on the card when a slow edit lands during a run whose end is not Orbit’s to show', async () => {
        const s = setup();
        // A card that still waits is joined, not asked a second time
        const make = s.orbit.createOrJoin.getMockImplementation()!;
        s.orbit.createOrJoin.mockImplementationOnce(async (botId, input) => {
            const made = await make(botId, input);
            made.action.reviewExpiresAt = new Date(Date.now() + 60_000).toISOString();
            return made;
        });
        await s.propose();
        // The same call asked again, by the job's next run: it joins the waiting card
        const again = await s.open();
        let release: () => void = () => undefined;
        const slow = new Promise<void>((resolve) => (release = resolve));
        const landed: unknown[] = [];
        s.send.mockImplementation((async (...args: unknown[]) => {
            const content = args[2] as Record<string, any>;
            if (!(content['m.new_content'] ?? content)[ASK_KEY].answer) await slow;
            landed.push((content['m.new_content'] ?? content)[ASK_KEY].answer);
            return '$approval';
        }) as never);
        s.state.permission = { ...permission, workflowUnchecked: true } as GateDecision;
        s.send.mockClear();
        const edited = again!.call('create_draft', { title: 'The draft' });
        await settle();
        expect(s.send).toHaveBeenCalledTimes(1);
        expect(s.orbit.createOrJoin).toHaveBeenCalledTimes(1);
        let done: (value: unknown) => void = () => undefined;
        s.execute.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
        s.orbit.finish.mockResolvedValueOnce({ ...(await s.orbit.read())!, status: 'running' });
        s.state.permission = permission;
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        release();
        await edited;
        done([{ type: 'text', text: 'Draft created' }]);
        await settle();
        await settle();
        expect(landed.at(-1)).toEqual({ option: 'approve' });
    });

    it('does not ask a work card again as this Brick after the App is signed in again', async () => {
        const s = setup();
        await s.propose();
        const saved = (await s.orbit.read())!;
        s.orbit.decide.mockImplementationOnce(async () => {
            const closed = { ...saved, status: 'closed' as const, closedReason: 'signed_in_again' as const, revision: 2 };
            vi.spyOn(s.orbit, 'read').mockResolvedValue(closed);
            return { outcome: 'already_decided', action: closed };
        });
        s.find.mockClear();
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.find).not.toHaveBeenCalledWith('start', 'create_draft', expect.anything());
        expect(s.orbit.createOrJoin).toHaveBeenCalledTimes(1);
    });

    it.each(['revoked', 'stopped', 'policy', 'stopped during room lookup'])('blocks execution when %s after the owner tap', async (cause) => {
        const s = setup();
        await s.propose();
        if (cause === 'stopped') s.state.stoppedDuringCheck = true;
        if (cause === 'stopped during room lookup') s.state.stopDuringRoom = true;
        if (cause === 'revoked') s.state.permission = { kind: 'refuse', why: 'off', line: 'Off' };
        if (cause === 'policy') s.state.permission = { ...permission, policyRevision: 6 };
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.orbit.claim).toHaveBeenCalled();
        expect(s.execute).not.toHaveBeenCalled();
        expect(s.orbit.finish).toHaveBeenCalledWith('start', 'proposal', { attemptId: 'attempt', outcome: 'notSent' });
    });

    // The guards below each failed no test before: the work card's own checks, one by one.

    it('shows no card when Orbit saved the action for another Brick, room or chat than the job names', async () => {
        for (const change of [{ toId: 'someone-else' }, { roomId: '!elsewhere:example.test' }, { matrixUserId: '@other:example.test' }]) {
            const s = setup();
            s.state.savedWork = change;
            const session = await s.open();
            await session!.call('create_draft', {});
            expect(s.send).not.toHaveBeenCalled();
            expect(s.orbit.cancel).toHaveBeenCalledTimes(1);
        }
    });

    it('refuses a tap from a chat user other than the one Orbit saved, even when everything else matches', async () => {
        const s = setup();
        await s.propose();
        await s.original.handleTap('start', run.roomId, { ...person, matrixUserId: '@other:example.test' }, tap);
        await settle();
        expect(s.orbit.decide).not.toHaveBeenCalled();
        expect(s.execute).not.toHaveBeenCalled();
    });

    it('refuses a tap that arrives for the helper Brick instead of the starting Brick', async () => {
        const s = setup();
        await s.propose();
        s.state.rebind = true;
        await s.approvals().handleTap('helper', run.roomId, person, tap);
        await settle();
        expect(s.orbit.decide).not.toHaveBeenCalled();
        expect(s.execute).not.toHaveBeenCalled();
    });

    it.each([
        ['Stop closed the action', (s: ReturnType<typeof setup>) => { s.state.stopAfterClaim = true; }],
        ['someone else joined the room', (s: ReturnType<typeof setup>) => { s.state.theirs = false; }],
        ['the App turned out not to be reviewed', (s: ReturnType<typeof setup>) => { s.state.permission = { ...permission, notReviewed: true }; }],
    ])('does not run the App when %s between the owner tap and the call', async (_cause, change) => {
        const s = setup();
        await s.propose();
        change(s);
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.execute).not.toHaveBeenCalled();
    });

    it('shows no GitHub access card for a job of another Brick, and none after the chat stopped being only theirs', async () => {
        const s = setup();
        s.state.ownersCard = true;
        s.state.access = true;
        await s.propose();
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.execute).toHaveBeenCalledOnce();
        expect(s.gitHubCard).not.toHaveBeenCalled();
    });

    it('does not edit the card after the chat stopped being only theirs while the App ran', async () => {
        const s = setup();
        await s.propose();
        s.execute.mockImplementationOnce(async () => {
            s.state.theirs = false;
            return [{ type: 'text', text: 'Draft created' }];
        });
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.execute).toHaveBeenCalledOnce();
        showsOnlyThePick(s.send);
    });

    it('keeps two jobs asking for the same thing apart, one card each', async () => {
        const s = setup();
        const second = { ...run, claim: 'another-claim' };
        const [a, b] = [await s.open(), await s.open(second)];
        await Promise.all([a!.call('create_draft', { title: 'Same' }), b!.call('create_draft', { title: 'Same' })]);
        expect(s.orbit.createOrJoin).toHaveBeenCalledTimes(2);
    });

    it('uses the helper Brick for every tool lookup and permission check, also after a restart', async () => {
        const s = setup();
        await s.propose();
        await s.approvals().handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.find.mock.calls.length).toBeGreaterThan(1);
        expect(s.find.mock.calls.every((call) => (call as unknown[])[0] === 'helper')).toBe(true);
        expect(s.gate.decide.mock.calls.every((call) => (call as unknown[])[0] && (call[0] as { botId: string }).botId === 'helper')).toBe(true);
    });

    it('offers a ready-made App’s lookups and batch tool, runs only the lookups, and cards the action', async () => {
        const readyMade: ToolServerEntry = { ...entry, readyMade: true };
        const names = ['COMPOSIO_SEARCH_TOOLS', 'COMPOSIO_MULTI_EXECUTE_TOOL'];
        const decide = vi.fn(async ({ toolName, args }: GateCall): Promise<GateDecision> => {
            if (toolName === 'COMPOSIO_SEARCH_TOOLS') return { kind: 'run', heading: 'looksUp', policyRevision: 5, fingerprint: 'fingerprint' };
            if (!args) return { kind: 'run', policyRevision: 5, fingerprint: 'fingerprint' };
            const sends = JSON.stringify(args).includes('GMAIL_SEND_EMAIL');
            return sends ? { kind: 'ask', heading: 'deletesOrSends', notReviewed: false, policyRevision: 5, fingerprint: 'fingerprint' } : { kind: 'run', heading: 'changesThings', policyRevision: 5, fingerprint: 'fingerprint' };
        });
        const direct = vi.fn(async (..._args: unknown[]) => ({ tools: ['GMAIL_SEND_EMAIL'] }));
        const propose = vi.fn(async () => ({ kind: 'waiting' as const, result: { waiting: true } }));
        const allowed = vi.fn(async () => true);
        const app = new WorkApps({
            gate: { decide },
            discover: async () => ({ tools: names.map((name) => ({ type: 'function', function: { name, description: name, parameters: {} } })), servers: new Map(names.map((name) => [name, readyMade])) }),
            room: async () => ({ ok: true, roomId: run.roomId }),
            call: direct,
            approvals: { propose },
        });
        const session = (await app.open(run, allowed))!;
        expect(session.definitions.map((tool) => tool.function.name)).toEqual(['COMPOSIO_MULTI_EXECUTE_TOOL', 'COMPOSIO_SEARCH_TOOLS']);
        expect(await session.call('COMPOSIO_SEARCH_TOOLS', { queries: [{ use_case: 'send mail' }] })).toContain('GMAIL_SEND_EMAIL');
        expect(direct).toHaveBeenCalledTimes(1);
        expect(direct.mock.calls[0][0]).toBe('helper');
        // A step with no card of its own is not run, neither is it asked
        expect(await session.call('COMPOSIO_MULTI_EXECUTE_TOOL', { tools: [{ tool_slug: 'GMAIL_ADD_LABEL', arguments: {} }] })).toContain('no permission');
        expect(session.fault()).toBeNull();
        await session.call('COMPOSIO_MULTI_EXECUTE_TOOL', { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: {} }] });
        expect(session.waiting()).toBe(true);
        expect(propose).toHaveBeenCalledWith(expect.objectContaining({ botId: 'start', toolName: 'COMPOSIO_MULTI_EXECUTE_TOOL' }));
        expect(direct).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['every App failed', [true, true], 'unsure'],
        ['one App answered', [true, false], null],
    ])('says a joined lookup is a passing fault when %s', async (_case, fails, fault) => {
        const first: ToolServerEntry = { ...entry, serverId: 'one', serverName: 'One', readyMade: true, otherApps: [{ ...entry, serverId: 'two', serverName: 'Two', readyMade: true }] };
        const app = new WorkApps({
            gate: { decide: async () => ({ kind: 'run', heading: 'looksUp', policyRevision: 5, fingerprint: 'fingerprint' }) },
            discover: async () => ({ tools: [{ type: 'function', function: { name: 'COMPOSIO_SEARCH_TOOLS', description: 'x', parameters: {} } }], servers: new Map([['COMPOSIO_SEARCH_TOOLS', first]]) }),
            room: async () => ({ ok: true, roomId: run.roomId }),
            call: async (_brick, server) => {
                if (fails[server.serverId === 'one' ? 0 : 1]) throw new Error('down');
                return { found: 'GMAIL_SEND_EMAIL' };
            },
            approvals: { propose: vi.fn() },
        });
        const session = (await app.open(run, async () => true))!;
        const answer = await session.call('COMPOSIO_SEARCH_TOOLS', { queries: [{ use_case: 'send mail' }] });
        expect(session.fault()).toBe(fault);
        if (fault === null) expect(answer).toContain('GMAIL_SEND_EMAIL');
    });

    it.each([
        ['the App is not a ready-made one', { ...entry }, true],
        ['the job is no longer allowed', { ...entry, readyMade: true }, false],
    ])('runs no lookup when %s', async (_case, server: ToolServerEntry, live) => {
        const direct = vi.fn();
        const app = new WorkApps({
            gate: { decide: async () => ({ kind: 'run', heading: 'looksUp', policyRevision: 5, fingerprint: 'fingerprint' }) },
            discover: async () => ({ tools: [{ type: 'function', function: { name: 'COMPOSIO_SEARCH_TOOLS', description: 'x', parameters: {} } }], servers: new Map([['COMPOSIO_SEARCH_TOOLS', server]]) }),
            room: async () => ({ ok: true, roomId: run.roomId }),
            call: direct,
            approvals: { propose: vi.fn() },
        });
        let allowed = true;
        const session = (await app.open(run, async () => allowed))!;
        allowed = live;
        await session.call('COMPOSIO_SEARCH_TOOLS', {});
        expect(direct).not.toHaveBeenCalled();
    });

    it.each([
        ['the chat could not be asked', { ok: false as const, reason: 'unsure' as const }, 'unsure'],
        ['there is no chat any more', { ok: false as const, reason: 'no_chat' as const }, 'no_chat'],
    ])('says why no card could be shown when %s', async (_case, answer, why) => {
        const s = setup();
        const session = (await s.open())!;
        s.room.mockResolvedValueOnce(answer);
        await session.call('create_draft', {});
        expect(session.fault()).toBe(why);
        expect(s.orbit.createOrJoin).not.toHaveBeenCalled();
    });

    it.each([
        ['could not be checked', 'cannot_check' as const, 'unsure'],
        ['is turned off', 'off' as const, null],
    ])('tells a step that %s apart', async (_case, why, fault) => {
        const s = setup();
        const session = (await s.open())!;
        s.state.permission = { kind: 'refuse', why, line: 'Not now' };
        await session.call('create_draft', {});
        expect(session.fault()).toBe(fault);
        expect(s.orbit.createOrJoin).not.toHaveBeenCalled();
    });

    it('says a card Orbit could not save is a passing fault', async () => {
        const s = setup();
        const session = (await s.open())!;
        s.orbit.createOrJoin.mockRejectedValueOnce(new Error('down'));
        await session.call('create_draft', {});
        expect(session.fault()).toBe('unsure');
        expect(session.waiting()).toBe(false);
    });

    it.each([
        ['before the App was called', false],
        ['after the App was called', true],
    ])('does not redraw a work card with an outcome Orbit did not record, stopping %s', async (_case, started) => {
        const s = setup();
        await s.propose();
        s.orbit.finish.mockRejectedValue(new Error('down'));
        if (started) s.execute.mockRejectedValueOnce(new Error('lost'));
        else s.find.mockImplementationOnce(() => { throw new Error('lost'); });
        await s.original.handleTap('start', run.roomId, person, tap);
        await settle();
        expect(s.orbit.claim).toHaveBeenCalled();
        expect(s.execute).toHaveBeenCalledTimes(started ? 1 : 0);
        expect(s.orbit.finish).toHaveBeenCalled();
        showsOnlyThePick(s.send);
        expect(s.followUp).not.toHaveBeenCalled();
    });

    it('asks the owner only about a step that already needs the owner, never about an unreviewed App', () => {
        expect(needsCard({ ...permission, notReviewed: false })).toBe(true);
        expect(needsCard({ ...permission, notReviewed: true })).toBe(false);
        expect(needsCard({ kind: 'run', heading: 'makesNew', policyRevision: 5, fingerprint: 'f' } as GateDecision)).toBe(true);
        expect(needsCard({ kind: 'run', heading: 'changesThings', policyRevision: 5, fingerprint: 'f' } as GateDecision)).toBe(false);
        expect(needsCard({ kind: 'refuse', why: 'off', line: 'Off' })).toBe(false);
    });

    it('offers no card for an App that turned out never to be reviewed', async () => {
        const s = setup();
        const session = await s.open();
        s.state.permission = { ...permission, notReviewed: true };
        await session!.call('create_draft', {});
        expect(s.orbit.createOrJoin).not.toHaveBeenCalled();
        expect(session!.waiting()).toBe(false);
    });
});
