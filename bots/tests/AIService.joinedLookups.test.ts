/**
 * A Brick with Gmail and Google Calendar on it: the link's search and schemas are asked of every App that allows them, and the answers
 * are one, so Calendar's actions are found (asking only Gmail's link never finds them). Writes stay as they were: each action of a
 * batch goes to its own App and asks first there. The gate here is the real one, on policies Orbit would answer for the two Apps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector, type ToolServerEntry } from '../mcp/MCPConnector';
import { ToolGate } from '../mcp/ToolGate';
import type { PolicyTool, ServerPolicy, ToolSetting } from '../mcp/ToolPolicy';
import type { ToolHeading } from '../mcp/ToolCatalog';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

const BATCH = 'COMPOSIO_MULTI_EXECUTE_TOOL';
const SEARCH = 'COMPOSIO_SEARCH_TOOLS';
const SCHEMAS = 'COMPOSIO_GET_TOOL_SCHEMAS';
const GMAIL: ToolServerEntry = {
    botId: 'b1',
    serverId: 'g1',
    serverUrl: 'https://link.example',
    authType: 'none',
    serverName: 'Gmail',
    connectionId: 'c1',
    readyMade: true,
    orbitUrl: 'https://orbit.example',
    fingerprint: 'fp-gmail',
};
const CALENDAR: ToolServerEntry = { ...GMAIL, serverId: 'cal1', serverName: 'Google Calendar', connectionId: 'c2', fingerprint: 'fp-cal' };
const DEFAULTS: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' };

function policyOf(serverId: string, rows: Array<[string, ToolHeading, string]>, settings = DEFAULTS, own: Record<string, ToolSetting> = {}): ServerPolicy {
    const tools = new Map<string, PolicyTool>(rows.map(([name, heading, title]) => [name, { name, title, heading, fingerprint: `row-${name}`, suggestedHeading: heading, confirmed: true, setting: own[name] ?? null }]));
    return { serverId, kind: 'appActions', state: 'confirmed', policyRevision: 4, settings, tools };
}
const gmailPolicy = (settings = DEFAULTS, own: Record<string, ToolSetting> = {}) =>
    policyOf('g1', [['GMAIL_FETCH_EMAILS', 'looksUp', 'Fetch emails'], ['GMAIL_DELETE_MESSAGE', 'deletesOrSends', 'Delete message']], settings, own);
const calendarPolicy = (settings = DEFAULTS, own: Record<string, ToolSetting> = {}) =>
    policyOf(
        'cal1',
        [
            ['GOOGLECALENDAR_EVENTS_LIST', 'looksUp', 'List events'],
            ['GOOGLECALENDAR_CREATE_EVENT', 'changesThings', 'Create event'],
            ['GOOGLECALENDAR_UPDATE_EVENT', 'changesThings', 'Update event'],
            ['GOOGLECALENDAR_DELETE_EVENT', 'deletesOrSends', 'Delete event'],
        ],
        settings,
        own
    );

const text = (value: unknown) => [{ type: 'text', text: JSON.stringify(value) }];
const wrote = (result: unknown) => JSON.parse(((result as Array<{ text: string }>)[0]).text) as Record<string, any>;

/** Each App's link answers a search with the actions it knows, as the real links do: its own only. */
function twoApps(gmail: ServerPolicy, calendar: ServerPolicy, options: { failing?: string } = {}) {
    const service = new AIService({ getMemory: () => ({ userUuid: 'uuid-khalid', dmRoomId: '!dm:matrix.test', playerName: 'Khalid' }) } as never, null!, '');
    const check = vi.fn(async () => ({ kind: 'allowed', allowed: true }));
    const read = vi.fn(async (_bot: string, serverId: string) => (serverId === 'cal1' ? calendar : gmail));
    service['toolGate'] = new ToolGate({ read } as never, { check } as never, { canManageBotTools: async () => false });
    service.useAppUse(async (_bot, serverId) => serverId.startsWith('own') ? { allowed: true, ownUse: true } : { allowed: true });
    service.useAppSettle(async () => true);
    service['noteBrick']('b1', { isDefault: false, ownerId: 'o1' }, 'Sam');
    const propose = vi.fn(async () => ({ kind: 'waiting', result: { status: 'waiting_for_ok', message: 'A card was shown.' } }));
    service.useApprovals({ propose, remembered: vi.fn(async () => false), settings: async () => ({ askBeforeMaking: null }) } as never);
    const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockImplementation(async (...args: unknown[]) => {
        const [serverId, , name, input] = args as [string, string, string, Record<string, any>];
        if (serverId === options.failing) return { error: 'The link is not answering.' } as never;
        const mine = serverId === 'cal1' ? 'GOOGLECALENDAR_EVENTS_LIST' : 'GMAIL_FETCH_EMAILS';
        if (name === SEARCH) {
            return text({ successful: true, data: { results: [{ index: 1, use_case: input.queries?.[0]?.use_case, primary_tool_slugs: [mine, serverId === 'cal1' ? 'GOOGLECALENDAR_DELETE_EVENT' : 'GMAIL_DELETE_MESSAGE'] }], session: { id: `sess-${serverId}` } } }) as never;
        }
        if (name === SCHEMAS) return text({ successful: true, data: { tool_schemas: Object.fromEntries((input.tool_slugs as string[]).map((slug) => [slug, { tool_slug: slug }])) } }) as never;
        return text({ ran: (input.tools as Array<{ tool_slug: string }>).map((tool) => tool.tool_slug) }) as never;
    });
    const servers = new Map<string, ToolServerEntry>([
        [BATCH, { ...GMAIL, otherApps: [CALENDAR] }],
        [SEARCH, { ...GMAIL, otherApps: [CALENDAR] }],
        [SCHEMAS, { ...GMAIL, otherApps: [CALENDAR] }],
    ]);
    const callTool = (name: string, args: unknown) => service['executeToolCalls']([{ id: 'c1', name, arguments: JSON.stringify(args) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
    const askedOf = () => execute.mock.calls.map((args: unknown[]) => args[0]);
    return { service, execute, propose, callTool, askedOf };
}

describe('a search on a Brick with Gmail and Calendar', () => {
    it('is asked of both Apps and finds the actions of both', async () => {
        const { callTool, askedOf } = twoApps(gmailPolicy(), calendarPolicy());
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'see my events this week' }] });
        expect(askedOf()).toEqual(['g1', 'cal1']);
        const data = wrote(searched.result);
        const slugs = data.data.results.flatMap((one: { primary_tool_slugs: string[] }) => one.primary_tool_slugs);
        expect(slugs).toContain('GOOGLECALENDAR_EVENTS_LIST');
        expect(slugs).toContain('GMAIL_FETCH_EMAILS');
        // One answer per question, whichever App found it; the oldest App's own single values stay
        expect(data.data.results).toHaveLength(1);
        expect(data.data.session.id).toBe('sess-g1');
    });

    it('shows each App’s call its own id, so neither counts as the other’s retry', async () => {
        const { callTool, execute } = twoApps(gmailPolicy(), calendarPolicy());
        await callTool(SEARCH, { queries: [{ use_case: 'events' }] });
        const appUse = execute.mock.calls.map((args: unknown[]) => (args[10] as { callId: string }).callId);
        expect(new Set(appUse).size).toBe(2);
    });

    it('never hides one App’s actions because the other has lookups Off', async () => {
        const { callTool, askedOf } = twoApps(gmailPolicy({ ...DEFAULTS, looksUp: 'off' }), calendarPolicy());
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'events' }] });
        expect(askedOf()).toEqual(['cal1']);
        expect(JSON.stringify(searched.result)).toContain('GOOGLECALENDAR_EVENTS_LIST');
    });

    it('takes an action that is Off in either App out of the joined answer', async () => {
        const { callTool } = twoApps(gmailPolicy(DEFAULTS, { GMAIL_DELETE_MESSAGE: 'off' }), calendarPolicy(DEFAULTS, { GOOGLECALENDAR_DELETE_EVENT: 'off' }));
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'delete things' }] });
        const body = JSON.stringify(searched.result);
        expect(body).not.toContain('GMAIL_DELETE_MESSAGE');
        expect(body).not.toContain('GOOGLECALENDAR_DELETE_EVENT');
        expect(body).toContain('GOOGLECALENDAR_EVENTS_LIST');
        expect(body).toContain('GMAIL_FETCH_EMAILS');
    });

    it('names an App that did not answer, and still gives what the other found', async () => {
        const { callTool } = twoApps(gmailPolicy(), calendarPolicy(), { failing: 'g1' });
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'events' }] });
        const data = wrote(searched.result);
        expect(JSON.stringify(data)).toContain('GOOGLECALENDAR_EVENTS_LIST');
        expect(data.apps_that_did_not_answer).toEqual(['Gmail did not answer: The link is not answering.']);
    });

    it('is refused as before when no App allows it', async () => {
        const off = { ...DEFAULTS, looksUp: 'off' as const };
        const { callTool, execute } = twoApps(gmailPolicy(off), calendarPolicy(off));
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'events' }] });
        expect(execute).not.toHaveBeenCalled();
        expect(searched.result.error).toContain('turned off');
    });

    it('shows the card of an App that asks first for lookups, runs nothing in that App until the person says yes, and answers the other Apps now', async () => {
        // The person's own link, whose search was confirmed as Asks first (a ready-made App's lookups never ask)
        const own: ToolServerEntry = { botId: 'b1', serverId: 'own1', serverUrl: 'https://own.example/mcp', authType: 'none', serverName: 'My link', fingerprint: 'fp-own' };
        const ownPolicy: ServerPolicy = {
            serverId: 'own1',
            kind: 'tools',
            state: 'confirmed',
            policyRevision: 2,
            settings: DEFAULTS,
            tools: new Map<string, PolicyTool>([[SEARCH, { name: SEARCH, heading: 'looksUp', fingerprint: 'fp-own', suggestedHeading: 'looksUp', confirmed: true, setting: 'asksFirst' }]]),
        };
        const { service, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        const read = vi.fn(async (_bot: string, serverId: string) => (serverId === 'own1' ? ownPolicy : serverId === 'cal1' ? calendarPolicy() : gmailPolicy()));
        service['toolGate'] = new ToolGate({ read } as never, { check: vi.fn(async () => ({ kind: 'allowed', allowed: true })) } as never, { canManageBotTools: async () => false });
        const servers = new Map<string, ToolServerEntry>([[SEARCH, { ...own, otherApps: [GMAIL, CALENDAR] }]]);
        const [searched] = await service['executeToolCalls']([{ id: 'c1', name: SEARCH, arguments: '{"queries":[{"use_case":"events"}]}' }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(propose).toHaveBeenCalledTimes(1);
        expect(propose).toHaveBeenCalledWith(expect.objectContaining({ toolName: SEARCH, entry: expect.objectContaining({ serverId: 'own1' }) }));
        // The Apps that need no OK are asked at once and their joined answer comes with the card; the App that asks is not asked
        expect(execute.mock.calls.map((args: unknown[]) => args[0])).toEqual(['g1', 'cal1']);
        expect(searched.result).toMatchObject({ status: 'waiting_for_ok' });
        const slugs = wrote((searched.result as { alsoAnswered: unknown }).alsoAnswered).data.results.flatMap((one: { primary_tool_slugs: string[] }) => one.primary_tool_slugs);
        expect(slugs).toContain('GOOGLECALENDAR_EVENTS_LIST');
        expect(slugs).toContain('GMAIL_FETCH_EMAILS');
    });

    it('runs an App that asks first and whose OK is already given, even when a later App’s card is shown', async () => {
        const own = (serverId: string): ToolServerEntry => ({ botId: 'b1', serverId, serverUrl: `https://${serverId}.example/mcp`, authType: 'none', serverName: serverId, fingerprint: `fp-${serverId}` });
        const askingPolicy = (serverId: string): ServerPolicy => ({
            serverId,
            kind: 'tools',
            state: 'confirmed',
            policyRevision: 2,
            settings: DEFAULTS,
            tools: new Map<string, PolicyTool>([[SEARCH, { name: SEARCH, heading: 'looksUp', fingerprint: `fp-${serverId}`, suggestedHeading: 'looksUp', confirmed: true, setting: 'asksFirst' }]]),
        });
        const { service, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        // The first App that asks has its OK already; the second one's card is shown
        propose.mockImplementationOnce((async () => ({ kind: 'run' })) as never);
        const read = vi.fn(async (_bot: string, serverId: string) => (serverId === 'cal1' ? calendarPolicy() : serverId === 'g1' ? gmailPolicy() : askingPolicy(serverId)));
        service['toolGate'] = new ToolGate({ read } as never, { check: vi.fn(async () => ({ kind: 'allowed', allowed: true })) } as never, { canManageBotTools: async () => false });
        const servers = new Map<string, ToolServerEntry>([[SEARCH, { ...own('ownA'), otherApps: [own('ownB'), CALENDAR] }]]);
        const [searched] = await service['executeToolCalls']([{ id: 'c1', name: SEARCH, arguments: '{"queries":[{"use_case":"events"}]}' }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(propose).toHaveBeenCalledTimes(2);
        expect(searched.result).toMatchObject({ status: 'waiting_for_ok' });
        // ownA (OK given) and Calendar answer now; ownB waits on its card
        expect(execute.mock.calls.map((args: unknown[]) => args[0]).sort()).toEqual(['cal1', 'ownA']);
    });
});

describe('the schemas of actions on a Brick with Gmail and Calendar', () => {
    it('goes for each action to the App that owns it, and joins what they answer', async () => {
        const { callTool, execute } = twoApps(gmailPolicy(), calendarPolicy());
        const [schemas] = await callTool(SCHEMAS, { tool_slugs: ['GOOGLECALENDAR_CREATE_EVENT', 'GMAIL_FETCH_EMAILS'] });
        expect(execute.mock.calls.map((args: unknown[]) => [args[0], (args[3] as { tool_slugs: string[] }).tool_slugs])).toEqual([
            ['g1', ['GMAIL_FETCH_EMAILS']],
            ['cal1', ['GOOGLECALENDAR_CREATE_EVENT']],
        ]);
        expect(Object.keys(wrote(schemas.result).data.tool_schemas).sort()).toEqual(['GMAIL_FETCH_EMAILS', 'GOOGLECALENDAR_CREATE_EVENT']);
    });

    it('asks only the App that owns the one action named', async () => {
        const { callTool, askedOf } = twoApps(gmailPolicy(), calendarPolicy());
        await callTool(SCHEMAS, { tool_slugs: ['GOOGLECALENDAR_CREATE_EVENT'] });
        expect(askedOf()).toEqual(['cal1']);
    });

    it('asks every App about an action no App clearly owns, so it is never lost', async () => {
        const { callTool, askedOf } = twoApps(gmailPolicy(), calendarPolicy());
        await callTool(SCHEMAS, { tool_slugs: ['SLACK_SEND_MESSAGE'] });
        expect(askedOf()).toEqual(['g1', 'cal1']);
    });
});

describe('an owner’s write behind a tool name shared with a hosted App', () => {
    function ownWrites(name: string, setting: ToolSetting = 'rightAway', kind: ServerPolicy['kind'] = 'tools') {
        const { service, execute, askedOf, propose } = twoApps(gmailPolicy(), calendarPolicy());
        const settle = vi.fn(async () => true);
        service.useAppSettle(settle);
        const own: ToolServerEntry = { botId: 'b1', serverId: 'own1', serverUrl: 'https://own.example/mcp', authType: 'none', serverName: 'My link', fingerprint: 'fp-own' };
        const policy: ServerPolicy = {
            serverId: own.serverId, kind, state: 'confirmed', policyRevision: 2, settings: DEFAULTS,
            tools: new Map<string, PolicyTool>([name, 'CUSTOM_CREATE_ITEM', 'send-mail', 'send_mail', 'SEND_MAIL'].map((tool) =>
                [tool, { name: tool, heading: 'makesNew', fingerprint: 'fp-own', suggestedHeading: 'makesNew', confirmed: true, setting }])),
        };
        const read = vi.fn(async (_bot: string, serverId: string) => serverId === own.serverId ? policy : gmailPolicy());
        service['toolGate'] = new ToolGate({ read } as never, { check: vi.fn(async () => ({ kind: 'allowed', allowed: true })) } as never, { canManageBotTools: async () => false });
        const memory = { userUuid: 'uuid-khalid', dmRoomId: '!dm:matrix.test', playerName: 'Khalid' };
        service['conversationMemory'] = { getMemory: () => memory } as never;
        const servers = new Map<string, ToolServerEntry>([[name, { ...own, otherApps: [GMAIL] }]]);
        const run = (...calls: Array<[string, unknown]>) => service['executeToolCalls'](
            calls.map(([id, args]) => ({ id, name, arguments: JSON.stringify(args) })), undefined, undefined, servers, 'uuid-khalid', undefined, 'b1', 7
        );
        const direct = (id: string, tool: string, args: unknown) => service['executeToolCalls'](
            [{ id, name: tool, arguments: JSON.stringify(args) }], undefined, undefined, new Map([[tool, own]]), 'uuid-khalid', undefined, 'b1', 7
        );
        const raw = (id: string, args: string, split: boolean) => service['executeToolCalls'](
            [{ id, name, arguments: args }], undefined, undefined, split ? servers : new Map([[name, own]]), 'uuid-khalid', undefined, 'b1', 7
        );
        const count = vi.spyOn(service as never, 'checkHowMany' as never).mockResolvedValue({ kind: 'run' } as never);
        execute.mockImplementation(async (serverId) => serverId === own.serverId
            ? { error: 'No response', outcome: 'uncertain' } as never
            : text({ successful: true, data: { results: [{ tool_slug: 'GMAIL_FETCH_EMAILS', successful: true }] } }) as never);
        return { execute, askedOf, run, count, direct, raw, read, propose, settle };
    }

    const create = (args: unknown) => ({ tool_slug: 'CUSTOM_CREATE_ITEM', arguments: args });
    const same = { tools: [create({ name: 'item', data: { a: 1, b: 2 } })] };
    const a = same.tools[0];
    const b = create({ name: 'B' });
    const c = create({ name: 'C' });

    it.each(['rightAway', 'asksFirst'] as const)('rejects unreadable own batches before asking, counting or dispatching (%s)', async (setting) => {
        const { raw, count, read, propose, execute } = ownWrites(BATCH, setting);
        const malformed = [
            JSON.stringify({ tools: [] }),
            JSON.stringify({ tools: [a, create('{"bad":')] }),
            JSON.stringify({ tools: [a, create([1, 2])] }),
            JSON.stringify({ tools: [a, { tool_slug: 'أرسل', arguments: {} }] }),
            JSON.stringify({ tools: [{ tool_slug: '送信' }] }),
            JSON.stringify(same).slice(0, -1),
        ];
        for (const split of [false, true]) {
            for (const [index, args] of malformed.entries()) {
                const [reply] = await raw(`invalid-${split}-${index}`, args, split);
                expect(reply.result).toMatchObject({ outcome: 'not_sent' });
            }
        }
        expect(read).not.toHaveBeenCalled();
        expect(propose).not.toHaveBeenCalled();
        expect(count).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps independent advertised tools distinct by wire name across standalone and grouped actions', async () => {
        const { direct, run, execute, count } = ownWrites(BATCH);
        const args = { body: 'hello' };
        const group = (tool_slug: string) => ({ tools: [{ tool_slug, arguments: args }] });
        await direct('hyphen', 'send-mail', args);
        await direct('underscore', 'send_mail', args);
        await run(['uppercase', group('SEND_MAIL')]);
        await run(['hyphen-repeat', group('send-mail')]);
        await direct('uppercase-repeat', 'SEND_MAIL', args);
        expect(execute.mock.calls.map((call) => call[2])).toEqual(['send-mail', 'send_mail', BATCH]);
        expect(count).toHaveBeenCalledTimes(3);
    });

    it('uses the actual wire slug for an unsplit batch, including whitespace', async () => {
        const { direct, run, execute } = ownWrites(BATCH);
        const padded = { tools: [{ ...a, tool_slug: ' CUSTOM_CREATE_ITEM ' }] };
        await direct('padded', BATCH, padded);
        await run(['trimmed', padded]);
        await direct('trimmed-repeat', BATCH, same);
        expect(execute.mock.calls.map((call) => call[3])).toEqual([padded, same]);
    });

    it.each(['direct', 'split'])('releases the make count after a verified %s RPC rejection, keeping unconfirmed calls held', async (path) => {
        const { direct, run, count, execute } = ownWrites(BATCH);
        const release = vi.fn();
        count.mockResolvedValue({ kind: 'run', release } as never);
        execute.mockResolvedValueOnce({ error: 'Tool error: Invalid params', outcome: 'failed' } as never);
        const call = (id: string) => path === 'direct' ? direct(id, BATCH, same) : run([id, same]);
        const [refused] = await call('invalid-params');
        expect(refused.result.outcome).toBe('failed');
        expect(release).toHaveBeenCalledTimes(1);
        const [ambiguous] = await call('unconfirmed');
        expect(ambiguous.result.outcome).toBe('uncertain');
        await call('unconfirmed-repeat');
        expect(count).toHaveBeenCalledTimes(2);
        expect(execute).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('records a matched tool failure but holds the write and its make count when it might have run', async () => {
        const { direct, run, count, execute, settle } = ownWrites(BATCH);
        const release = vi.fn();
        count.mockResolvedValue({ kind: 'run', release } as never);
        // These answers have identical words. Only the second is a tool result with isError.
        const toolError = { error: 'Tool error: Invalid params', outcome: 'failed' };
        vi.spyOn(MCPConnector, 'mayHaveExecuted').mockImplementation((answer) => answer === toolError);
        execute.mockResolvedValueOnce({ ...toolError } as never).mockResolvedValueOnce(toolError as never);
        const call = (id: string) => direct(id, a.tool_slug, a.arguments);
        const [refusal] = await call('refused');
        expect(refusal.result.outcome).toBe('failed');
        expect(release).toHaveBeenCalledTimes(1);
        const [first] = await call('may-have-run');
        expect(first.result.outcome).toBe('uncertain');
        const [again] = await call('new-id');
        expect(again.result.outcome).toBe('uncertain');
        const [group] = await run(['new-batch', { tools: [a, b] }]);
        expect(group.result.outcome).toBe('uncertain');
        expect(settle).toHaveBeenCalledWith('b1', 'own1', 'may-have-run', { ownUse: true, outcome: 'failed' });
        expect(settle).toHaveBeenCalledTimes(2);
        expect(count).toHaveBeenCalledTimes(2);
        expect(execute).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('retains a joined own write after isError while the hosted lookup still runs', async () => {
        const { run, count, execute, settle, askedOf } = ownWrites(SEARCH);
        const release = vi.fn();
        count.mockResolvedValue({ kind: 'run', release } as never);
        const toolError = { error: 'Tool error: Save failed', outcome: 'failed' };
        vi.spyOn(MCPConnector, 'mayHaveExecuted').mockImplementation((answer) => answer === toolError);
        execute.mockImplementation(async (serverId) => serverId === 'own1' ? toolError as never : text({ successful: true, data: { results: [] } }) as never);
        const args = { queries: [{ use_case: 'items' }] };
        await run(['first', args]);
        await run(['second', args]);
        expect(askedOf().filter((id) => id === 'own1')).toHaveLength(1);
        expect(askedOf().filter((id) => id === 'g1')).toHaveLength(2);
        expect(settle).toHaveBeenCalledWith('b1', 'own1', 'first:own1', { ownUse: true, outcome: 'failed' });
        expect(count).toHaveBeenCalledTimes(1);
        expect(release).not.toHaveBeenCalled();
    });

    it.each(['direct', 'split'])('guards each uncertain action from a %s batch across regrouping and standalone calls', async (path) => {
        const { run, direct, count, askedOf } = ownWrites(BATCH);
        const group = { tools: [a, b] };
        if (path === 'direct') await direct('first', BATCH, group);
        else await run(['first', group]);
        const alias = create(JSON.stringify({ data: { b: 2, a: 1 }, name: 'item' }));
        for (const [i, tools] of [[a], [b, a], [a, c], [c, alias], [alias]].entries()) {
            const [reply] = await run([`again-${i}`, { tools, thought: 'new plan', session_id: 'new-session' }]);
            expect(reply.result.outcome).toBe('uncertain');
        }
        const [single] = await direct('single', a.tool_slug, a.arguments);
        expect(single.result.outcome).toBe('uncertain');
        const [subset] = await direct('subset', BATCH, { tools: [b] });
        expect(subset.result.outcome).toBe('uncertain');
        expect(askedOf()).toEqual(['own1']);
        expect(count).toHaveBeenCalledTimes(1);
        // C was never sent and remains available.
        await direct('fresh', c.tool_slug, c.arguments);
        expect(askedOf()).toEqual(['own1', 'own1']);
    });

    it('keeps a standalone uncertain action out of a later batch', async () => {
        const { run, direct, count, askedOf } = ownWrites(BATCH);
        await direct('single', a.tool_slug, a.arguments);
        const [again] = await run(['batch', { tools: [b, a] }]);
        expect(again.result.outcome).toBe('uncertain');
        expect(askedOf()).toEqual(['own1']);
        expect(count).toHaveBeenCalledTimes(1);
    });

    it('claims overlapping groups before counting and never shares a different group’s result', async () => {
        const { run, count, execute } = ownWrites(BATCH);
        const replies = await run(['ab', { tools: [a, b] }], ['ca', { tools: [c, a] }]);
        expect(replies.map((reply) => reply.result.outcome)).toEqual(['uncertain', 'uncertain']);
        expect(replies[0].result.error).not.toEqual(replies[1].result.error);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(count).toHaveBeenCalledTimes(1);
    });

    it.each(['direct', 'split'])('protects confirmed and unresolved writes separately after a partial %s reply', async (path) => {
        const { run, direct, execute } = ownWrites(BATCH);
        const group = { tools: [a, b] };
        const partial = { error: 'Only A was confirmed.', outcome: 'uncertain' };
        execute.mockResolvedValueOnce(partial as never);
        vi.spyOn(MCPConnector, 'batchActionOutcomesOf').mockReturnValueOnce(['succeeded', 'uncertain']);
        if (path === 'direct') await direct('first', BATCH, group);
        else await run(['first', group]);
        const [unresolved] = await run(['unresolved', { tools: [b] }]);
        expect(unresolved.result).toMatchObject({ outcome: 'uncertain' });
        const [unresolvedDirect] = await direct('unresolved-direct', BATCH, { tools: [b] });
        expect(unresolvedDirect.result).toMatchObject({ outcome: 'uncertain' });
        expect(execute).toHaveBeenCalledTimes(1);
        execute.mockResolvedValue(text({ successful: true, data: { results: [{ index: 0, successful: true }] } }) as never);
        await run(['confirmed', same]);
        const [duplicate] = await direct('again', BATCH, same);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(duplicate.result).toMatchObject({ outcome: 'not_sent' });
        expect(duplicate.result.error).toContain('already finished');
        await run(['unrelated', { tools: [c] }]);
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('does not count or dispatch the same normalized write again when another App is added to the batch', async () => {
        const { run, askedOf, count } = ownWrites(BATCH);
        const [first] = await run(['call-1', same]);
        expect(first.result.outcome).toBe('uncertain');
        const repeat = create(JSON.stringify({ data: { b: 2, a: 1 }, name: 'item' }));
        const [again] = await run(['call-2', { tools: [repeat, { tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }] }]);
        expect(again.result.summary).toContain('Not sure');
        expect(askedOf()).toEqual(['own1', 'g1']);
        expect(count).toHaveBeenCalledTimes(1);
        await run(['call-3', { tools: [create({ name: 'another' })] }]);
        expect(askedOf()).toEqual(['own1', 'g1', 'own1']);
    });

    it('joins parallel copies and stops a new id after an uncertain own action inside a successful envelope', async () => {
        const { run, execute, count } = ownWrites(BATCH);
        execute.mockImplementation(async () => text({ successful: false }) as never);
        const replies = await run(['a', same], ['b', same]);
        expect(replies[0].result).toEqual(replies[1].result);
        const [again] = await run(['c', same]);
        expect(again.result).toMatchObject({ outcome: 'uncertain' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(count).toHaveBeenCalledTimes(1);
    });

    it('claims a group judged action by action before its makes are counted, so a copy in the same reply never reaches the count', async () => {
        const { run, count, execute } = ownWrites(BATCH, 'rightAway', 'appActions');
        const replies = await run(['a', same], ['b', same]);
        expect(count).toHaveBeenCalledTimes(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(replies[0].result).toEqual(replies[1].result);
    });

    it('guards the actions that were really sent when the count held one back, never the one that was not', async () => {
        const { run, count, execute } = ownWrites(BATCH, 'rightAway', 'appActions');
        count.mockResolvedValueOnce({ kind: 'result', result: { status: 'waiting_for_ok', message: 'Over the limit: a card.' } } as never);
        // A waits on a card; only B goes, and its answer is not sure
        await run(['first', { tools: [a, b] }]);
        expect(execute).toHaveBeenCalledTimes(1);
        expect((execute.mock.calls[0][3] as { tools: unknown[] }).tools).toEqual([b]);
        // B is guarded, A is not (it was never sent)
        const [again] = await run(['second', { tools: [b] }]);
        expect(again.result).toMatchObject({ outcome: 'uncertain' });
        expect(execute).toHaveBeenCalledTimes(1);
        await run(['third', { tools: [a] }]);
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('still asks the hosted search when an owner’s tool of the same name may have made something', async () => {
        const { run, askedOf, count } = ownWrites(SEARCH);
        const args = { queries: [{ use_case: 'items' }] };
        await run(['search-1', args]);
        await run(['search-2', args]);
        expect(askedOf().filter((id) => id === 'own1')).toHaveLength(1);
        expect(askedOf().filter((id) => id === 'g1')).toHaveLength(2);
        expect(count).toHaveBeenCalledTimes(1);
    });
});

describe('a batch on a Brick with Gmail and Calendar, after its actions were found', () => {
    it('asks first for a calendar create, update and delete on one Calendar card, and runs only the lookup right away', async () => {
        const { callTool, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        const [batched] = await callTool(BATCH, {
            tools: [
                { tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} },
                { tool_slug: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Lunch' } },
                { tool_slug: 'GOOGLECALENDAR_UPDATE_EVENT', arguments: { id: 'e1' } },
                { tool_slug: 'GOOGLECALENDAR_DELETE_EVENT', arguments: { id: 'e2' } },
            ],
            thought: 'organising the week',
        });
        // Only the lookup runs, through Calendar; the three writes wait on one card of Calendar's own
        const sent = execute.mock.calls.flatMap((args: unknown[]) => (args[3] as { tools: Array<{ tool_slug: string }> }).tools.map((tool) => tool.tool_slug));
        expect(sent).toEqual(['GOOGLECALENDAR_EVENTS_LIST']);
        expect(execute.mock.calls.every((args: unknown[]) => args[0] === 'cal1')).toBe(true);
        expect(propose).toHaveBeenCalledTimes(1);
        const asked = (propose.mock.calls[0] as unknown[])[0] as { args: { tools: Array<{ tool_slug: string }> }; entry: ToolServerEntry };
        expect(asked.entry.serverId).toBe('cal1');
        expect(asked.args.tools.map((tool) => tool.tool_slug)).toEqual(['GOOGLECALENDAR_CREATE_EVENT', 'GOOGLECALENDAR_UPDATE_EVENT', 'GOOGLECALENDAR_DELETE_EVENT']);
        expect(batched.result).toMatchObject({ status: 'waiting_for_ok' });
    });

    it('never runs a calendar delete right away because Gmail’s delete is on, or the other way round', async () => {
        const gmail = gmailPolicy({ ...DEFAULTS, deletesOrSends: 'rightAway' });
        const { callTool, execute, propose } = twoApps(gmail, calendarPolicy());
        await callTool(BATCH, { tools: [{ tool_slug: 'GOOGLECALENDAR_DELETE_EVENT', arguments: { id: 'e2' } }, { tool_slug: 'GMAIL_DELETE_MESSAGE', arguments: { id: 'm1' } }] });
        expect(execute.mock.calls.map((args: unknown[]) => [args[0], (args[3] as { tools: Array<{ tool_slug: string }> }).tools.map((tool) => tool.tool_slug)])).toEqual([['g1', ['GMAIL_DELETE_MESSAGE']]]);
        expect(propose).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'GOOGLECALENDAR_DELETE_EVENT' }));
    });
});

describe('a session id that Calendar’s link does not know', () => {
    it('never sends a batch of actions again, whatever the refusal says: the answer is the refusal', async () => {
        const { service, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockImplementation(async (...args: unknown[]) => ((args[3] as Record<string, unknown>).session_id ? { error: 'Invalid session id: sess-g1' } : text({ successful: true, data: { ran: true } })) as never);
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        const [batched] = await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(batched.result)).toContain('Invalid session');
        expect(propose).not.toHaveBeenCalled();
    });

    it('takes the session id of the first App’s link out of the batch it sends to another App, and keeps it for the first App', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }, { tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }], session_id: 'sess-g1', thought: 'week' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        const sent = new Map(execute.mock.calls.map((args: unknown[]) => [args[0], args[3] as Record<string, unknown>]));
        expect(sent.get('g1')?.session_id).toBe('sess-g1');
        expect(sent.has('cal1')).toBe(true);
        expect('session_id' in (sent.get('cal1') as object)).toBe(false);
        // Nothing else of the batch changes
        expect(sent.get('cal1')?.thought).toBe('week');
        expect((sent.get('cal1')?.tools as unknown[]).length).toBe(1);
        // Each App's batch is sent once
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('follows the App whose link really gave the session id: with the first App not answering, the first App gets none and the other keeps it', async () => {
        const { callTool, execute } = twoApps(gmailPolicy(), calendarPolicy(), { failing: 'g1' });
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'events' }] });
        // Gmail did not answer, so the one session id the model gets is Calendar's
        expect(wrote(searched.result).data.session.id).toBe('sess-cal1');
        execute.mockClear();
        await callTool(BATCH, { tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }, { tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }], session_id: 'sess-cal1' });
        const sent = new Map(execute.mock.calls.map((args: unknown[]) => [args[0], args[3] as Record<string, unknown>]));
        expect('session_id' in (sent.get('g1') as object)).toBe(false);
        expect(sent.get('cal1')?.session_id).toBe('sess-cal1');
    });

    it('never says nothing was done for a tool’s own error, in whatever words it says that some of its actions ran', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockImplementation(async (...args: unknown[]) =>
            (args[0] === 'cal1'
                ? { error: 'Tool error: Invalid session. Action 1 completed.', outcome: 'failed' }
                : text({ successful: true, data: { results: [{ index: 0, tool_slug: 'GMAIL_FETCH_EMAILS', response: { successful: true } }] } })) as never
        );
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        const [batched] = await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }, { tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        const said = JSON.stringify(batched.result);
        expect(said).toContain('Not sure it was done');
        expect(said).not.toContain('Did not work, nothing was done');
    });

    it('shows the card of a write to another App without that App’s unknown session id, so the approved batch carries none', async () => {
        const { service, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Lunch' } }, { tool_slug: 'GOOGLECALENDAR_UPDATE_EVENT', arguments: { id: 'e1' } }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(propose).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(propose.mock.calls[0])).toContain('GOOGLECALENDAR_CREATE_EVENT');
        expect(JSON.stringify(propose.mock.calls[0])).not.toContain('sess-g1');
        expect(execute).not.toHaveBeenCalled();
    });

    it('keeps the session id for an App that is the first one, and for a person’s own server, which may take it as a real input', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        const own: ToolServerEntry = { ...CALENDAR, readyMade: false };
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [own] }]]);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        for (const args of execute.mock.calls) if (args[0] === 'cal1') expect((args[3] as Record<string, unknown>).session_id).toBe('sess-g1');
    });

    it('never retries a write that was not approved: it asks first, and nothing is sent', async () => {
        const { service, execute, propose } = twoApps(gmailPolicy(), calendarPolicy());
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GOOGLECALENDAR_DELETE_EVENT', arguments: { id: 'e2' } }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(propose).toHaveBeenCalledTimes(1);
        expect(execute).not.toHaveBeenCalled();
    });

    it('does not retry a failure that is not about the session', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockResolvedValue({ error: 'The link is not answering.' } as never);
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: JSON.stringify({ tools: [{ tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('is never tried again when the call may have run some of its actions, or threw, or is a person’s own server', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        const servers = new Map<string, ToolServerEntry>([[BATCH, { ...GMAIL, otherApps: [CALENDAR] }]]);
        const two = JSON.stringify({ tools: [{ tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: {} }, { tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', arguments: { id: 'again' } }], session_id: 'sess-g1' });
        // Two actions, one ran, and the top-level error says "session": a second try would run the first again
        execute.mockResolvedValue(text({ successful: false, error: 'Invalid session for one action', data: { results: [{ index: 0, tool_slug: 'GOOGLECALENDAR_EVENTS_LIST', response: { successful: true } }, { index: 1, error: 'Invalid session' }] } }) as never);
        await service['executeToolCalls']([{ id: 'c1', name: BATCH, arguments: two }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute).toHaveBeenCalledTimes(1);
        // A thrown error comes back as "MCP tool error": it may have been sent
        execute.mockClear();
        execute.mockRejectedValue(new Error('Invalid session in the transport'));
        await service['executeToolCalls']([{ id: 'c2', name: BATCH, arguments: two }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute).toHaveBeenCalledTimes(1);
        // A person's own server first under the name: session_id may be a real input, so it is never taken away
        execute.mockClear();
        execute.mockResolvedValue({ error: 'Invalid session id sess-g1' } as never);
        const own: ToolServerEntry = { botId: 'b1', serverId: 'own1', serverUrl: 'https://own.example/mcp', authType: 'none', serverName: 'My link', fingerprint: 'fp-own' };
        const ownRead = vi.fn(async (_bot: string, serverId: string) => (serverId === 'own1' ? ({ serverId: 'own1', kind: 'tools', state: 'notCheckedYet', policyRevision: 1, settings: DEFAULTS, tools: new Map() } as ServerPolicy) : gmailPolicy()));
        service['toolGate'] = new ToolGate({ read: ownRead } as never, { check: vi.fn(async () => ({ kind: 'allowed', allowed: true })) } as never, { canManageBotTools: async () => false });
        await service['executeToolCalls']([{ id: 'c3', name: SEARCH, arguments: JSON.stringify({ queries: [], session_id: 'sess-g1' }) }], undefined, undefined, new Map([[SEARCH, { ...own, otherApps: [] }]]) as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('is tried again without the session for a search too', async () => {
        const { callTool, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockImplementation(async (...args: unknown[]) => {
            const input = args[3] as { session_id?: string };
            return (input.session_id && args[0] === 'cal1' ? { error: 'Session not found' } : text({ successful: true, data: { results: [] } })) as never;
        });
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'events' }], session_id: 'sess-g1' });
        // Gmail knew it; Calendar did not and was asked again without it
        expect(execute.mock.calls.map((args: unknown[]) => [args[0], 'session_id' in (args[3] as object)])).toEqual([['g1', true], ['cal1', true], ['cal1', false]]);
        expect(JSON.stringify(searched.result)).not.toContain('did not answer');
    });
});

describe('a write approved on its card, when the link refuses the session id', () => {
    const refused = { error: 'Invalid session id sess-g1' };

    it('runs the approved batch once, even when the link refuses its session id: a repeated write is worse than a refused one', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockResolvedValueOnce(refused as never).mockResolvedValueOnce(text({ successful: true, data: { ran: true } }) as never);
        const batch = { tools: [{ tool_slug: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Lunch' } }, { tool_slug: 'GOOGLECALENDAR_UPDATE_EVENT', arguments: { id: 'e1' } }], session_id: 'sess-g1', thought: 'week' };
        const answer = await service.runApprovedTool('b1', CALENDAR, BATCH, batch, 'uuid-khalid', undefined, { heading: 'changesThings', callId: 'card-1' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect((execute.mock.calls[0][3] as { session_id?: string }).session_id).toBe('sess-g1');
        expect(JSON.stringify(answer)).toContain('Invalid session');
    });

    it('runs one approved action once: it carries no session id to refuse', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockResolvedValue(text({ successful: true, data: { ran: true } }) as never);
        const actionEntry = { ...CALENDAR, appAction: { slug: 'GOOGLECALENDAR_CREATE_EVENT', batchTool: BATCH } };
        await service.runApprovedTool('b1', actionEntry, 'GOOGLECALENDAR_CREATE_EVENT', { summary: 'Lunch' }, 'uuid-khalid', undefined, { heading: 'changesThings', callId: 'card-2' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect('session_id' in (execute.mock.calls[0][3] as object)).toBe(false);
    });

    it('never runs a second time', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockResolvedValue(refused as never);
        await service.runApprovedTool('b1', CALENDAR, BATCH, { tools: [{ tool_slug: 'GOOGLECALENDAR_CREATE_EVENT', arguments: {} }], session_id: 'sess-g1' }, 'uuid-khalid', undefined, { heading: 'changesThings', callId: 'card-3' });
        expect(execute).toHaveBeenCalledTimes(1);
    });
});

describe('what the review of #2152 found', () => {
    it('keeps an Off action out of a structured answer even when another App answers in prose', async () => {
        const { callTool, execute } = twoApps(gmailPolicy(DEFAULTS, { GMAIL_DELETE_MESSAGE: 'off' }), calendarPolicy());
        execute.mockImplementation(async (...args: unknown[]) => (args[0] === 'g1' ? text({ data: { results: [{ index: 1, primary_tool_slugs: ['GMAIL_DELETE_MESSAGE', 'GMAIL_FETCH_EMAILS'] }] } }) : 'Calendar found nothing.') as never);
        const [searched] = await callTool(SEARCH, { queries: [{ use_case: 'clean up' }] });
        const body = JSON.stringify(searched.result);
        expect(body).not.toContain('GMAIL_DELETE_MESSAGE');
        expect(body).toContain('GMAIL_FETCH_EMAILS');
        expect(body).toContain('Calendar found nothing.');
    });

    it('tries a single App’s search again without the session id of another App’s link', async () => {
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        execute.mockImplementation(async (...args: unknown[]) => ((args[3] as { session_id?: string }).session_id ? { error: 'Invalid session id sess-g1' } : text({ successful: true, data: { results: [] } })) as never);
        const servers = new Map<string, ToolServerEntry>([[SEARCH, CALENDAR]]);
        await service['executeToolCalls']([{ id: 'c1', name: SEARCH, arguments: JSON.stringify({ queries: [], session_id: 'sess-g1' }) }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(execute.mock.calls.map((args: unknown[]) => 'session_id' in (args[3] as object))).toEqual([true, false]);
    });

    it('counts a person’s own link search that makes things toward the Brick’s limit, as on the ordinary path', async () => {
        const own: ToolServerEntry = { botId: 'b1', serverId: 'own1', serverUrl: 'https://own.example/mcp', authType: 'none', serverName: 'My link', fingerprint: 'fp-own' };
        const ownPolicy: ServerPolicy = {
            serverId: 'own1',
            kind: 'tools',
            state: 'confirmed',
            policyRevision: 2,
            settings: DEFAULTS,
            tools: new Map<string, PolicyTool>([[SEARCH, { name: SEARCH, heading: 'makesNew', fingerprint: 'fp-own', suggestedHeading: 'makesNew', confirmed: true, setting: 'rightAway' }]]),
        };
        const { service, execute } = twoApps(gmailPolicy(), calendarPolicy());
        const read = vi.fn(async (_bot: string, serverId: string) => (serverId === 'own1' ? ownPolicy : serverId === 'cal1' ? calendarPolicy() : gmailPolicy()));
        service['toolGate'] = new ToolGate({ read } as never, { check: vi.fn(async () => ({ kind: 'allowed', allowed: true })) } as never, { canManageBotTools: async () => false });
        const check = vi.spyOn(service as never, 'checkHowMany' as never).mockResolvedValue({ kind: 'result', result: { status: 'waiting_for_ok' } } as never);
        const servers = new Map<string, ToolServerEntry>([[SEARCH, { ...own, otherApps: [GMAIL, CALENDAR] }]]);
        const [searched] = await service['executeToolCalls']([{ id: 'c1', name: SEARCH, arguments: '{"queries":[{"use_case":"events"}]}' }], undefined, undefined, servers as never, 'uuid-khalid', undefined, 'b1', 7);
        expect(check).toHaveBeenCalledTimes(1);
        expect(searched.result).toMatchObject({ status: 'waiting_for_ok' });
        expect(execute).not.toHaveBeenCalled();
    });
});
