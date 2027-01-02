/**
 * Orbit refuses a call itself at the last step before a send (the OK ended meanwhile) and marks its link answer `notSent` beside what
 * the link "sent". The call is then recorded as not sent, never as "couldn't confirm". Only that field, on Orbit's own link route, is read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...args: unknown[]) => post(...args), isCancel: () => false, isAxiosError: () => false } }));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { MCPConnector } from '../mcp/MCPConnector';
import { outcomeOf } from '../mcp/ApprovalCard';
import { batchOutcomes, toolErrorMayHaveRun } from '../mcp/AppActions';

const WORDS = 'Nothing was sent: the OK the person gave has ended. Ask them again.';
const refusal = { isError: true, content: [{ type: 'text', text: WORDS }] };
const viaOrbit = (result: unknown, id: number | string | null, beside: Record<string, unknown> = {}) => ({
    data: { status: 200, contentType: 'application/json', sessionId: 's', body: JSON.stringify({ jsonrpc: '2.0', id, result }), ...beside },
    headers: {},
    status: 200,
});

let bots = 0;
/** One tools/call through Orbit's link route, on a Brick of its own so no session is shared. */
async function call(answer: unknown) {
    bots += 1;
    post.mockReset();
    post.mockResolvedValueOnce(viaOrbit({}, 'init')).mockResolvedValueOnce(viaOrbit(undefined, null)).mockResolvedValueOnce(answer);
    return MCPConnector.executeToolCall('app', 'https://orbit.test/app', 'RUN_MANY', {}, 'none', undefined, undefined, 'p1', undefined, undefined, { orbitUrl: 'https://orbit.test', botId: `b-${bots}`, serverId: 'app', callId: 'c1', forOwner: true });
}

describe('a call Orbit refused without sending it', () => {
    beforeEach(() => {
        process.env.BOT_SERVICE_TOKEN = 'service';
    });

    it('reads as not sent, for a card and for every action of a batch', async () => {
        const result = await call(viaOrbit(refusal, '2', { notSent: true }));
        expect(result).toEqual({ error: `Tool error: ${WORDS}`, outcome: 'not_sent' });
        expect(outcomeOf(result)).toBe('notSent');
        expect(toolErrorMayHaveRun(result)).toBe(false);
        expect(batchOutcomes(result, ['A_ONE', 'A_TWO'], outcomeOf(result))).toEqual(['notSent', 'notSent']);
    });

    it('from an Orbit that does not mark it, reads as before', async () => {
        const result = await call(viaOrbit(refusal, '2'));
        expect(result).toEqual({ error: `Tool error: ${WORDS}`, outcome: 'failed' });
        expect(toolErrorMayHaveRun(result)).toBe(true);
    });

    it('cannot be claimed by anything the App answers', async () => {
        const result = await call(viaOrbit({ ...refusal, notSent: true, _meta: { notSent: true }, structuredContent: { notSent: true } }, '2'));
        expect(result).toMatchObject({ outcome: 'failed' });
    });

    it('is not read from any other server', async () => {
        post.mockReset();
        const answer = (result: unknown) => ({ data: { jsonrpc: '2.0', id: 1, result, notSent: true }, notSent: true, headers: {}, status: 200 });
        post.mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer(refusal));
        const result = await MCPConnector.executeToolCall('own', 'https://own.test/mcp', 'send', {}, 'none', undefined, undefined, 'p1');
        expect(result).toMatchObject({ outcome: 'failed' });
    });
});
