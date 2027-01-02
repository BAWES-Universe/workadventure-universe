/**
 * The GitHub card for a Brick's owner (permission card, mock approved 7 Dec 2026): Orbit's GitHub link says why GitHub said no in the
 * tool result's `_meta`; the bot server takes the card out of what the model reads and sends it to the owner alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...args: unknown[]) => post(...args), isCancel: () => false } }));
vi.mock('../mcp/outboundGuard', () => ({ checkOutboundUrl: async () => ({ allowed: true }), guardedLookup: vi.fn() }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { AIService } from '../ai/AIService';
import { MCPConnector } from '../mcp/MCPConnector';
import { callsGitHub, GITHUB_ACCESS_KEY, gitHubAccessContent, pluckGitHubAccess, readGitHubAccess, takeGitHubAccess } from '../mcp/GitHubAccessCard';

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

    it('is taken out of an App batch answer under `done` (one answer or one per call), keeping its error and outcome', () => {
        const one = { result: { error: 'Batch failed', outcome: 'failed', done: { error: 'GitHub said no', githubAccess: CARD } } };
        expect(takeGitHubAccess([one], true)).toEqual(CARD);
        expect(one.result).toEqual({ error: 'Batch failed', outcome: 'failed', done: { error: 'GitHub said no' } });
        const many = { error: 'Batch failed', outcome: 'failed', done: [{ ok: 1 }, { error: 'a', githubAccess: CARD }, { error: 'b', githubAccess: { ...CARD, case: 'read_only' } }] };
        expect(pluckGitHubAccess(many)).toMatchObject({ case: 'read_only' });
        expect(many).toEqual({ error: 'Batch failed', outcome: 'failed', done: [{ ok: 1 }, { error: 'a' }, { error: 'b' }] });
        // Not a card at all: taken out all the same, so the model never reads it
        const bad = { done: { githubAccess: { repo: 'x' } } };
        expect(pluckGitHubAccess(bad)).toBeUndefined();
        expect(bad).toEqual({ done: {} });
        for (const plain of [null, 'text', [{ type: 'text', text: 'ok' }], { done: 'x' }]) expect(pluckGitHubAccess(plain)).toBeUndefined();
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

    it('says the card is for a refused Make my own copy, so the game offers no key for it (a key for one repository never makes a copy)', async () => {
        // Each on a Brick of its own, so neither finds a session the other opened
        const link = { orbitUrl: 'https://orbit.test', botId: 'b-fork', serverId: 'gh', callId: 'c1', forOwner: true };
        post.mockResolvedValueOnce(viaOrbit({}, 'init')).mockResolvedValueOnce(viaOrbit(undefined, null)).mockResolvedValueOnce(viaOrbit(refused, 1));
        const fork = await MCPConnector.executeToolCall('gh', 'https://orbit.test/gh', 'github_fork_repo', {}, 'none', undefined, undefined, 'p1', undefined, undefined, link);
        expect(fork).toMatchObject({ outcome: 'failed', githubAccess: { ...CARD, forFork: true } });
        // The same card from any other tool is as it was, and the flag survives being taken out of the round and sent on
        post.mockReset();
        post.mockResolvedValueOnce(viaOrbit({}, 'init')).mockResolvedValueOnce(viaOrbit(undefined, null)).mockResolvedValueOnce(viaOrbit(refused, 1));
        const other = await MCPConnector.executeToolCall('gh', 'https://orbit.test/gh', 'github_create_branch', {}, 'none', undefined, undefined, 'p1', undefined, undefined, { ...link, botId: 'b-other' });
        expect((other as { githubAccess: unknown }).githubAccess).toEqual(CARD);
        expect(takeGitHubAccess([{ result: fork }], true)).toEqual({ ...CARD, forFork: true });
        expect(gitHubAccessContent(readGitHubAccess({ ...CARD, forFork: true })!, 'Builder Brick')[GITHUB_ACCESS_KEY]).toEqual({ ...CARD, forFork: true });
    });

    it('never reads one from any other server', async () => {
        const answer = (value: unknown) => ({ data: { jsonrpc: '2.0', id: 1, result: value }, headers: {}, status: 200 });
        post.mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer(refused));
        const result = await MCPConnector.executeToolCall('x', 'https://elsewhere.test/mcp', 'github_write_files', {}, 'none', undefined, undefined, 'p1');
        expect(result).toEqual({ error: expect.any(String), outcome: 'failed' });
    });
});

describe('a round of calls that asked GitHub (a retry clears an older card only after one)', () => {
    it('counts Universe\'s own GitHub tools and an App batch with a GitHub action, nothing else', () => {
        expect(callsGitHub([{ name: 'github_write_files', arguments: '{}' }])).toBe(true);
        expect(callsGitHub([{ name: 'read_web_page', arguments: '{}' }, { name: 'GitHub_List_Files', arguments: '' }])).toBe(true);
        expect(callsGitHub([{ name: 'read_web_page', arguments: '{"url":"https://github.com"}' }, { name: 'generate_music', arguments: '{}' }])).toBe(false);
        const batch = (slug: string) => ({ name: 'COMPOSIO_MULTI_EXECUTE_TOOL', arguments: JSON.stringify({ tools: [{ tool_slug: slug, arguments: {} }] }) });
        expect(callsGitHub([batch('GITHUB_CREATE_AN_ISSUE')])).toBe(true);
        expect(callsGitHub([batch('GMAIL_SEND_EMAIL')])).toBe(false);
        expect(callsGitHub([{ name: 'COMPOSIO_MULTI_EXECUTE_TOOL', arguments: 'not json' }])).toBe(false);
        expect(callsGitHub([])).toBe(false);
    });
});

describe('on a map Brick with shared Apps under one tool name', () => {
    const app = (connectionId: string) => ({ serverId: `grant-${connectionId}`, serverUrl: '', authType: 'oauth', connectionId, sharedByOwner: true });
    const map = new Map([['github_read_file', { ...app('theirs'), otherApps: [app('mine')] }]]);
    // The asker is the owner of "mine" alone
    const appUse = vi.fn(async (_bot: string, serverId: string) => (serverId === 'grant-mine' ? { allowed: true } : { allowed: false, reason: 'not_owner' }));
    const drop = async (ranOn: string | undefined) => {
        const result = { error: 'GitHub said no', githubAccess: { ...CARD } };
        const self = { appUse, chatCallFor: () => ({ person: { identifier: 'uuid-sara' } }) };
        await (AIService.prototype as any).dropOthersGitHubAccess.call(self, [{ name: 'github_read_file', result, ...(ranOn ? { ranOn } : {}) }], map, 'b1', 1, undefined, undefined, undefined);
        return 'githubAccess' in result;
    };

    it('judges the card by the App that ran the call, not the first one listed', async () => {
        expect(await drop('mine')).toBe(true);
        expect(await drop('theirs')).toBe(false);
    });

    it('takes it out when which App ran is not known and any of them would refuse', async () => {
        expect(await drop(undefined)).toBe(false);
    });
});
