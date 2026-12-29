/**
 * The check right before an App on a connection is used (game #2001, Orbit `/use`): the bot server sends the call's id on
 * every lent or team use and the tool's heading on every lent one, asks again for every call, and never runs a use Orbit
 * did not allow (`incomplete` included). The person is never refused: the bot is told to carry on without the App.
 */
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService, SETTLE_RETRY_MS } from '../ai/AIService';
import { appNotUsedLine, appRouteLine, appRouteWords, askOrbitAboutAppUse, orbitBase, orbitHeadingOf, settleWithOrbit, useBody, type AppRouteChoice, type AppUseCheck, type AppUseSettle } from '../mcp/AppUse';
import { APP_BATCH_TOOL } from '../mcp/AppActions';
import { MCPConnector } from '../mcp/MCPConnector';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

const SIDE = { adminApiUrl: 'https://orbit.example', serviceToken: 'svc' };

describe('what Orbit is sent', () => {
    it('names the four headings the way Orbit does', () => {
        expect(orbitHeadingOf('looksUp')).toBe('lookUp');
        expect(orbitHeadingOf('makesNew')).toBe('make');
        expect(orbitHeadingOf('changesThings')).toBe('change');
        expect(orbitHeadingOf('deletesOrSends')).toBe('deleteSend');
        expect(orbitHeadingOf(undefined)).toBeUndefined();
    });

    it('sends the call id and the heading, and only what it has', () => {
        expect(useBody({ callId: 'c1', taskKey: 'run:r1' })).toEqual({ callId: 'c1', taskKey: 'run:r1' });
        expect(useBody({ callId: 'c1', heading: 'makesNew', requesterKey: 'u-1' })).toEqual({ callId: 'c1', heading: 'make', requesterKey: 'u-1' });
        expect(useBody({ callId: 'c1' })).toEqual({ callId: 'c1' });
        expect(useBody({ callId: 'c1', forOwner: true })).toEqual({ callId: 'c1', forOwner: true });
    });
});

describe('the address the service token is sent to', () => {
    it('is https only, with no user info, query or fragment, and no trailing slash', () => {
        expect(orbitBase('https://orbit.example')).toBe('https://orbit.example');
        expect(orbitBase('HTTPS://orbit.example///')).toBe('https://orbit.example');
        expect(orbitBase('https://orbit.example:8443/base/')).toBe('https://orbit.example:8443/base');
        for (const address of ['http://orbit.example', 'HTTP://orbit.example', 'http://127.0.0.1:3000', 'ftp://orbit.example', '//orbit.example', 'orbit.example', '', 'https://user:pass@orbit.example', 'https://token@orbit.example', 'https://orbit.example?x=1', 'https://orbit.example/#top', 'https://orbit.example?']) {
            expect(orbitBase(address), address).toBeUndefined();
        }
    });
});

describe('asking Orbit', () => {
    it('posts to the App\'s use route with the service token', async () => {
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { allowed: true, viaConnection: true } });
        const answer = await askOrbitAboutAppUse(() => SIDE)('bot 1', 'srv/1', { callId: 'c9', heading: 'looksUp' });
        expect(answer).toEqual({ allowed: true });
        expect(post.mock.calls[0][0]).toBe('https://orbit.example/api/bots/bot%201/mcp-servers/srv%2F1/use');
        expect(post.mock.calls[0][1]).toEqual({ callId: 'c9', heading: 'lookUp' });
        expect((post.mock.calls[0][2] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer svc');
        expect(post.mock.calls[0][2]?.maxRedirects).toBe(0);
    });

    it.each(['http://orbit.example', 'http://localhost:3000', 'https://token@orbit.example', 'not a URL'])('refuses %s before sending credentials', async (adminApiUrl) => {
        const post = vi.spyOn(axios, 'post');
        const side = () => ({ ...SIDE, adminApiUrl });
        expect(await askOrbitAboutAppUse(side)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'unavailable' });
        expect(await settleWithOrbit(side)('b', 's', 'c', { ownUse: true, outcome: 'ok' })).toBe(false);
        expect(await settleWithOrbit(side)('b', 's', 'c', 'failed')).toBe(false);
        expect(post).not.toHaveBeenCalled();
    });

    it.each([
        { status: 200, data: { status: 'ok' }, acknowledged: true },
        { status: 200, data: { status: 'unknown' }, acknowledged: false },
        { status: 200, data: {}, acknowledged: false },
        { status: 204, data: null, acknowledged: false },
        { status: 302, data: { status: 'ok' }, acknowledged: false },
        { status: 404, data: { error: 'Not found' }, acknowledged: false },
        { status: 409, data: { error: 'No matching open call' }, acknowledged: true },
        { status: 409, data: { error: 'This try already ended another way' }, acknowledged: false },
    ])('acknowledges an own receipt from $status $data only when Orbit confirms it', async ({ status, data, acknowledged }) => {
        const post = vi.spyOn(axios, 'post').mockResolvedValueOnce({ status, data });
        expect(await settleWithOrbit(() => SIDE)('b', 's', 'c', { ownUse: true, outcome: 'ok' })).toBe(acknowledged);
        expect(post.mock.calls[0][2]?.maxRedirects).toBe(0);
    });

    it.each(['failed', 'unknown'] as const)('acknowledges Orbit accepting an own %s receipt', async (outcome) => {
        vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { status: outcome } });
        expect(await settleWithOrbit(() => SIDE)('b', 's', 'c', { ownUse: true, outcome })).toBe(true);
    });

    it('does not accept a grant in a redirect response', async () => {
        const post = vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 307, data: { allowed: true, ownUse: true } });
        expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'unavailable' });
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('hands back each reason Orbit gives, `incomplete` too', async () => {
        for (const reason of ['gone', 'off', 'not_owner', 'not_lent', 'limit_reached', 'incomplete']) {
            vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { allowed: false, reason } });
            expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason });
        }
    });

    it('hands back `paused` when the team paused Apps, so the bot can say so kindly rather than "gone"', async () => {
        vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { allowed: false, reason: 'paused' } });
        expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'paused' });
    });

    it('distinguishes a verified missing App from an unrecognized reply', async () => {
        vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 404, data: { allowed: false, reason: 'gone' } });
        expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'gone' });
        vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { allowed: false, reason: 'something new' } });
        expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'unavailable' });
    });

    it('lets nothing through when Orbit cannot be asked', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(axios, 'post').mockRejectedValue(new Error('down'));
        expect(await askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'unavailable' });
        expect(await askOrbitAboutAppUse(() => null)('b', 's', { callId: 'c' })).toEqual({ allowed: false, reason: 'unavailable' });
    });
});

