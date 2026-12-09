/**
 * The GitHub card for a Brick's owner (permission card, mock approved 7 Dec 2026): Orbit's GitHub link says why GitHub said no in the
 * tool result's `_meta`; the bot server takes the card out of what the model reads and sends it to the owner alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...args: unknown[]) => post(...args), isCancel: () => false } }));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { MCPConnector } from '../mcp/MCPConnector';
import { GITHUB_ACCESS_KEY, gitHubAccessContent, readGitHubAccess, takeGitHubAccess } from '../mcp/GitHubAccessCard';

const CARD = { repo: 'BAWES-Universe/universe-ux', account: 'BAWES-Universe', accountType: 'Organization', case: 'not_let_in', yours: false, partly: true };
const refused = {
    isError: true,
    content: [{ type: 'text', text: 'GitHub said no to committing files (403). Universe is not let into BAWES-Universe/universe-ux yet.' }],
    _meta: { 'universe/github_access': CARD },
};

describe('the card as Orbit sends it', () => {
    it('is read only when every field is one', () => {
        expect(readGitHubAccess(CARD)).toEqual(CARD);
        expect(readGitHubAccess({ ...CARD, case: 'read_only', partly: 'yes' })).toEqual({ ...CARD, case: 'read_only', partly: false });
        for (const bad of [null, 'x', [], { ...CARD, repo: 'no-slash' }, { ...CARD, repo: 'a/b/c' }, { ...CARD, case: 'merge' }, { ...CARD, account: 'someone-else' }]) {
            expect(readGitHubAccess(bad)).toBeNull();
        }
    });

    it('is taken out of the round’s results, so the model reads only the words; the newest card of the round is the one shown', () => {
        const first = { result: { error: 'a', githubAccess: CARD } };
        const second = { result: { error: 'b', githubAccess: { ...CARD, case: 'read_only' } } };
        const other = { result: [{ type: 'text', text: 'ok' }] };
        expect(takeGitHubAccess([first, other, second], true)).toMatchObject({ case: 'read_only' });
        expect(first.result).toEqual({ error: 'a' });
        expect(second.result).toEqual({ error: 'b' });
        // Someone other than the owner asked: no card, and the field is still taken out
        const third = { result: { error: 'c', githubAccess: CARD } };
        expect(takeGitHubAccess([third], false)).toBeUndefined();
        expect(third.result).toEqual({ error: 'c' });
    });

    it('in a direct message is a notice with plain words for other chat apps and the field for the game', () => {
        const notice = gitHubAccessContent(readGitHubAccess(CARD)!, 'Builder Brick');
        expect(notice).toEqual({ msgtype: 'm.notice', body: "Universe isn't let into universe-ux on GitHub yet.", [GITHUB_ACCESS_KEY]: CARD });
        expect(gitHubAccessContent(readGitHubAccess({ ...CARD, case: 'read_only' })!, 'Builder Brick').body).toBe("Builder Brick can read universe-ux but can't change it for you on GitHub.");
    });
});

describe('a tool answer that carries the card', () => {
    beforeEach(() => {
        post.mockReset();
        process.env.BOT_SERVICE_TOKEN = 'service';
    });

    const viaOrbit = (result: unknown, id: number | string) => ({ data: { status: 200, contentType: 'application/json', sessionId: 's', body: JSON.stringify({ jsonrpc: '2.0', id, result }) }, headers: {}, status: 200 });

    it('keeps it beside the error only when it came through Orbit’s own link', async () => {
        post.mockResolvedValueOnce(viaOrbit({}, 'init')).mockResolvedValueOnce(viaOrbit(undefined, null)).mockResolvedValueOnce(viaOrbit(refused, 1));
        const link = { orbitUrl: 'https://orbit.test', botId: 'b1', serverId: 'gh', callId: 'c1', forOwner: true };
        const result = await MCPConnector.executeToolCall('gh', 'https://orbit.test/gh', 'github_write_files', {}, 'none', undefined, undefined, 'p1', undefined, undefined, link);
        expect(result).toMatchObject({ outcome: 'failed', githubAccess: CARD });
        expect(String((result as { error: string }).error)).toContain('Universe is not let into');
    });

    it('never reads one from any other server', async () => {
        const answer = (value: unknown) => ({ data: { jsonrpc: '2.0', id: 1, result: value }, headers: {}, status: 200 });
        post.mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer(refused));
        const result = await MCPConnector.executeToolCall('x', 'https://elsewhere.test/mcp', 'github_write_files', {}, 'none', undefined, undefined, 'p1');
        expect(result).toEqual({ error: expect.any(String), outcome: 'failed' });
    });
});
