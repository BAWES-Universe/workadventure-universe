/** An App's card asked from the loop, with the real approvals: a yes, a no, no tap and a tap after a restart. */
import { describe, expect, it, vi } from 'vitest';
import { appCallEnd } from '../../ai/AIService';
import { ASK_KEY } from '../../mcp/ApprovalCard';
import { ToolApprovals } from '../../mcp/ToolApprovals';

const person = { uuid: 'u', matrixUserId: '@u:x', isGuest: false };
const entry = { serverId: 'gmail', serverName: 'Gmail', title: 'Send email', inputSchema: {}, fingerprint: 'f' };
const decision = { kind: 'ask', heading: 'deletesOrSends', fingerprint: 'f', policyRevision: 1 } as const;

function pretendOrbit() {
    const actions = new Map<string, Record<string, unknown> & { revision: number }>();
    const put = (id: string, change: object) => {
        const next = { ...actions.get(id)!, ...change, revision: actions.get(id)!.revision + 1 };
        actions.set(id, next);
        return next;
    };
    return {
        cardSettings: async () => ({ cardWaitMinutes: 10 }),
        findGrant: async () => null,
        create: async (_bot: string, input: { arguments: unknown }) => {
            const id = `act_${actions.size + 1}`;
            const action = { id, botId: 'b', status: 'waiting', revision: 1, reviewExpiresAt: '2030-01-01T00:00:00.000Z', ...input };
            actions.set(id, action);
            return action;
        },
        read: async (_bot: string, id: string) => actions.get(id) ?? null,
        decide: async (_bot: string, id: string, input: { decision: string }) => {
            const no = input.decision === 'decline';
            return { outcome: 'decided', action: put(id, { status: no ? 'closed' : 'approved', closedReason: no ? 'declined' : null }), grantId: null };
        },
        claim: async (_bot: string, id: string) => ({ claimed: true, action: put(id, { status: 'running' }), attemptId: 'att' }),
        finish: async (_bot: string, id: string) => put(id, { status: 'done' }),
    };
}

function server(orbit = pretendOrbit()) {
    const sent: Record<string, any>[] = [];
    const run = vi.fn(async () => ({ success: true }));
    const followUp = vi.fn(async () => {});
    const unused = vi.fn();
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => `event-${sent.push(content)}`,
            say: async () => {},
        },
        gate: { decide: async () => decision } as never,
        tools: { find: async () => entry as never, run },
        roomStillTheirs: () => true,
        followUp,
        unused,
    });
    const ask = () =>
        approvals.propose({
            botId: 'b',
            roomId: '!dm:x',
            person,
            toolName: 'gmail_send',
            entry: entry as never,
            args: { to: 'a@b.c' },
            decision: decision as never,
        });
    const tap = async (option: 'approve' | 'decline', card: { id: string; revision: number }) => {
        await approvals.handleTap('b', '!dm:x', person, { ask: card.id, revision: card.revision, tap: { action: 'decide', option } } as never);
        await new Promise((r) => setTimeout(r, 20));
    };
    return { orbit, sent, run, followUp, unused, ask, tap, card: () => sent[0][ASK_KEY] as { id: string; revision: number } };
}

describe('an App’s card from the loop', () => {
    it('says nothing was done yet, and the same call asked again while it waits makes no second card', async () => {
        const s = server();
        const first = await s.ask();
        const again = await s.ask();
        for (const asked of [first, again]) {
            expect(asked.kind).toBe('waiting');
            expect(appCallEnd([(asked as { result: unknown }).result])).toBe('asked');
            expect(JSON.stringify(asked)).toMatch(/[Nn]othing was done/);
        }
        expect(s.sent).toHaveLength(1);
        expect(s.run).not.toHaveBeenCalled();
    });

    it('tells the outcome after a yes', async () => {
        const s = server();
        await s.ask();
        await s.tap('approve', s.card());
        expect(s.run).toHaveBeenCalledOnce();
        expect(s.followUp).toHaveBeenCalledWith(expect.objectContaining({ roomId: '!dm:x', title: expect.any(String), state: 'done' }));
        expect(s.unused).not.toHaveBeenCalled();
    });

    it('tells that a no ran nothing', async () => {
        const s = server();
        await s.ask();
        await s.tap('decline', s.card());
        expect(s.run).not.toHaveBeenCalled();
        expect(s.unused).toHaveBeenCalledWith({ botId: 'b', roomId: '!dm:x', title: expect.any(String) });
    });

    it('runs nothing and tells nothing while nobody taps', async () => {
        const s = server();
        await s.ask();
        await new Promise((r) => setTimeout(r, 20));
        expect([s.run.mock.calls.length, s.followUp.mock.calls.length, s.unused.mock.calls.length]).toEqual([0, 0, 0]);
    });

    it('takes a tap after a restart and tells how it ended', async () => {
        const before = server();
        await before.ask();
        const after = server(before.orbit);
        await after.tap('approve', before.card());
        expect(after.run).toHaveBeenCalledOnce();
        expect(after.followUp).toHaveBeenCalledWith(expect.objectContaining({ roomId: '!dm:x', state: 'done' }));
    });

    it('reads how a call ended for the record', () => {
        expect(appCallEnd([{ error: 'MCP tool error: timed out' }])).toBe('unknown');
        expect(appCallEnd([{ outcome: 'uncertain' }])).toBe('unknown');
        expect(appCallEnd([{ error: 'no', outcome: 'not_sent' }])).toBe('not_sent');
        expect(appCallEnd([[{ type: 'text', text: 'ok' }]])).toBe('done');
    });
});