describe('what the bot is told', () => {
    it('says it in plain words, never "tool", prices or whose App it is', () => {
        for (const reason of ['gone', 'off', 'not_owner', 'not_lent', 'limit_reached', 'incomplete', 'unavailable'] as const) {
            const line = appNotUsedLine(reason);
            expect(line).toContain('App');
            expect(line).not.toMatch(/\btool\b|MCP|connector|\$/i);
        }
        expect(appNotUsedLine('paused')).toContain('paused for a while');
        expect(appNotUsedLine('paused')).toContain('Carry on without it');
        expect(appNotUsedLine('paused')).not.toMatch(/\btool\b|MCP|connector|\$|any more/i);
        expect(appNotUsedLine('limit_reached')).toContain('today');
        expect(appNotUsedLine('limit_reached')).toContain('Carry on without it');
    });
});

const LENT = new Map([['search', { serverId: 's1', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp', connectionId: 'conn-1' }]]);
const OWN = new Map([['search', { serverId: 's2', serverUrl: 'https://mcp.example', authType: 'none', fingerprint: 'fp' }]]);

function service(check?: AppUseCheck, heading: string | null = 'looksUp') {
    const ai = new AIService(null!, null!, '');
    ai['toolGate'] = { decide: async () => ({ kind: 'run', ...(heading ? { heading } : {}) }), offers: async () => true } as never;
    if (check) ai.useAppUse(check);
    return ai;
}

const signedIn = { isVoiceBot: () => false, getPersonForArtifacts: () => ({ signedIn: true, identifier: 'u-sara', name: 'Sara' }) };
const call = (ai: AIService, servers: Map<string, object> = LENT, id = 'call-7') =>
    ai['executeToolCalls']([{ id, name: 'search', arguments: '{}' }], signedIn as never, undefined, servers as never, undefined, 'room', 'b1', 7);

describe('every use of an App on a connection', () => {
    it('asks Orbit with the call id, the heading and who is asking, then runs it', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true, ownUse: true }));
        const ai = service(check);
        ai.useAppSettle(async () => true);
        const [result] = await call(ai);
        expect(result.result).toBe('done');
        expect(check).toHaveBeenCalledWith('b1', 's1', { botId: 'b1', callId: 'call-7', attemptId: expect.any(String), heading: 'looksUp', requesterKey: 'u-sara', tool: 'search', argumentNames: [] });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('asks again for each call, with its own id', async () => {
        vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true, ownUse: true }));
        const ai = service(check);
        ai.useAppSettle(async () => true);
        await call(ai, LENT, 'a');
        await call(ai, LENT, 'b');
        expect(check.mock.calls.map((c) => c[2].callId)).toEqual(['a', 'b']);
    });

    it('never runs a use Orbit did not allow, and tells the bot to carry on without it', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        for (const reason of ['limit_reached', 'not_lent', 'incomplete', 'gone'] as const) {
            const ai = service(async () => ({ allowed: false, reason }));
            ai.useAppSettle(async () => true);
            const [result] = await call(ai);
            expect(result.result.error).toContain('Carry on without it');
            expect(result.result.outcome).toBe('not_sent');
        }
        expect(execute).not.toHaveBeenCalled();
    });

    it('sends no heading when the tool has none, so Orbit answers `incomplete` and the use does not run', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const check = vi.fn<AppUseCheck>(async (_b, _s, request) => (request.heading ? { allowed: true } : { allowed: false, reason: 'incomplete' }));
        const ai = service(check, null);
        ai.useAppSettle(async () => true);
        const [result] = await call(ai);
        expect(check.mock.calls[0][2]).not.toHaveProperty('heading');
        expect(execute).not.toHaveBeenCalled();
        expect(result.result.error).toContain('App');
    });

    it('does not run an App on a connection when nothing can ask Orbit', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const [result] = await call(service());
        expect(execute).not.toHaveBeenCalled();
        expect(result.result.error).toContain("can't check that App");
    });

    it('checks an App set up on the bot itself and stops on refusal or missing access to Orbit', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: false, reason: 'gone' }));
        const ai = service(check);
        ai.useAppSettle(async () => true);
        const [result] = await call(ai, OWN);
        expect(check).toHaveBeenCalledWith('b1', 's2', expect.objectContaining({ callId: 'call-7', tool: 'search' }));
        expect(result.result.outcome).toBe('not_sent');
        expect((await call(service(), OWN))[0].result.outcome).toBe('not_sent');
        expect(execute).not.toHaveBeenCalled();
    });

    it('asks for a use a person approved on a card too, with the saved heading and the attempt id', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue('done' as never);
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true, ownUse: true }));
        const ai = service(check);
        ai.useAppSettle(async () => true);
        const entry = LENT.get('search') as never;
        expect(await ai.runApprovedTool('b1', entry, 'search', {}, 'u-sara', 60, { heading: 'deletesOrSends', callId: 'attempt-3' })).toBe('done');
        expect(check).toHaveBeenCalledWith('b1', 's1', { botId: 'b1', requesterKey: 'u-sara', heading: 'deletesOrSends', callId: 'attempt-3', attemptId: expect.any(String), tool: 'search', argumentNames: [] });
        expect(execute).toHaveBeenCalledTimes(1);
        // With no heading and call id it cannot be asked about: not run
        execute.mockClear();
        const refused = (await ai.runApprovedTool('b1', entry, 'search', {}, 'u-sara', 60)) as { error: string };
        expect(refused.error).toContain("can't check that App");
        expect(execute).not.toHaveBeenCalled();
    });
});

