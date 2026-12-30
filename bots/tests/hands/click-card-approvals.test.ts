/** The real approvals, joined to the Brick's waiting questions as server/index does it, over a pretend Orbit and chat. */
import { describe, expect, it, vi } from 'vitest';
import { ASK_KEY } from '../../mcp/ApprovalCard';
import { handsClickEntry, HandsClicks, handsClickVerdict, isHandsClick } from '../../mcp/HandsClickCard';
import { ToolApprovals } from '../../mcp/ToolApprovals';
import type { HeldClick } from '../../ai/hands/types';

const click: HeldClick = { kind: 'pay', what: 'Pay now', where: 'https://shop.test/cart' };
const person = { uuid: 'u', matrixUserId: '@u:x', isGuest: false };
const place = { botId: 'b', roomId: '!dm:x', person };
const sleep = () => new Promise((r) => setTimeout(r, 10));

function real() {
    const actions = new Map<string, Record<string, unknown> & { revision: number }>();
    const put = (id: string, change: object) => {
        const next = { ...actions.get(id)!, ...change, revision: actions.get(id)!.revision + 1 };
        actions.set(id, next);
        return next;
    };
    const orbit = {
        cardSettings: async () => ({ cardWaitMinutes: 10 }),
        findGrant: async () => null,
        create: async (_bot: string, input: object) => {
            const id = `act_${actions.size + 1}`;
            const action = { id, botId: 'b', status: 'waiting', revision: 1, reviewExpiresAt: '2030-01-01T00:00:00.000Z', ...input };
            actions.set(id, action);
            return action;
        },
        decide: async (_bot: string, id: string, input: { decision: string }) => {
            const no = input.decision === 'decline';
            return { outcome: 'decided', action: put(id, { status: no ? 'closed' : 'approved', closedReason: no ? 'declined' : null }), grantId: null };
        },
        cancel: async (_bot: string, id: string) => ({ outcome: 'changed', action: put(id, { status: 'closed', closedReason: 'cancelled' }) }),
        claim: async (_bot: string, id: string) => ({ claimed: true, action: put(id, { status: 'running' }), attemptId: 'att' }),
        finish: async (_bot: string, id: string, input: { outcome: string }) => put(id, { status: input.outcome === 'succeeded' ? 'done' : 'failed' }),
    };
    const sent: Record<string, any>[] = [];
    const followUp = vi.fn(async () => {});
    let theirs = true;
    let clicks: HandsClicks | undefined;
    const approvals = new ToolApprovals({
        orbit: orbit as never,
        cards: {
            send: async (_bot, _room, content) => {
                sent.push(content);
                return `event-${sent.length}`;
            },
            say: async () => {},
        },
        gate: { decide: async () => handsClickVerdict() } as never,
        tools: {
            find: async () => handsClickEntry('b'),
            run: async (_bot, entry, toolName, args) =>
                isHandsClick(toolName, entry.serverId) && clicks!.answer(args, true) ? { success: true } : { error: 'closed' },
        },
        declined: (toolName, serverId, args) => void (isHandsClick(toolName, serverId) && clicks!.answer(args, false)),
        roomStillTheirs: () => theirs,
        followUp,
    });
    clicks = new HandsClicks(() => approvals);
    const tap = async (option: 'approve' | 'decline') => {
        await sleep();
        const card = sent[0][ASK_KEY];
        await approvals.handleTap('b', '!dm:x', person, { ask: card.id, revision: card.revision, tap: { action: 'decide', option } } as never);
    };
    return { clicks, sent, followUp, actions, tap, leave: () => (theirs = false) };
}

describe('the card with the real approvals', () => {
    it('a yes answers the loop, is recorded as done, and nothing else is said', async () => {
        const r = real();
        const answer = r.clicks.approve(place, click, new AbortController().signal);
        await r.tap('approve');
        expect(await answer).toBe(true);
        await sleep();
        expect(r.actions.get('act_1')!.status).toBe('done');
        expect(r.followUp).not.toHaveBeenCalled();
    });

    it('a no answers the loop at once', async () => {
        const r = real();
        const answer = r.clicks.approve(place, click, new AbortController().signal);
        await r.tap('decline');
        expect(await answer).toBe(false);
    });

    it('closes the card when the question is over', async () => {
        const r = real();
        const over = new AbortController();
        const answer = r.clicks.approve(place, click, over.signal);
        await sleep();
        over.abort();
        await answer;
        await sleep();
        expect(r.actions.get('act_1')).toMatchObject({ status: 'closed', closedReason: 'cancelled' });
    });

    it('shows nothing when the chat is no longer only theirs', async () => {
        const r = real();
        r.leave();
        expect(await r.clicks.approve(place, click, new AbortController().signal)).toBeNull();
        expect(r.sent).toHaveLength(0);
    });
});
