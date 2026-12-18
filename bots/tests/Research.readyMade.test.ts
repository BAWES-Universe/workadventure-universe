/**
 * The person's own search key on a ready-made App (Orbit switches the Universe-paid copy off, so this copy is the one that runs). It must go
 * through the same research rules as every other search: one App at a time, another only after a confirmed failure, the steps line says
 * "Web search" and the owner's line says whose account paid, and the Brick never sees an App name for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { MCPConnector, type ToolServerEntry } from '../mcp/MCPConnector';
import { ToolGate } from '../mcp/ToolGate';
import type { PolicyTool, ServerPolicy } from '../mcp/ToolPolicy';
import type { ToolHeading } from '../mcp/ToolCatalog';
import { readyMadeResearch, researchOf, wasSkipped } from '../ai/Research';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
vi.mock('../ai/encryption', () => ({ decryptApiKey: (val: string | null | undefined) => val || null }));
vi.mock('dns/promises', () => ({ lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) }));
vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), isCancel: vi.fn(), isAxiosError: vi.fn() } }));

afterEach(() => {
    vi.restoreAllMocks();
});
beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

const BATCH = 'COMPOSIO_MULTI_EXECUTE_TOOL';
const EXA: ToolServerEntry = {
    botId: 'b1',
    serverId: 'x1',
    serverUrl: 'https://link.example',
    authType: 'none',
    serverName: 'Exa',
    connectionId: 'c1',
    readyMade: true,
    orbitUrl: 'https://orbit.example',
    fingerprint: 'fp-batch',
    title: 'Multi Execute Composio Tools',
};
const SERVERS = new Map<string, ToolServerEntry>([[BATCH, EXA]]);

function policy(): ServerPolicy {
    const rows: Array<[string, ToolHeading, string]> = [
        ['EXA_SEARCH', 'looksUp', 'Search'],
        ['EXA_ANSWER', 'looksUp', 'Answer'],
        ['TAVILY_SEARCH', 'looksUp', 'Search the web'],
        ['EXA_FIND_SIMILAR', 'looksUp', 'Find similar'],
    ];
    const tools = new Map<string, PolicyTool>(
        rows.map(([name, heading, title]) => [name, { name, title, heading, fingerprint: `row-${name}`, suggestedHeading: heading, confirmed: true, setting: null }])
    );
    return {
        serverId: 'x1',
        kind: 'appActions',
        state: 'confirmed',
        policyRevision: 9,
        settings: { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' },
        tools,
    };
}

function brick() {
    const memory: { userUuid: string; dmRoomId: string; playerName: string; instantTurn?: { tasks: unknown[]; research?: unknown } } = {
        userUuid: 'uuid-khalid',
        dmRoomId: '!dm:matrix.test',
        playerName: 'Khalid',
    };
    const service = new AIService({ getMemory: () => memory } as never, null!, '');
    const check = vi.fn(async () => ({ kind: 'allowed', allowed: true }));
    service['toolGate'] = new ToolGate({ read: async () => policy() } as never, { check } as never, { canManageBotTools: async () => false });
    service.useAppUse((async () => ({ allowed: true })) as never);
    service['noteBrick']('b1', { isDefault: false, ownerId: 'o1' }, 'Sam');
    service.useApprovals({ propose: vi.fn(), remembered: vi.fn(async () => false), settings: async () => ({ askBeforeMaking: null }) } as never);
    const execute = vi.spyOn(MCPConnector, 'executeToolCall').mockImplementation(async (...args: unknown[]) => [{ type: 'text', text: `ran ${JSON.stringify((args[3] as { tools: Array<{ tool_slug: string }> }).tools.map((t) => t.tool_slug))}` }] as never);
    return { service, execute, memory };
}

const batch = (...slugs: string[]) => ({ tools: slugs.map((slug) => ({ tool_slug: slug, arguments: { query: 'weather' } })), thought: 'searching' });
let n = 0;
const call = (service: AIService, args: unknown) =>
    service['executeToolCalls']([{ id: `c${++n}`, name: BATCH, arguments: JSON.stringify(args) }], undefined as never, undefined, SERVERS as never, 'uuid-khalid', undefined, 'b1', 7);
const sent = (execute: ReturnType<typeof vi.spyOn>) => execute.mock.calls.map((args: unknown[]) => (args[3] as { tools: Array<{ tool_slug: string }> }).tools.map((tool) => tool.tool_slug));

describe('which ready-made actions are a search', () => {
    it('knows the two research services by their action, and only on a ready-made App', () => {
        expect(readyMadeResearch(EXA, 'EXA_SEARCH')).toEqual({ app: 'exa', kind: 'sources' });
        expect(readyMadeResearch(EXA, 'TAVILY_SEARCH')).toEqual({ app: 'tavily', kind: 'web' });
        expect(readyMadeResearch(EXA, 'EXA_GET_CONTENTS')).toEqual({ app: 'exa', kind: 'pages' });
        expect(readyMadeResearch(EXA, 'GMAIL_FETCH_EMAILS')).toBeUndefined();
        expect(readyMadeResearch({ readyMade: false }, 'EXA_SEARCH')).toBeUndefined();
        expect(readyMadeResearch(undefined, 'EXA_SEARCH')).toBeUndefined();
    });
});

describe('a search with the person’s own key on a ready-made App', () => {
    it('shows the owner whose account paid, and the steps line says Web search, never the App', async () => {
        const { service, execute } = brick();
        const [result] = await call(service, batch('EXA_SEARCH'));
        expect(sent(execute)).toEqual([['EXA_SEARCH']]);
        expect(researchOf(result.result)).toEqual({ kind: 'sources', payer: 'own' });
        const steps = service['stepsOf']([{ id: 'c1', name: BATCH, arguments: JSON.stringify(batch('EXA_SEARCH')) }], SERVERS as never);
        expect(steps).toEqual([expect.objectContaining({ done: 'Web search', doing: 'Searching', search: true, group: 'research' })]);
        expect(JSON.stringify(steps)).not.toMatch(/exa|tavily/i);
    });

    it('does not let a second App run after the first succeeded, and says nothing ran', async () => {
        const { service, execute } = brick();
        await call(service, batch('EXA_SEARCH'));
        const [second] = await call(service, batch('TAVILY_SEARCH'));
        expect(sent(execute)).toEqual([['EXA_SEARCH']]);
        expect(wasSkipped(second.result)).toBe(true);
    });

    it('does not run two different Apps from one batch: the first one only', async () => {
        const { service, execute } = brick();
        const [result] = await call(service, batch('EXA_SEARCH', 'TAVILY_SEARCH'));
        expect(sent(execute)).toEqual([['EXA_SEARCH']]);
        expect(JSON.stringify(result.result)).toContain('Nothing ran for this request');
        expect(researchOf(result.result)).toEqual({ kind: 'sources', payer: 'own' });
    });

    it('lets the other App follow once the first is confirmed to have failed, and marks it as a fallback', async () => {
        const { service, execute } = brick();
        execute.mockImplementationOnce((async () => ({ error: 'The link did not answer.', outcome: 'failed' })) as never);
        await call(service, batch('EXA_SEARCH'));
        const [second] = await call(service, batch('TAVILY_SEARCH'));
        expect(sent(execute)).toEqual([['EXA_SEARCH'], ['TAVILY_SEARCH']]);
        expect(researchOf(second.result)).toEqual({ kind: 'web', payer: 'own', fallback: true });
    });

    it('does not try a third after the fallback also failed', async () => {
        const { service, execute } = brick();
        execute.mockImplementation((async () => ({ error: 'The link did not answer.', outcome: 'failed' })) as never);
        await call(service, batch('EXA_SEARCH'));
        await call(service, batch('TAVILY_SEARCH'));
        const [third] = await call(service, batch('EXA_ANSWER'));
        expect(sent(execute)).toEqual([['EXA_SEARCH'], ['TAVILY_SEARCH']]);
        expect(wasSkipped(third.result)).toBe(true);
    });

    it('keeps an ordinary line for a batch that holds more than searches', async () => {
        const { service } = brick();
        const mixed = batch('EXA_SEARCH', 'EXA_FIND_SIMILAR');
        const [result] = await call(service, mixed);
        expect(researchOf(result.result)).toBeUndefined();
        const steps = service['stepsOf']([{ id: 'c1', name: BATCH, arguments: JSON.stringify(mixed) }], SERVERS as never);
        expect(steps[0]).not.toMatchObject({ search: true });
    });
});