describe('own connection receipts', () => {
    const allowed = async () => ({ allowed: true, ownUse: true as const });

    it('checks a Brick-only App before dispatch and reports the same attempt without any argument values or results', async () => {
        const post = vi.spyOn(axios, 'post')
            .mockResolvedValueOnce({ status: 200, data: { allowed: true, viaConnection: false, ownUse: true } })
            .mockResolvedValueOnce({ status: 200, data: { status: 'ok' } });
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([{ type: 'text', text: 'private answer' }]);
        const ai = service(askOrbitAboutAppUse(() => SIDE));
        ai.useAppSettle(settleWithOrbit(() => SIDE));
        await ai.runApprovedTool('bot 1', OWN.get('search')!, 'search', { query: 'private query' }, 'u-sara', 60, { callId: 'attempt-1', heading: 'looksUp' });
        const url = 'https://orbit.example/api/bots/bot%201/mcp-servers/s2/use';
        expect(post.mock.calls.map(([path, body]) => [path, body])).toEqual([
            [url, { callId: 'attempt-1', attemptId: expect.any(String), requesterKey: 'u-sara', tool: 'search', heading: 'lookUp', argumentNames: ['query'] }],
            [url + '/settle', { callId: 'attempt-1', ownUse: true, outcome: 'ok' }],
        ]);
        expect((post.mock.calls[1][2] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer svc');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.invocationCallOrder[0]).toBeGreaterThan(post.mock.invocationCallOrder[0]);
        expect(execute.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[1]);
        expect(execute.mock.calls[0][11]).toBe(true);
    });

    it('passes the goal step id through and refuses a repeat before it can reach the App', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([]);
        const check = vi.fn<AppUseCheck>().mockResolvedValueOnce(await allowed()).mockResolvedValueOnce({ allowed: false, reason: 'already_asked', earlier: 'done' });
        const settle = vi.fn<AppUseSettle>(async () => true);
        const ai = service(check);
        ai.useAppSettle(settle);
        const step = () => ai.runApprovedTool('b1', LENT.get('search')!, 'search', {}, 'u-sara', undefined, { callId: 'run:step', heading: 'looksUp' });
        await step();
        expect(await step()).toMatchObject({ outcome: 'not_sent' });
        expect(check.mock.calls.map(([, , use]) => use.callId)).toEqual(['run:step', 'run:step']);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(settle.mock.calls).toEqual([['b1', 's1', 'run:step', { ownUse: true, outcome: 'ok' }]]);
    });

    it.each([
        { result: { error: 'refused', outcome: 'failed' }, outcome: 'failed' },
        { result: { error: 'offline', outcome: 'not_sent' }, outcome: 'failed' },
        { result: { error: 'timed out', outcome: 'uncertain' }, outcome: 'unknown' },
        { result: null, outcome: 'unknown' },
        { result: { ok: true }, outcome: 'unknown' },
    ])('reports $outcome from $result and never repeats a call', async ({ result, outcome }) => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue(result);
        const settle = vi.fn<AppUseSettle>(async () => true);
        const ai = service(allowed);
        ai.useAppSettle(settle);
        await call(ai);
        expect(settle.mock.calls).toEqual([['b1', 's1', 'call-7', { ownUse: true, outcome }]]);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('reports a thrown call once as unknown and keeps private failure details out of the reply', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockRejectedValue(new Error('private failure'));
        const settle = vi.fn<AppUseSettle>(async () => true);
        const ai = service(allowed);
        ai.useAppSettle(settle);
        const [answer] = await call(ai, OWN);
        expect(answer.result.outcome).toBe('uncertain');
        expect(JSON.stringify(answer.result)).not.toContain('private failure');
        expect(settle.mock.calls).toEqual([['b1', 's2', 'call-7', { ownUse: true, outcome: 'unknown' }]]);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('repeats only the identical receipt when its acknowledgement is lost', async () => {
        vi.useFakeTimers();
        try {
            const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([]);
            const settle = vi.fn<AppUseSettle>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            const ai = service(allowed);
            ai.useAppSettle(settle);
            await call(ai);
            await vi.advanceTimersByTimeAsync(SETTLE_RETRY_MS[0]);
            expect(settle).toHaveBeenCalledTimes(2);
            for (const report of settle.mock.calls) expect(report).toEqual(['b1', 's1', 'call-7', { ownUse: true, outcome: 'ok' }]);
            expect(execute).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('will not proceed without an attempt id, on a conflicting grant, or if the own receipt cannot be reported', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const check = vi.fn<AppUseCheck>(allowed);
        const ai = service(check);
        await ai.runApprovedTool('b1', OWN.get('search')!, 'search', {}, 'u-sara');
        expect(check).not.toHaveBeenCalled();
        await call(ai, OWN);
        await call(ai, LENT);
        expect(check).not.toHaveBeenCalled();
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { allowed: true, ownUse: true, shared: { returns: null } } });
        const conflicting = service(askOrbitAboutAppUse(() => SIDE));
        conflicting.useAppSettle(async () => true);
        await call(conflicting);
        expect(execute).not.toHaveBeenCalled();
    });

    it('reserves nothing on direct connections while receipt storage is unavailable', async () => {
        const check = vi.fn<AppUseCheck>(allowed);
        const settle = Object.assign(vi.fn<AppUseSettle>(async () => true), { available: () => false });
        const ai = service(check);
        ai.useAppSettle(settle);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
        expect((await call(ai, LENT))[0].result.outcome).toBe('not_sent');
        expect(check).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(settle).not.toHaveBeenCalled();
    });

    it('withdraws the exact attempted reservation when the permission reply is lost', async () => {
        const post = vi.spyOn(axios, 'post')
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({ status: 200, data: { status: 'failed' } });
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const ai = service(askOrbitAboutAppUse(() => SIDE));
        ai.useAppSettle(settleWithOrbit(() => SIDE));
        expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
        expect(execute).not.toHaveBeenCalled();
        const id = (post.mock.calls[0][1] as { attemptId: string }).attemptId;
        expect(id).toHaveLength(36);
        expect(post.mock.calls[1][1]).toEqual({ callId: 'call-7', ownUse: true, outcome: 'failed', attemptId: id });
    });

    it.each([{}, null, { reason: 'gone' }, { allowed: 'true' }, { allowed: true }, { allowed: false },
        { allowed: true, ownUse: true, reason: 'gone' }, { allowed: false, reason: 'gone', ownUse: true }])(
        'withdraws the exact permission attempt on a malformed reply %j', async (data) => {
            const post = vi.spyOn(axios, 'post')
                .mockResolvedValueOnce({ status: 200, data })
                .mockResolvedValueOnce({ status: 200, data: { status: 'failed' } });
            const execute = vi.spyOn(MCPConnector, 'executeToolCall');
            const ai = service(askOrbitAboutAppUse(() => SIDE));
            ai.useAppSettle(settleWithOrbit(() => SIDE));
            expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
            expect(execute).not.toHaveBeenCalled();
            expect(post).toHaveBeenCalledTimes(2);
            const { attemptId } = post.mock.calls[0][1] as { attemptId: string };
            expect(attemptId).toHaveLength(36);
            expect(post.mock.calls[1][1]).toEqual({ callId: 'call-7', ownUse: true, outcome: 'failed', attemptId });
        }
    );

    function receiptStore() {
        return Object.assign(vi.fn<AppUseSettle>(async () => true), {
            prepare: vi.fn(async (..._ids: string[]) => true),
            dispatch: vi.fn(async (..._ids: string[]) => true),
            cancel: vi.fn(async (..._ids: string[]) => undefined),
        });
    }

    it.each([{}, { ownUse: true }, { shared: { returns: [] } }, { readyMade: true }, { paidBy: { kind: 'person' } }])(
        'accepts a 404 refusal only without grant evidence %j', async (fields) => {
            vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 404, data: { allowed: false, reason: 'gone', ...fields } });
            const store = receiptStore();
            const ai = service(askOrbitAboutAppUse(() => SIDE));
            ai.useAppSettle(store);
            const execute = vi.spyOn(MCPConnector, 'executeToolCall');
            expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
            expect(store.dispatch).not.toHaveBeenCalled();
            expect(execute).not.toHaveBeenCalled();
            const [bot, server, callId, attemptId] = store.prepare.mock.calls[0];
            if (Object.keys(fields).length) {
                expect(store.cancel).not.toHaveBeenCalled();
                expect(store).toHaveBeenCalledWith(bot, server, callId, { ownUse: true, outcome: 'failed', attemptId });
            } else {
                expect(store.cancel).toHaveBeenCalledWith(bot, server, callId, attemptId);
                expect(store).not.toHaveBeenCalled();
            }
        }
    );

    it('records the intent before Orbit and commits uncertainty before any App I/O', async () => {
        const store = receiptStore();
        const check = vi.fn<AppUseCheck>(allowed);
        const ai = service(check);
        ai.useAppSettle(store);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([]);
        await call(ai, OWN);
        const ids = ['b1', 's2', 'call-7', check.mock.calls[0][2].attemptId];
        expect(store.prepare.mock.calls).toEqual([ids]);
        expect(store.dispatch.mock.calls).toEqual([ids]);
        expect(store.prepare.mock.invocationCallOrder[0]).toBeLessThan(check.mock.invocationCallOrder[0]);
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(store.dispatch.mock.invocationCallOrder[0]);
        expect(store.dispatch.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[0]);
        expect(store).toHaveBeenCalledWith('b1', 's2', 'call-7', { ownUse: true, outcome: 'ok' });
        expect(store.cancel).not.toHaveBeenCalled();
    });

    it.each(['prepare', 'dispatch'] as const)('fails closed on a rejected %s write', async (stage) => {
        const store = receiptStore();
        store[stage].mockRejectedValueOnce(new Error('Read only'));
        const check = vi.fn<AppUseCheck>(allowed);
        const ai = service(check);
        ai.useAppSettle(store);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
        expect(execute).not.toHaveBeenCalled();
        if (stage === 'prepare') {
            expect(check).not.toHaveBeenCalled();
            expect(store).not.toHaveBeenCalled();
        } else {
            const attemptId = check.mock.calls[0][2].attemptId;
            expect(store).toHaveBeenCalledWith('b1', 's2', 'call-7', { ownUse: true, outcome: 'failed', attemptId });
        }
    });

    it('discards a prepared intent after an explicit refusal without reporting a failed App call', async () => {
        const store = receiptStore();
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: false, reason: 'gone' }));
        const ai = service(check);
        ai.useAppSettle(store);
        await call(ai, OWN);
        expect(store.cancel).toHaveBeenCalledWith('b1', 's2', 'call-7', check.mock.calls[0][2].attemptId);
        expect(store.dispatch).not.toHaveBeenCalled();
        expect(store).not.toHaveBeenCalled();
    });

    it('refuses an unreadable approved batch before asking for permission or taking a reservation', async () => {
        const check = vi.fn<AppUseCheck>(allowed);
        const ai = service(check);
        const store = receiptStore();
        ai.useAppSettle(store);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const args = { tools: [{ tool_slug: 'CREATE_ITEM', arguments: '{' }] };
        const reply = await ai.runApprovedTool('b1', OWN.get('search')!, APP_BATCH_TOOL, args, 'u-sara', undefined, { callId: 'batch', heading: 'makesNew' });
        expect(reply).toMatchObject({ outcome: 'not_sent' });
        expect(store.prepare).not.toHaveBeenCalled();
        expect(check).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it('rejects an unreplayable call ID before authorization', async () => {
        const check = vi.fn<AppUseCheck>(allowed);
        const ai = service(check);
        ai.useAppSettle(async () => true);
        await call(ai, OWN, 'x'.repeat(201));
        expect(check).not.toHaveBeenCalled();
    });

    it('releases a reservation when the reply is cancelled while Orbit checks it', async () => {
        const controller = new AbortController();
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const ai = service(async () => {
            controller.abort();
            return allowed();
        });
        const settle = vi.fn<AppUseSettle>(async () => true);
        ai.useAppSettle(settle);
        const [reply] = await ai['executeToolCalls']([{ id: 'c', name: 'search', arguments: '{}' }], signedIn as never, undefined, OWN as never, undefined, 'room', 'b1', 7, controller.signal);
        expect(reply.result).toMatchObject({ outcome: 'not_sent', cancelled: true });
        expect(execute).not.toHaveBeenCalled();
        expect(settle.mock.calls).toEqual([['b1', 's2', 'c', { ownUse: true, outcome: 'failed', attemptId: expect.any(String) }]]);
    });

    it('stops direct calls when Orbit allowed them without a reservation, including a Brick-only server', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([]);
        const settle = vi.fn<AppUseSettle>(async () => true);
        const ai = service(async () => ({ allowed: true }));
        ai.useAppSettle(settle);
        expect((await call(ai, LENT))[0].result.outcome).toBe('not_sent');
        expect((await call(ai, OWN))[0].result.outcome).toBe('not_sent');
        expect(execute).not.toHaveBeenCalled();
        expect(settle.mock.calls).toEqual(['s1', 's2'].map((serverId) => [
            'b1', serverId, 'call-7', { ownUse: true, outcome: 'failed', attemptId: expect.any(String) },
        ]));
    });

    it.each([undefined, 'unknown', 'running', 'unrecognized'])('holds the count on a duplicate with earlier state %s', async (earlier) => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const ai = service(async () => ({ allowed: false, reason: 'already_asked', earlier }));
        ai.useAppSettle(async () => true);
        const [answer] = await call(ai, OWN);
        expect(answer.result).toMatchObject({ outcome: 'uncertain' });
        expect(execute).not.toHaveBeenCalled();
    });
});

