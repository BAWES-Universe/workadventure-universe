import { describe, expect, it, vi } from 'vitest';
import { WorkApps } from '../server/BrickWorkApps';
import type { WorkRun } from '../server/BrickWorkClient';
import type { TaskAppsDeps } from '../server/BrickTaskApps';
import { ToolApprovals } from '../mcp/ToolApprovals';
import type { NewAction, SavedAction, OrbitActions } from '../mcp/OrbitActions';
import type { GateDecision } from '../mcp/ToolGate';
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
const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
    let saved: SavedAction;
    const state = { active: true, visible: true, expectedRoom: run.roomId, allowed: true, permission, stoppedDuringCheck: false, stopDuringRoom: false };
    const read = async () => state.active ? saved : null;
    const createOrJoin = vi.fn(async (botId: string, input: NewAction) => {
        const { work: _work, ...rest } = input;
        saved = {
            ...rest, id: tap.ask, botId, status: 'waiting', closedReason: null, revision: 1, reviewExpiresAt: new Date().toISOString(),
            work: { toId: run.toId, roomId: run.roomId, matrixUserId: run.matrixUserId },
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
    const orbit = { createOrJoin, read, decide, claim, finish, findGrant, cardSettings: async () => ({ cardWaitMinutes: 5 }) };
    const send = vi.fn(async () => '$approval');
    const execute = vi.fn(async () => [{ type: 'text', text: 'Draft created' }]);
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
        }, roomStillTheirs: () => state.visible,
    });
    const original = approvals();
    const room = vi.fn<TaskAppsDeps['room']>(async () => ({ ok: true, roomId: state.expectedRoom }));
    const direct = vi.fn();
    const discover = vi.fn<TaskAppsDeps['discover']>(async () => ({
        tools: ['create_draft', 'ask_brick'].map(name => ({ type: 'function', function: { name, description: name, parameters: {} } })),
        servers: new Map([['create_draft', entry], ['ask_brick', entry]]),
    }));
    const app = new WorkApps({ gate, discover, room, call: direct, approvals: original });
    const open = (work = run) => app.open(work, async () => state.allowed);
    async function propose() {
        const session = await open();
        expect(session?.definitions.map(t => t.function.name)).toEqual(['create_draft']);
        await session!.call('create_draft', { title: 'The draft' });
        expect(session!.waiting()).toBe(true);
        return session!;
    }
    return { state, orbit, open, propose, original, approvals, room, direct, discover, send, find, execute, followUp, gate };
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
        expect(s.send).toHaveBeenCalledTimes(1);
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
});
