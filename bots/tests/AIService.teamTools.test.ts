import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../matrix/uploadAttachment', () => ({ uploadAttachmentWithLink: vi.fn(async () => ({ location: 'https://files.test/made.md' })) }));

import { AIService } from '../ai/AIService';
import { BOT_LIMIT_DEFAULTS } from '../ai/types';
import { isOwnUpload } from '../services/OurUploads';

/** One reply of a shared Brick's team chat, with a model that calls what each round says and an Orbit that records what it is asked. */
function team(rounds: Array<Array<{ name: string; args: Record<string, unknown> | string | null }> | string | Error>, metadata: Record<string, unknown> = {}) {
    const orbit = {
        isConfigured: () => true,
        checkReplyAllowance: vi.fn(async () => ({ allowed: true })),
        instantTools: vi.fn(async () => ({ ready: true, reason: null, tools: [{ name: 'EXA_SEARCH', toolkit: 'exa', description: 'Searches.', inputSchema: { type: 'object', properties: { query: {} } }, fromMicros: 7000, app: 'Exa', kind: 'research', strength: 'Papers' }] })),
        instantRun: vi.fn(async () => ({ status: 'done', data: { hits: ['one'] }, chargedMicros: 7000 })),
        openTaskReceipt: vi.fn(async () => ({ link: '[What it used](#usage=abc)', paidBy: 'Paid by you' })),
        renewTaskReceipt: vi.fn(async () => null),
        closeTaskReceipt: vi.fn(async () => true),
        makeArtifact: vi.fn(async () => ({ artifact: { id: '11111111-2222-4333-8444-555555555555', title: 'Plan', kind: 'page', latestVersion: 1, makerName: 'Social' }, version: { number: 1 }, hidden: false })),
        listArtifactsInChat: vi.fn(async () => ({ artifacts: [], hidden: false })),
    };
    const ai = new AIService(null!, null!, '');
    const inner = ai as unknown as Record<string, any>;
    inner.adminApiService = orbit;
    vi.spyOn(inner, 'resolveProvider').mockResolvedValue({ resting: false, source: 'universe-ai', config: { providerId: 'p', limits: BOT_LIMIT_DEFAULTS } } as never);
    const usage = vi.spyOn(inner, 'trackUsage').mockResolvedValue(undefined as never);
    const seen: Array<{ system: string; tools: string[]; steps: string }> = [];
    let round = 0;
    vi.spyOn(inner, 'meteredStream').mockImplementation((async function* (...args: any[]) {
        const [, , system, , , tools, , , replySteps] = args;
        seen.push({ system, tools: (tools ?? []).map((tool: any) => tool.function.name), steps: JSON.stringify(replySteps ?? null) });
        const next = rounds[round++];
        // Each call adds its own cost to the ledger it is handed, as the real one does
        args[0].add({ cost: { basis: 'priced', micros: 5, source: null, version: null }, usage: { inputTokens: 7, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 3, reasoningTokens: 0 } });
        if (next instanceof Error) throw next;
        if (typeof next === 'string') yield { content: next };
        else for (const [i, call] of (next ?? []).entries()) yield { toolCalls: [{ id: `c${round}-${i}`, name: call.name, arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args) }] };
        yield { done: true, metadata: typeof next === 'string' ? {} : metadata };
    }) as never);
    const ask = () => ai.runTeamReply({ botId: 'bot1', providerId: 'p', askerUuid: 'uuid-omar', askerName: 'Omar', roomId: '!team:matrix.test', system: 'You are Social.', user: 'Omar says now:\nfind it' });
    return { ai, orbit, seen, ask, usage };
}

beforeEach(() => {
    vi.stubEnv('BOT_ARTIFACTS_ENABLED', 'true');
});