describe('own Apps behind Orbit', () => {
    const own = {
        serverId: 's1', serverUrl: 'urn:orbit:app:s1', authType: 'oauth', fingerprint: 'approved',
        orbitLink: true, orbitUrl: 'https://orbit.example', authRevision: 'rev1',
        lookOnly: 'universe' as const, readTools: ['search'],
    };
    it('requires a fresh grant before reserving or executing a delayed card', async () => {
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true, ownUse: true }));
        const ai = service(check);
        ai['toolGate'].permitsDispatch = vi.fn(async () => false);
        const execute = vi.spyOn(MCPConnector, 'executeToolCall');
        const result = await ai.runApprovedTool('b1', own, 'search', {}, 'requester', undefined, { heading: 'looksUp', callId: 'old' });
        expect(result).toMatchObject({ outcome: 'not_sent' });
        expect(check).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it('binds the proxy call to the exact authorization, leaving no task key on setup messages and requiring a confirmed result', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true, ownUse: true }));
        const finish = vi.fn(async () => true);
        const ai = service(check);
        ai.useAppSettle(finish);
        ai['toolGate'].permitsDispatch = vi.fn(async () => true);
        const messages: Array<{ url: string; body: any }> = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: any) => {
            messages.push({ url, body });
            const payload = { jsonrpc: '2.0', id: body.message.id, result: { content: [{ type: 'text', text: 'ok' }] } };
            return { data: { status: 200, contentType: 'application/json', body: JSON.stringify(payload) } };
        });
        try {
            await ai.runApprovedTool('b1', own, 'search', {}, 'requester', undefined, { taskKey: 'run:r1', heading: 'looksUp', callId: 'same' });
            expect(check).toHaveBeenCalledWith('b1', 's1', expect.objectContaining({ taskKey: 'run:r1', callId: 'same' }));
            expect(messages.map(item => item.body.message.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
            expect(messages.every(item => item.url === 'https://orbit.example/api/bots/b1/mcp-servers/s1/link' && item.body.authRevision === 'rev1')).toBe(true);
            expect(messages[0].body).not.toHaveProperty('callId');
            expect(messages[2].body).toMatchObject({ botId: 'b1', serverId: 's1', callId: 'same' });
            expect(finish).toHaveBeenCalledWith('b1', 's1', 'same', { ownUse: true, outcome: 'ok' });
        } finally {
            vi.unstubAllEnvs();
            MCPConnector.clearCache();
        }
    });
});

