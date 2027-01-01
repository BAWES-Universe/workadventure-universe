/**
 * An App with a pasted key: the key goes under the header Orbit names, a list that opens without a key does not end a
 * refusal met on a real call, and a call that works is what tells Orbit the key is good.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import { MCPConnector } from '../MCPConnector';
import { toolIssueNote } from '../ToolSignIn';
import { toolSignInCard } from '../ToolSignInCard';

vi.mock('../../ai/encryption', () => ({ decryptApiKey: (val: string | null | undefined) => val || null }));
vi.mock('dns/promises', () => ({ lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), isCancel: vi.fn(), isAxiosError: vi.fn() } }));
const http = vi.mocked(axios, true);
http.isAxiosError.mockImplementation((err: unknown) => (err as { isAxiosError?: boolean })?.isAxiosError === true);

const ORBIT = 'https://orbit.test';
const orbit = { adminApiUrl: ORBIT, adminApiToken: 'admin' };
const base = { id: 'srv-1', botId: 'bot-1', name: 'Stitch', serverUrl: 'https://stitch.googleapis.com/mcp', authType: 'api-key', enabled: true };
const listed = { data: { jsonrpc: '2.0', id: '1', result: { tools: [{ name: 'list_projects', description: 'x', inputSchema: { type: 'object', properties: {} } }] } } };
const refused = () => Object.assign(new Error('HTTP 401'), { isAxiosError: true, response: { status: 401, data: 'nope' } });

let servers: Array<Record<string, any>>;
let reports: Array<Record<string, unknown>>;
let sentHeaders: Array<Record<string, string>>;
let callRefused: boolean;

beforeEach(() => {
    vi.clearAllMocks();
    MCPConnector.clearCache();
    servers = [{ ...base, authConfig: 'key-1' }];
    reports = [];
    sentHeaders = [];
    callRefused = true;
    http.get.mockImplementation(async (url: string) => (url.endsWith('/mcp-servers') ? { data: structuredClone(servers) } : { data: { tools: [] } }));
    http.put.mockImplementation(async (url: string, body: any) => {
        if (!url.endsWith('/sign-in')) return { data: { added: [], changed: [], removed: [] } };
        reports.push(body);
        for (const held of servers) {
            if (body.state === 'ok') {
                delete held.signInLostAt;
                delete held.signInLostOnCall;
            } else if (body.state === 'expired') {
                held.signInLostAt = body.at;
                if (body.onCall) held.signInLostOnCall = true;
            }
        }
        return { data: { changed: true } };
    });
    // Stitch: the list opens with no key at all, a call does not
    http.post.mockImplementation(async (_url: string, body: any, config: any) => {
        sentHeaders.push(config.headers);
        if (body.method === 'initialize') return { data: { jsonrpc: '2.0', id: 'init', result: {} }, headers: {} };
        if (body.method === 'tools/list') return listed;
        if (callRefused) throw refused();
        return { data: { jsonrpc: '2.0', id: '2', result: { content: [{ type: 'text', text: 'ok' }] } } };
    });
});

afterEach(() => {
    vi.useRealTimers();
    MCPConnector.clearCache();
});

const discover = () => MCPConnector.discoverToolsWithMapping('bot-1', ORBIT, 'admin', 'svc');
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
// Only a Test that accepted the key clears Orbit's refusal for these credentials.
const testAccepted = async () => {
    delete servers[0].signInLostAt;
    delete servers[0].signInLostOnCall;
    servers[0].lastTestResult = { success: true, check: 'accepted' };
    return discover();
};
const lastHeaders = () => sentHeaders[sentHeaders.length - 1];

async function callOnce() {
    const { toolServerMap } = await discover();
    const entry = toolServerMap.get('list_projects')!;
    const result = await MCPConnector.executeToolCall(entry.serverId, entry.serverUrl, 'list_projects', {}, entry.authType, entry.authConfig, entry.headers, 'u1', undefined, undefined, undefined, entry.keyHeader);
    return { entry, result };
}

describe('the header a key goes under', () => {
    it("is Google's own for Google's APIs, without the other one", async () => {
        await discover();
        expect(lastHeaders()['X-Goog-Api-Key']).toBe('key-1');
        expect(lastHeaders()['X-API-Key']).toBeUndefined();
    });

    it('is the one Orbit names, on the list and on the call', async () => {
        servers = [{ ...base, serverUrl: 'https://tools.example/mcp', authConfig: 'key-1', keyHeader: 'X-Token' }];
        callRefused = false;
        await callOnce();
        for (const headers of sentHeaders) expect(headers['X-Token']).toBe('key-1');
    });

    it('is X-API-Key anywhere else, and an extra header of the same name is sent instead', async () => {
        servers = [{ ...base, serverUrl: 'https://tools.example/mcp', authConfig: 'key-1' }];
        await discover();
        expect(lastHeaders()['X-API-Key']).toBe('key-1');
        MCPConnector.clearCache();
        servers = [{ ...base, serverUrl: 'https://tools.example/mcp', authConfig: 'key-1', headers: { 'x-api-key': 'mine' } }];
        await discover();
        expect(lastHeaders()['x-api-key']).toBe('mine');
        expect(lastHeaders()['X-API-Key']).toBeUndefined();
    });
});

describe('a key refused on a real call', () => {
    async function refuse() {
        const { entry, result } = await callOnce();
        MCPConnector.noteRefused(entry, orbit, 401);
        await flush();
        return result;
    }

    it('says the key was refused, and tells Orbit it was on a call', async () => {
        const result = await refuse();
        expect(result).toMatchObject({ error: 'Key refused. Nothing ran', outcome: 'failed' });
        expect(result.hint).toContain('replace it');
        expect(reports).toEqual([expect.objectContaining({ state: 'expired', onCall: true, status: 401 })]);
    });

    it('stays refused after the wait, though the list still opens', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        await refuse();
        vi.setSystemTime(Date.now() + 31 * 60_000);
        const { tools, issues } = await discover();
        await flush();
        expect(tools).toEqual([]);
        expect(issues[0]).toMatchObject({ state: 'expired', kind: 'key' });
        expect(reports).toHaveLength(1);
        expect(toolIssueNote(issues)).toContain('Stitch: it refused your key');
        expect(toolIssueNote(issues)).not.toContain('sign-in');
    });

    it('stays refused on a bot server that only has Orbit’s word for it', async () => {
        servers = [{ ...base, authConfig: 'key-1', signInLostAt: new Date().toISOString(), signInLostOnCall: true }];
        expect((await discover()).tools).toEqual([]);
        await MCPConnector.refreshServerTools('bot-1', 'srv-1', ORBIT, 'admin');
        await flush();
        expect(reports).toEqual([]);
        expect((await discover()).tools).toEqual([]);
    });

    it.each([true, false])('waits for an accepted Test even after a restart and the usual wait (on call: %s)', async (onCall) => {
        servers = [{ ...base, authConfig: 'key-1', signInLostAt: new Date(Date.now() - 31 * 60_000).toISOString(), signInLostOnCall: onCall }];
        expect((await discover()).tools).toEqual([]);
        expect(http.post).not.toHaveBeenCalled();
        servers[0].lastTestResult = { success: true, check: 'unchecked' };
        await MCPConnector.refreshServerTools('bot-1', 'srv-1', ORBIT, 'admin');
        expect((await discover()).tools).toEqual([]);
        expect(reports).toEqual([]);
        const { tools, issues } = await testAccepted();
        expect(tools).toHaveLength(1);
        expect(issues).toEqual([]);
        callRefused = false;
        const { entry } = await callOnce();
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports).toContainEqual(expect.objectContaining({ state: 'ok', used: true }));
        expect(servers[0].signInLostAt).toBeUndefined();
    });

    it('holds again when the first call after an accepted Test is refused, a respawn included', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        servers = [{ ...base, authConfig: 'key-1', signInLostAt: new Date(Date.now() - 31 * 60_000).toISOString(), signInLostOnCall: true }];
        expect((await discover()).tools).toEqual([]);
        expect((await testAccepted()).tools).toHaveLength(1);
        const { entry } = await callOnce();
        MCPConnector.noteRefused(entry, orbit, 401);
        await flush();
        vi.setSystemTime(Date.now() + 31 * 60_000);
        expect((await discover()).tools).toEqual([]);
        MCPConnector.clearCache('bot-1');
        expect((await discover()).tools).toEqual([]);
    });

    it('stays when a call that began before it answers afterwards', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { entry } = await callOnce();
        const began = new Date().toISOString();
        vi.setSystemTime(Date.now() + 1_000);
        MCPConnector.noteRefused(entry, orbit, 401);
        MCPConnector.noteWorked(entry, orbit, began);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['expired']);
        expect((await discover()).tools).toEqual([]);
    });

    it('retries a missed refusal report and ignores a normal success until an accepted Test', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { entry } = await callOnce();
        http.put.mockRejectedValueOnce(new Error('down'));
        MCPConnector.noteRefused(entry, orbit, 401);
        await flush();
        vi.setSystemTime(Date.now() + 1_000);
        const began = new Date().toISOString();
        vi.setSystemTime(Date.now() + 31 * 60_000);
        await discover();
        await flush();
        MCPConnector.noteWorked(entry, orbit, began);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['expired']);
        expect((await discover()).tools).toEqual([]);
        const checked = await testAccepted();
        MCPConnector.noteWorked(checked.toolServerMap.get('list_projects')!, orbit);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['expired', 'ok']);
    });

    it('survives an ordinary success and a respawn, then stays clear after an accepted Test even if the next report is lost', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        await refuse();
        vi.setSystemTime(Date.now() + 1_000);
        MCPConnector.clearCache('bot-1');
        MCPConnector.noteWorked({ botId: 'bot-1', serverId: 'srv-1', serverName: 'Stitch', serverUrl: base.serverUrl, authType: 'api-key', authConfig: 'key-1' }, orbit);
        await flush();
        expect((await discover()).tools).toEqual([]);
        expect((await testAccepted()).tools).toHaveLength(1);
        http.put.mockRejectedValue(new Error('down'));
        const entry = { botId: 'bot-1', serverId: 'srv-1', serverName: 'Stitch', serverUrl: base.serverUrl, authType: 'api-key', authConfig: 'key-1' };
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect((await discover()).tools).toHaveLength(1);
        MCPConnector.clearCache('bot-1');
        expect((await discover()).tools).toHaveLength(1);
    });

    it('of a replaced key does not come back over the new one after a respawn', async () => {
        await refuse();
        servers = servers.map((server) => ({ ...server, authConfig: 'key-2' }));
        http.put.mockImplementation(async () => ({ data: { changed: false } }));
        await discover();
        MCPConnector.clearCache('bot-1');
        expect((await discover()).tools).toHaveLength(1);
    });

    it('is over with a new key', async () => {
        await refuse();
        servers = servers.map((server) => ({ ...server, authConfig: 'key-2' }));
        expect((await discover()).tools).toHaveLength(1);
    });

    it('is over when Orbit clears its mark, after a Test that got the key accepted', async () => {
        await refuse();
        delete servers[0].signInLostAt;
        delete servers[0].signInLostOnCall;
        expect((await discover()).tools).toHaveLength(1);
    });
});

describe('a call that works', () => {
    it('is told to Orbit once, not at every call', async () => {
        callRefused = false;
        const { entry } = await callOnce();
        MCPConnector.noteWorked(entry, orbit);
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports).toEqual([expect.objectContaining({ state: 'ok', used: true })]);
    });

    it('is told again after an hour, and at once after a refused key passes Test', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        callRefused = false;
        const { entry } = await callOnce();
        MCPConnector.noteWorked(entry, orbit);
        vi.setSystemTime(Date.now() + 61 * 60_000);
        MCPConnector.noteWorked(entry, orbit);
        MCPConnector.noteRefused(entry, orbit, 401);
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['ok', 'ok', 'expired']);
        const accepted = await testAccepted();
        MCPConnector.noteWorked(accepted.toolServerMap.get('list_projects')!, orbit);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['ok', 'ok', 'expired', 'ok']);
    });
});

describe('an extra header sent in the key’s place', () => {
    const override = () => (servers = [{ ...base, serverUrl: 'https://tools.example/mcp', authConfig: 'key-1', headers: { 'x-api-key': 'mine' } }]);

    it('shows nothing about the saved key when a call works', async () => {
        override();
        callRefused = false;
        const { entry } = await callOnce();
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports).toEqual([]);
    });

    it('says the header was refused, not the key, and offers no key to paste', async () => {
        override();
        const { entry, result } = await callOnce();
        expect(result).toMatchObject({ error: 'Extra header rejected. Nothing ran' });
        MCPConnector.noteRefused(entry, orbit, 401);
        await flush();
        const { issues } = await discover();
        expect(issues).toEqual([expect.objectContaining({ kind: 'none', header: true })]);
        expect(toolIssueNote(issues)).toContain('it refused an extra header');
        expect(toolIssueNote(issues)).not.toMatch(/your key|sign-in/);
        expect(toolSignInCard(issues)).toBeNull();
    });

    it('still ends the mark a call with that header met', async () => {
        override();
        const { entry } = await callOnce();
        MCPConnector.noteRefused(entry, orbit, 401);
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports.map((report) => report.state)).toEqual(['expired', 'ok']);
    });
});

describe('a report that did not arrive', () => {
    const lost = () => http.put.mockRejectedValueOnce(new Error('ECONNRESET'));

    it('is sent again by itself, with no further call', async () => {
        callRefused = false;
        const { entry } = await callOnce();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        lost();
        MCPConnector.noteWorked(entry, orbit);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(reports).toEqual([expect.objectContaining({ state: 'ok', used: true })]);
    });

    it('is still sent after the Brick respawns', async () => {
        callRefused = false;
        const { entry } = await callOnce();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        lost();
        MCPConnector.noteWorked(entry, orbit);
        await vi.advanceTimersByTimeAsync(0);
        MCPConnector.clearCache('bot-1');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(reports).toEqual([expect.objectContaining({ state: 'ok', used: true })]);
    });

    it('is dropped once a call has been refused since', async () => {
        callRefused = false;
        const { entry } = await callOnce();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        lost();
        MCPConnector.noteWorked(entry, orbit);
        await vi.advanceTimersByTimeAsync(0);
        vi.setSystemTime(Date.now() + 1_000);
        MCPConnector.noteRefused(entry, orbit, 401);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(reports.map((report) => report.state)).toEqual(['expired']);
    });
});

describe('a key replaced while things were on their way', () => {
    it('ignores what a call made with the old key comes back with', async () => {
        const { entry } = await callOnce();
        servers = [{ ...base, authConfig: 'key-2' }];
        await discover();
        MCPConnector.noteRefused(entry, orbit, 401);
        MCPConnector.noteWorked(entry, orbit);
        await flush();
        expect(reports).toEqual([]);
        expect((await discover()).tools).toHaveLength(1);
    });

    it('tells Orbit the time the call began, not the time it answered', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { entry } = await callOnce();
        const began = new Date().toISOString();
        vi.setSystemTime(Date.now() + 90_000);
        MCPConnector.noteRefused(entry, orbit, 401, began);
        await flush();
        expect(reports).toEqual([expect.objectContaining({ state: 'expired', at: began })]);
    });

    it('does not hold the new key by the mark Orbit still has for the old one', async () => {
        callRefused = true;
        const { entry } = await callOnce();
        MCPConnector.noteRefused(entry, orbit, 401);
        await flush();
        // The new key arrives while Orbit's list still carries the old mark
        servers = servers.map((server) => ({ ...server, authConfig: 'key-2' }));
        const markedAt = servers[0].signInLostAt;
        http.put.mockImplementation(async () => ({ data: { changed: false } }));
        await discover();
        expect(servers[0].signInLostAt).toBe(markedAt);
        expect((await discover()).tools).toHaveLength(1);
    });
});

describe('an App you sign in to', () => {
    it('is tried again by its list after the wait: Orbit renews its token', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        servers = [{ ...base, authType: 'oauth', authConfig: JSON.stringify({ accessToken: 'token-1' }) }];
        const { toolServerMap } = await discover();
        MCPConnector.noteRefused(toolServerMap.get('list_projects')!, orbit, 401);
        await flush();
        vi.setSystemTime(Date.now() + 31 * 60_000);
        expect((await discover()).tools).toHaveLength(1);
    });
});