describe('the tools of a team chat reply', () => {
    it('runs an Instant App for whoever asked, on their own receipt, and closes it', async () => {
        const t = team([[{ name: 'instant_app_exa_search', args: { query: 'autumn' } }], 'Found one, with Exa.']);
        expect(await t.ask()).toEqual({ text: 'Found one, with Exa.' });
        expect(t.orbit.instantTools).toHaveBeenCalledWith('bot1', 'uuid-omar');
        expect(t.seen[0].tools).toEqual(expect.arrayContaining(['read_web_page', 'instant_app_exa_search', 'make_file', 'make_artifact', 'change_artifact']));
        expect(t.seen[0].system).toContain("Omar's own Instant Apps credit");
        expect(t.orbit.openTaskReceipt).toHaveBeenCalledWith('bot1', 'uuid-omar', expect.objectContaining({ category: 'apps', team: true }));
        expect(t.orbit.instantRun).toHaveBeenCalledWith('bot1', expect.objectContaining({ requesterKey: 'uuid-omar', team: true, tool: 'EXA_SEARCH', arguments: { query: 'autumn' } }));
        expect(t.orbit.closeTaskReceipt).toHaveBeenCalledWith('bot1', 'uuid-omar', expect.objectContaining({ state: 'done' }));
        // The receipt's link is the asker's alone: the chat is never given it
        expect(t.seen[1].steps).not.toContain('#usage=abc');
    });

    it("never tells the team what a spending rule of theirs says", async () => {
        const t = team([[{ name: 'instant_app_exa_search', args: { query: 'a' } }], [{ name: 'instant_app_exa_search', args: { query: 'b' } }], 'Stopped.']);
        t.orbit.instantRun.mockResolvedValueOnce({ status: 'refused', reason: 'rule', message: 'No more than $1 a month.', stop: true } as never);
        await t.ask();
        expect(t.orbit.instantRun).toHaveBeenCalledTimes(1);
        expect(t.seen[2].steps).toContain("spending rule of Omar's");
        expect(t.seen[2].steps).not.toContain('$1');
    });

    it('offers no Instant App when Orbit offers this person none', async () => {
        const t = team(['Hello.']);
        t.orbit.instantTools.mockResolvedValueOnce({ ready: true, reason: null, tools: [] });
        await t.ask();
        expect(t.seen[0].tools).not.toContain('instant_app_exa_search');
        expect(t.seen[0].system).not.toContain('Instant Apps credit');
    });

    it('makes a file and a page in the team chat, and hands both back to be sent', async () => {
        const t = team([
            [
                { name: 'make_file', args: { name: 'Plan', format: 'md', content: '# Plan' } },
                { name: 'make_artifact', args: { title: 'Plan', kind: 'page', content: '<h1>Plan</h1>' } },
                { name: 'list_artifacts', args: {} },
            ],
            '',
        ]);
        expect(await t.ask()).toEqual({
            text: 'Here it is.',
            made: { files: [{ url: 'https://files.test/made.md', name: 'Plan.md', mimeType: 'text/markdown' }], artifacts: [expect.objectContaining({ id: '11111111-2222-4333-8444-555555555555', title: 'Plan' })] },
        });
        expect((t.orbit.makeArtifact.mock.calls as unknown[][])[0][0]).toEqual({ botId: 'bot1', chat: { kind: 'dm', ref: '!team:matrix.test' }, person: { signedIn: true, identifier: 'uuid-omar', name: 'Omar' } });
        // Read and listed as for a chat others read: never anyone's "Just you"
        expect(t.orbit.listArtifactsInChat).toHaveBeenCalledWith(expect.objectContaining({ everyoneHere: true }));
        expect(isOwnUpload('https://files.test/made.md', 'bot1', 'uuid-omar')).toBe(true);
    });
});

describe('a team reply whose tool calls are not whole', () => {
    it('saves and spends nothing from a reply cut off at its length limit', async () => {
        const t = team(
            [
                [
                    { name: 'instant_app_exa_search', args: { query: 'a' } },
                    { name: 'make_file', args: { name: 'Plan', format: 'md', content: '# Pl' } },
                    { name: 'make_artifact', args: { title: 'Plan', kind: 'page', content: '<h1>Pl' } },
                ],
                'It was too long.',
            ],
            { truncated: true }
        );
        expect(await t.ask()).toEqual({ text: 'It was too long.' });
        expect(t.orbit.instantRun).not.toHaveBeenCalled();
        expect(t.orbit.makeArtifact).not.toHaveBeenCalled();
        expect(t.seen[1].steps).toContain('nothing was saved');
    });

    it('keeps what an earlier call made when a later one has `null` for its arguments', async () => {
        const t = team([[{ name: 'make_file', args: { name: 'Plan', format: 'md', content: '# Plan' } }, { name: 'read_web_page', args: null }], '']);
        expect(await t.ask()).toMatchObject({ text: 'Here it is.', made: { files: [{ name: 'Plan.md' }] } });
    });

    it('keeps what an earlier call made when a later one has arguments beyond repair', async () => {
        const t = team([[{ name: 'make_file', args: { name: 'Plan', format: 'md', content: '# Plan' } }, { name: 'read_web_page', args: '{"url":"a"}{"url":"b"}' }], 'Done.']);
        expect(await t.ask()).toMatchObject({ made: { files: [{ name: 'Plan.md' }] } });
        expect(t.seen[1].steps).toContain('could not be read');
    });
});

describe("a tool with a team chat tool's name", () => {
    it.each([
        ['a Brick standing on a map', {}, undefined],
        ["a connected App's own", undefined, new Map([['read_team_chat', { serverName: 'Other', serverUrl: 'http://other.test', serverId: 's', botId: 'bot1', authType: 'none' }]])],
    ])('is not run as ours for %s', async (_what, botClient, servers) => {
        const t = team([]);
        const inner = t.ai as unknown as Record<string, any>;
        const ours = vi.spyOn(inner, 'runTeamChatToolCall');
        await inner.executeToolCalls([{ id: 'c1', name: 'read_team_chat', arguments: '{}' }], botClient, undefined, servers, 'uuid-omar', undefined, 'bot1', 7).catch(() => undefined);
        expect(ours).not.toHaveBeenCalled();
    });
});

describe('the usage of a team chat reply', () => {
    const counted = { tokensUsed: 10, promptTokens: 7, completionTokens: 3 };
    const listing = [{ name: 'list_artifacts', args: {} }];

    it('is one row for the whole answer, with every call added up', async () => {
        const t = team([listing, listing, 'Done.'], counted);
        await t.ask();
        expect(t.usage).toHaveBeenCalledTimes(1);
        expect(t.usage.mock.calls[0][2]).toMatchObject({ tokensUsed: 20, promptTokens: 14, completionTokens: 6, error: false });
        expect(t.usage.mock.calls[0][3]).toMatchObject({ micros: 15, usage: { inputTokens: 21, outputTokens: 9 } });
    });

    it('is one row marked as failed when a later call leaves the asker without an answer', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const t = team([listing, new Error('down')], counted);
        expect(await t.ask()).toEqual({ failed: true });
        expect(t.usage).toHaveBeenCalledTimes(1);
        expect(t.usage.mock.calls[0][2]).toMatchObject({ tokensUsed: 10, error: true });
    });
});