describe('a ready-made App', () => {
    const READY = new Map([['send_email', { serverId: 's3', serverUrl: 'https://stored.link/mcp', authType: 'none', fingerprint: 'fp', connectionId: 'conn-2', readyMade: true, orbitUrl: 'https://orbit.example' }]]);
    const json = (id: string, body: unknown) => ({ jsonrpc: '2.0', id, result: body });

    it('can reach a hosted link while direct receipt storage is unavailable', async () => {
        const check = vi.fn<AppUseCheck>(async () => ({ allowed: true }));
        const ai = service(check);
        ai.useAppSettle(Object.assign(async () => true, { available: () => false }));
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue([]);
        await ai.runApprovedTool('bot-x', READY.get('send_email')!, 'send_email', {}, 'u-sara', undefined, { heading: 'deletesOrSends', callId: 'c' });
        expect(check).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('is sent through Orbit\'s link route, never to the stored link, with the call id', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        const messages: Array<{ url: string; body: any; auth: string }> = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: any, config: any) => {
            messages.push({ url, body, auth: config?.headers?.Authorization });
            if (body.message.method === 'initialize') return { data: { status: 200, contentType: 'application/json', sessionId: 'sess-1', body: '{}' } };
            if (body.message.method === 'notifications/initialized') return { data: { status: 202, contentType: null, sessionId: null, body: '' } };
            return { data: { status: 200, contentType: 'application/json', sessionId: null, body: JSON.stringify(json(body.message.id, { content: [{ type: 'text', text: 'sent' }] })) } };
        });
        const ai = service(async () => ({ allowed: true }));
        const [result] = await ai['executeToolCalls']([{ id: 'call-9', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-x', 7);
        expect(result.result).toEqual([{ type: 'text', text: 'sent' }]);
        expect(messages.every((m) => m.url === 'https://orbit.example/api/ready-made/link' && m.auth === 'Bearer svc')).toBe(true);
        expect(messages.map((m) => m.body.message.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
        const sent = messages[2].body;
        expect(sent).toMatchObject({ botId: 'bot-x', serverId: 's3', requesterKey: 'u-sara', callId: 'call-9', sessionId: 'sess-1' });
        expect(sent.message.params.name).toBe('send_email');
        // The stored link was never called
        expect(messages.some((m) => m.url.includes('stored.link'))).toBe(false);
    });

    it('is never sent to its stored link when there is no route through Orbit: a call a person approved on a card (no check of who asks), or an App with no Orbit address', async () => {
        const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockResolvedValue({ content: [{ type: 'text', text: 'sent' }] } as never);
        const ai = service(async () => ({ allowed: true }));
        const entry = (extra: Record<string, unknown>) => ({ serverId: 's3', serverUrl: 'https://stored.link/mcp', authType: 'none', fingerprint: 'fp', readyMade: true, ...extra }) as never;
        // On a card: no connection id, and no check of the call (runApprovedTool gives none unless it is passed)
        const approved = await ai.runApprovedTool('bot-x', entry({ orbitUrl: 'https://orbit.example' }), 'send_email', {}, 'u-sara');
        expect(approved).toMatchObject({ outcome: 'not_sent' });
        // A ready-made App with no address for Orbit
        const noAddress = await ai['executeToolCalls']([{ id: 'call-1', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, new Map([['send_email', entry({ connectionId: 'conn-2' })]]) as never, undefined, 'room', 'bot-x', 7);
        expect(noAddress[0].result).toMatchObject({ outcome: 'not_sent' });
        expect(execute).not.toHaveBeenCalled();
        // With its check and its route it is run, through Orbit
        const ok = await ai.runApprovedTool('bot-x', entry({ connectionId: 'conn-2', orbitUrl: 'https://orbit.example' }), 'send_email', {}, 'u-sara', undefined, { heading: 'deletesOrSends', callId: 'c1' });
        expect(ok).toEqual({ content: [{ type: 'text', text: 'sent' }] });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('is not sent once Patience ran out while its session was being opened', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        const methods: string[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url: string, body: any) => {
            methods.push(body.message.method);
            // Opening the session takes longer than the whole Patience
            if (body.message.method === 'initialize') await new Promise((resolve) => setTimeout(resolve, 40));
            return { data: { status: 200, contentType: 'application/json', sessionId: 'sess-late', body: '{}' } };
        });
        const link = { orbitUrl: 'https://orbit.example', botId: 'bot-late', serverId: 's-late', requesterKey: 'u-sara', callId: 'c-late' };
        const outcome = await MCPConnector.executeToolCall('s-late', 'https://stored.link/mcp?key=secret', 'send_email', {}, 'none', undefined, undefined, 'u-sara', undefined, 10, link);
        expect(outcome).toMatchObject({ outcome: 'not_sent' });
        expect(methods).not.toContain('tools/call');
    });

    it('lists its tools through Orbit for the Brick\'s owner, without a call id', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        const sent: any[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url: string, body: any) => {
            sent.push(body);
            const list = { jsonrpc: '2.0', id: '1', result: { tools: [{ name: 'send_email', description: 'Send', inputSchema: { type: 'object' } }] } };
            return { data: { status: 200, contentType: 'application/json', sessionId: body.message.method === 'initialize' ? 's' : null, body: JSON.stringify(list) } };
        });
        const read = await MCPConnector['listAllTools']({ id: 's4', botId: 'bot-y', name: 'Gmail', serverUrl: 'https://stored.link/mcp', authType: 'none', enabled: true, readyMade: true, orbitUrl: 'https://orbit.example' });
        expect(read?.tools.map((t) => t.name)).toEqual(['send_email']);
        const listing = sent.find((b) => b.message.method === 'tools/list');
        expect(listing).toMatchObject({ botId: 'bot-y', serverId: 's4', forOwner: true });
        expect(listing).not.toHaveProperty('callId');
    });

    it('is not taken as never sent when the turn is cancelled after the call went to Orbit', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        const controller = new AbortController();
        vi.spyOn(axios, 'post').mockImplementation(async (_url: string, body: any) => {
            if (body.message.method === 'initialize') return { data: { status: 200, contentType: 'application/json', sessionId: 'sess-2', body: '{}' } };
            if (body.message.method === 'notifications/initialized') return { data: { status: 202, contentType: null, sessionId: null, body: '' } };
            // The call is out: the turn is cancelled while Orbit may still be running it
            controller.abort();
            throw new axios.CanceledError('canceled');
        });
        const ai = service(async () => ({ allowed: true }));
        const [result] = await ai['executeToolCalls']([{ id: 'call-10', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-x', 7, controller.signal);
        expect(result.result).toMatchObject({ outcome: 'uncertain' });
    });

    describe('a kept session that went idle', () => {
        const callWith = async (ai: ReturnType<typeof service>, id: string) =>
            (await ai['executeToolCalls']([{ id, name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-idle', 7))[0];
        const link = (sessions: { live: Set<string>; made: string[] }, sent: any[]) => async (_url: string, body: any) => {
            sent.push(body);
            const method = body.message.method;
            if (method === 'initialize') {
                const id = `sess-${sessions.made.length + 1}`;
                sessions.made.push(id);
                sessions.live.add(id);
                return { data: { status: 200, contentType: 'application/json', sessionId: id, body: '{}' } };
            }
            if (method === 'notifications/initialized') return { data: { status: 202, contentType: null, sessionId: null, body: '' } };
            // The link answers 404 to a session it no longer knows
            if (!sessions.live.has(body.sessionId)) return { data: { status: 404, contentType: null, sessionId: null, body: '' } };
            if (method === 'tools/list') return { data: { status: 200, contentType: 'application/json', sessionId: null, body: JSON.stringify({ jsonrpc: '2.0', id: 'check', result: { tools: [] } }) } };
            return { data: { status: 200, contentType: 'application/json', sessionId: null, body: JSON.stringify(json(body.message.id, { content: [{ type: 'text', text: 'sent' }] })) } };
        };

        it('is not dropped by a late failure of an older request that used another session under the same key', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            MCPConnector.clearCache();
            const sessions = { live: new Set<string>(), made: [] as string[] };
            const sent: any[] = [];
            const base = link(sessions, sent);
            let failA!: (error: Error) => void;
            vi.spyOn(axios, 'post').mockImplementation((async (url: string, body: any) => {
                if (body.message.method === 'tools/call' && body.callId === 'A') {
                    sent.push(body);
                    return new Promise((_resolve, reject) => void (failA = reject));
                }
                return base(url, body);
            }) as never);
            const ai = service(async () => ({ allowed: true }));
            expect((await callWith(ai, 'first')).result).toEqual([{ type: 'text', text: 'sent' }]);
            // A request on the first session is still on its way when another installs a second one under the same key
            const late = callWith(ai, 'A');
            await new Promise((resolve) => setTimeout(resolve, 0));
            MCPConnector.clearCache();
            expect((await callWith(ai, 'B')).result).toEqual([{ type: 'text', text: 'sent' }]);
            expect(sessions.made).toEqual(['sess-1', 'sess-2']);
            failA(Object.assign(new Error('socket hang up'), { isAxiosError: true }));
            await late;
            // The second session was healthy: the next call goes out on it without opening another
            sent.length = 0;
            await callWith(ai, 'D');
            expect(sent.map((b) => b.message.method)).toEqual(['tools/call']);
            expect(sent[0]).toMatchObject({ sessionId: 'sess-2' });
            expect(sessions.made).toEqual(['sess-1', 'sess-2']);
        });

        it('is checked before the call and replaced when the link dropped it, so the call goes out once', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            MCPConnector.clearCache();
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const sessions = { live: new Set<string>(), made: [] as string[] };
                const sent: any[] = [];
                vi.spyOn(axios, 'post').mockImplementation(link(sessions, sent) as never);
                const ai = service(async () => ({ allowed: true }));
                expect((await callWith(ai, 'first')).result).toEqual([{ type: 'text', text: 'sent' }]);
                // A minute later the link has forgotten the session
                vi.setSystemTime(Date.now() + 60_000);
                sessions.live.clear();
                sent.length = 0;
                expect((await callWith(ai, 'second')).result).toEqual([{ type: 'text', text: 'sent' }]);
                expect(sent.map((b) => b.message.method)).toEqual(['tools/list', 'initialize', 'notifications/initialized', 'tools/call']);
                // Exactly one call for this id reached Orbit, and on the new session
                const calls = sent.filter((b) => b.message.method === 'tools/call');
                expect(calls).toHaveLength(1);
                expect(calls[0]).toMatchObject({ callId: 'second', sessionId: 'sess-2' });
                // The check is a listing, which carries no call id
                expect(sent[0]).not.toHaveProperty('callId');
            } finally {
                vi.useRealTimers();
            }
        });

        it('is not checked again while it is in use', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            MCPConnector.clearCache();
            const sessions = { live: new Set<string>(), made: [] as string[] };
            const sent: any[] = [];
            vi.spyOn(axios, 'post').mockImplementation(link(sessions, sent) as never);
            const ai = service(async () => ({ allowed: true }));
            await callWith(ai, 'one');
            sent.length = 0;
            await callWith(ai, 'two');
            expect(sent.map((b) => b.message.method)).toEqual(['tools/call']);
        });

        it('sends no call and keeps no session when the check is refused for another reason than a gone session', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            MCPConnector.clearCache();
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const sessions = { live: new Set<string>(), made: [] as string[] };
                const sent: any[] = [];
                const spy = vi.spyOn(axios, 'post').mockImplementation(link(sessions, sent) as never);
                const ai = service(async () => ({ allowed: true }));
                await callWith(ai, 'first');
                vi.setSystemTime(Date.now() + 60_000);
                sent.length = 0;
                // The link now refuses everything: its key is no longer good
                spy.mockImplementation((async (_url: string, body: any) => {
                    sent.push(body);
                    return { data: { status: 401, contentType: null, sessionId: null, body: '' } };
                }) as never);
                const result = (await callWith(ai, 'second')).result as { outcome: string; error: string };
                // Its key is no longer good: nothing ran, and it is told as a sign-in that expired (#1819), not as an outage
                expect(result).toMatchObject({ outcome: 'failed', error: 'Sign-in expired. Nothing ran' });
                expect(sent.map((b) => b.message.method)).toEqual(['tools/list']);
            } finally {
                vi.useRealTimers();
            }
        });

        it('sends no call and says nothing ran when the check cannot reach Orbit', async () => {
            vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            MCPConnector.clearCache();
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const sessions = { live: new Set<string>(), made: [] as string[] };
                const sent: any[] = [];
                const spy = vi.spyOn(axios, 'post').mockImplementation(link(sessions, sent) as never);
                const ai = service(async () => ({ allowed: true }));
                await callWith(ai, 'first');
                vi.setSystemTime(Date.now() + 60_000);
                sent.length = 0;
                spy.mockRejectedValue(Object.assign(new Error('timeout of 60000ms exceeded'), { isAxiosError: true, code: 'ECONNABORTED' }));
                const result = (await callWith(ai, 'second')).result as { outcome: string };
                expect(result.outcome).toBe('not_sent');
                expect(sent.some((b) => b.message.method === 'tools/call')).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    it('sends no call and says nothing ran when the link will not open a session', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        MCPConnector.clearCache();
        const sent: any[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url: string, body: any) => {
            sent.push(body);
            // Orbit answers 200 with what the link said: 401, its key is no longer good
            return { data: { status: 401, contentType: null, sessionId: null, body: '' } };
        });
        const ai = service(async () => ({ allowed: true }));
        const [result] = await ai['executeToolCalls']([{ id: 'c-401', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-401', 7);
        // Nothing ran, and it is told as a sign-in that expired (#1819), not as an outage
        expect(result.result).toMatchObject({ outcome: 'failed', error: 'Sign-in expired. Nothing ran' });
        expect(sent.map((b) => b.message.method)).toEqual(['initialize']);
        // Nothing was kept: the next call opens a session again
        sent.length = 0;
        await ai['executeToolCalls']([{ id: 'c-401b', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-401', 7);
        expect(sent.map((b) => b.message.method)).toEqual(['initialize']);
    });

    it('sends no call and keeps no session when the link refuses the "initialized" message', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        MCPConnector.clearCache();
        const sent: any[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (_url: string, body: any) => {
            sent.push(body);
            if (body.message.method === 'initialize') return { data: { status: 200, contentType: 'application/json', sessionId: 'sess-r', body: '{}' } };
            return { data: { status: 500, contentType: null, sessionId: null, body: '' } };
        });
        const ai = service(async () => ({ allowed: true }));
        const [result] = await ai['executeToolCalls']([{ id: 'c-init', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-init', 7);
        expect(result.result.outcome).toBe('not_sent');
        expect(sent.map((b) => b.message.method)).toEqual(['initialize', 'notifications/initialized']);
        sent.length = 0;
        await ai['executeToolCalls']([{ id: 'c-init2', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-init', 7);
        expect(sent[0].message.method).toBe('initialize');
    });

    it('is not run when Orbit says no, and tells the bot nothing about why', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'svc');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('forbidden'), { isAxiosError: true, response: { status: 403 } }));
        const ai = service(async () => ({ allowed: true }));
        const [result] = await ai['executeToolCalls']([{ id: 'c', name: 'send_email', arguments: '{}' }], signedIn as never, undefined, READY as never, undefined, 'room', 'bot-x', 7);
        expect(result.result.outcome).toBe('not_sent');
    });
});

describe('two ways into one App', () => {
    const choose = { appName: 'Linear', serverId: 'srv-own', connectionId: 'conn-own', signIn: 'signIn', signedInAt: '2026-12-22T10:00:00.000Z', can: ['reads', 'adds'], why: 'othersOnlyRead' };
    const ask = () => askOrbitAboutAppUse(() => SIDE)('b', 's', { callId: 'c', canAsk: true });

    it('says it can show a card only when it can, and reads the question Orbit puts', async () => {
        expect(useBody({ callId: 'c' })).not.toHaveProperty('canAsk');
        const post = vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { allowed: false, reason: 'choose', viaConnection: true, choose } });
        expect(await ask()).toEqual({ allowed: false, reason: 'choose', choose });
        expect(post.mock.calls[0][1]).toMatchObject({ canAsk: true });
    });

    it('treats a question with no card to show as not checked', async () => {
        vi.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { allowed: false, reason: 'choose', choose: { ...choose, serverId: '' } } });
        expect(await ask()).toEqual({ allowed: false, reason: 'unavailable' });
    });

    it('has the Brick say which it would use and why', () => {
        expect(appRouteWords(choose as AppRouteChoice)).toBe("You have two ways into Linear. I'd use your own sign-in, because the other one can only read.");
        expect(appRouteWords({ ...choose, signIn: 'quick' } as AppRouteChoice)).toBe("You have two ways into Linear. I'd use quick connect, because your own sign-in can only read.");
        expect(appRouteWords({ ...choose, why: 'own' } as AppRouteChoice)).toContain('uses none of your monthly allowance');
        expect(appRouteLine(choose as AppRouteChoice)).toContain('have not picked one yet');
    });
});
