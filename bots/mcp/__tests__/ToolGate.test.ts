/**
 * Tests for the one check right before a bot tool runs (game #1656): not-checked-yet servers keep working in text, an
 * unconfirmed or changed tool does not run for anyone but a manager (with a card), Off blocks, change and delete or send
 * need their permission whatever the setting, and Orbit not answering lets nothing through.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

import { CANNOT_CHECK_TOOL_LINE, ToolGate, type GateCall } from '../ToolGate';
import { ToolPolicyUnavailable, type PolicyTool, type ServerPolicy, type ToolSetting } from '../ToolPolicy';
import type { ToolHeading } from '../ToolCatalog';

const SETTINGS: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' };

function policy(overrides: Partial<Omit<ServerPolicy, 'tools'>> & { tools?: Array<[string, Partial<PolicyTool>]> } = {}): ServerPolicy {
    const { tools: given = [], ...rest } = overrides;
    const tools = new Map<string, PolicyTool>(
        given.map(([name, tool]) => [name, { name, fingerprint: 'fp', heading: 'looksUp', suggestedHeading: null, confirmed: true, setting: null, ...tool }])
    );
    return { serverId: 's1', kind: 'tools', state: 'confirmed', policyRevision: 7, settings: SETTINGS, ...rest, tools };
}

const MEMBER = { signedIn: true, identifier: 'mishari' };
const MANAGER = { signedIn: true, identifier: 'sara' };
const GUEST = { signedIn: false };

const call = (overrides: Partial<GateCall> = {}): GateCall => ({
    botId: 'b1',
    toolName: 'tool',
    serverId: 's1',
    fingerprint: 'fp',
    person: MEMBER,
    voice: false,
    ...overrides,
});

function gateFor(served: ServerPolicy | Error, options: { allowed?: (action: string) => boolean | 'cannot'; managers?: string[] } = {}) {
    const read = vi.fn(async () => {
        if (served instanceof Error) throw served;
        return served;
    });
    const check = vi.fn(async (_bot: string, action: string) => {
        const verdict = options.allowed ? options.allowed(action) : true;
        if (verdict === 'cannot') return { allowed: false, kind: 'cannot_check', line: "The bot can't check that right now. Try again soon." } as const;
        return verdict ? ({ allowed: true, kind: 'allowed' } as const) : ({ allowed: false, kind: 'refused', code: 'not_allowed', line: `You can't ${action} here.` } as const);
    });
    const canManageBotTools = vi.fn(async (_bot: string, identifier: string) => (options.managers ?? ['sara']).includes(identifier));
    const gate = new ToolGate({ read } as never, { check } as never, { canManageBotTools }, () => 1_000);
    return { gate, read, check, canManageBotTools };
}

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('a server that was never checked', () => {
    it('keeps working in text, as it does today', async () => {
        const { gate, check } = gateFor(policy({ state: 'notCheckedYet' }));
        expect(await gate.decide(call({ fingerprint: undefined }))).toEqual({ kind: 'run' });
        expect(check).not.toHaveBeenCalled();
    });

    it('is never used by voice', async () => {
        const { gate } = gateFor(policy({ state: 'notCheckedYet' }));
        const verdict = await gate.decide(call({ voice: true, toolTitle: 'Search' }));
        expect(verdict).toMatchObject({ kind: 'refuse', why: 'voice_unchecked' });
        expect((verdict as { line: string }).line).toContain('Search');
    });
});

describe('a confirmed tool', () => {
    it('runs right away when its heading is Right away', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'looksUp' }]] }));
        expect(await gate.decide(call())).toMatchObject({ kind: 'run', heading: 'looksUp', policyRevision: 7 });
    });

    it('asks first when its heading asks first, and names the heading, revision and tool as it is', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'changesThings', fingerprint: 'fp-9' }]] }));
        expect(await gate.decide(call({ fingerprint: 'fp-9' }))).toEqual({ kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 7, fingerprint: 'fp-9' });
    });

    it('is blocked when its heading is Off', async () => {
        const { gate } = gateFor(policy({ settings: { ...SETTINGS, makesNew: 'off' }, tools: [['tool', { heading: 'makesNew' }]] }), { managers: ['mishari'] });
        expect(await gate.decide(call({ toolTitle: 'Make image' }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('is blocked when Off even for a manager', async () => {
        const { gate } = gateFor(policy({ settings: { ...SETTINGS, makesNew: 'off' }, tools: [['tool', { heading: 'makesNew' }]] }));
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it("takes the tool's own choice over its heading's, both ways (a person's own App, like a ready-made App's actions)", async () => {
        const offOnItsOwn = gateFor(policy({ tools: [['tool', { heading: 'looksUp', setting: 'off' }]] }));
        expect(await offOnItsOwn.gate.decide(call())).toMatchObject({ kind: 'refuse', why: 'off' });
        const asksOnItsOwn = gateFor(policy({ tools: [['tool', { heading: 'looksUp', setting: 'asksFirst' }]] }));
        expect(await asksOnItsOwn.gate.decide(call())).toMatchObject({ kind: 'ask', heading: 'looksUp', notReviewed: false });
        const rightAwayOnItsOwn = gateFor(policy({ settings: { ...SETTINGS, changesThings: 'asksFirst' }, tools: [['tool', { heading: 'changesThings', setting: 'rightAway' }]] }));
        expect(await rightAwayOnItsOwn.gate.decide(call())).toMatchObject({ kind: 'run', heading: 'changesThings', policyRevision: 7, fingerprint: 'fp' });
        // Its permission still counts, whatever its own choice
        const noPermission = gateFor(policy({ tools: [['tool', { heading: 'changesThings', setting: 'rightAway' }]] }), { allowed: () => false });
        expect(await noPermission.gate.decide(call())).toMatchObject({ kind: 'refuse', why: 'no_permission' });
    });

    it('is not the tool that was confirmed when it changed since: it needs a review again', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'looksUp', fingerprint: 'old' }]] }));
        expect(await gate.decide(call({ fingerprint: 'new' }))).toMatchObject({ kind: 'refuse', why: 'changed' });
    });

    it('is not confirmed when what the tool is right now is not known', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'looksUp' }]] }));
        expect(await gate.decide(call({ fingerprint: undefined }))).toMatchObject({ kind: 'refuse' });
    });
});

describe('the two permissions', () => {
    it('stops a Member without "Have bots delete or send" from a delete tool, even on Right away', async () => {
        const { gate, check } = gateFor(policy({ settings: { ...SETTINGS, deletesOrSends: 'rightAway' }, tools: [['tool', { heading: 'deletesOrSends' }]] }), { allowed: (action) => action !== 'deleteOrSend' });
        const verdict = await gate.decide(call());
        expect(verdict).toEqual({ kind: 'refuse', why: 'no_permission', line: "You can't deleteOrSend here." });
        expect(check).toHaveBeenCalledWith('b1', 'deleteOrSend', MEMBER, undefined);
    });

    it('checks "change" for a tool that changes things, before it asks', async () => {
        const { gate, check } = gateFor(policy({ tools: [['tool', { heading: 'changesThings' }]] }), { allowed: (action) => action !== 'change' });
        expect(await gate.decide(call())).toMatchObject({ kind: 'refuse', why: 'no_permission' });
        expect(check).toHaveBeenCalledWith('b1', 'change', MEMBER, undefined);
    });

    it('does not ask for a permission when the tool only looks up or makes something', async () => {
        const { gate, check } = gateFor(policy({ tools: [['tool', { heading: 'makesNew' }]] }));
        await gate.decide(call());
        expect(check).not.toHaveBeenCalled();
    });

    it('refuses a guest, since Orbit says guests do not have them', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'deletesOrSends' }]] }), { allowed: () => false });
        expect(await gate.decide(call({ person: GUEST }))).toMatchObject({ kind: 'refuse', why: 'no_permission' });
    });

    it('lets nothing through when the permission can not be checked', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { heading: 'deletesOrSends' }]] }), { allowed: () => 'cannot' });
        expect(await gate.decide(call())).toEqual({ kind: 'refuse', why: 'cannot_check', line: CANNOT_CHECK_TOOL_LINE });
    });
});

describe('a tool nobody confirmed', () => {
    const unconfirmed = () => policy({ tools: [['tool', { confirmed: false, heading: null, suggestedHeading: 'changesThings' }]] });

    it('does not run for a member, who is told it needs a review', async () => {
        const { gate } = gateFor(unconfirmed());
        const verdict = await gate.decide(call({ toolTitle: 'Update issue' }));
        expect(verdict).toMatchObject({ kind: 'refuse', why: 'not_confirmed' });
        expect((verdict as { line: string }).line).toContain('Update issue');
    });

    it('does not run for a guest, and Orbit is not asked who manages', async () => {
        const { gate, canManageBotTools } = gateFor(unconfirmed());
        expect(await gate.decide(call({ person: GUEST }))).toMatchObject({ kind: 'refuse', why: 'not_confirmed' });
        expect(canManageBotTools).not.toHaveBeenCalled();
    });

    it('may be tried by a person who manages the bot, with a card every time', async () => {
        const { gate } = gateFor(unconfirmed());
        expect(await gate.decide(call({ person: MANAGER }))).toEqual({ kind: 'ask', heading: 'changesThings', notReviewed: true, policyRevision: 7, fingerprint: 'fp' });
    });

    it('takes the stricter heading when nothing says what it does', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { confirmed: false, heading: null, suggestedHeading: null }]] }));
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'ask', heading: 'deletesOrSends', notReviewed: true });
    });

    it('is not a way round a missing permission, even for a manager', async () => {
        const { gate } = gateFor(unconfirmed(), { allowed: () => false });
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'no_permission' });
    });

    it('still says ask for a voice bot: where a card can be shown is for the caller to say', async () => {
        const { gate } = gateFor(unconfirmed());
        expect(await gate.decide(call({ person: MANAGER, voice: true }))).toMatchObject({ kind: 'ask' });
    });

    it('is a tool Orbit does not know at all, treated the same way', async () => {
        const { gate } = gateFor(policy({ tools: [] }));
        expect(await gate.decide(call())).toMatchObject({ kind: 'refuse', why: 'not_confirmed' });
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'ask', notReviewed: true });
    });

    it('is a tool that was confirmed and changed: a manager may try it, others may not', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { fingerprint: 'old', heading: 'looksUp' }]] }));
        expect(await gate.decide(call({ fingerprint: 'new' }))).toMatchObject({ why: 'changed' });
        expect(await gate.decide(call({ fingerprint: 'new', person: MANAGER }))).toMatchObject({ kind: 'ask', notReviewed: true, fingerprint: 'new' });
    });

    it('does not let a manager try a tool turned off on its own', async () => {
        const { gate } = gateFor(policy({ tools: [['tool', { confirmed: false, heading: null, suggestedHeading: 'looksUp', setting: 'off' }]] }));
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it("does not let a tool's own choice open a heading that is turned off, for a tool nobody reviewed", async () => {
        const { gate } = gateFor(policy({ settings: { ...SETTINGS, deletesOrSends: 'off' }, tools: [['tool', { confirmed: false, heading: 'deletesOrSends', setting: 'rightAway', fingerprint: 'old' }]] }));
        expect(await gate.decide(call({ person: MANAGER, fingerprint: 'new' }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('does not let a manager try a tool whose heading is turned off', async () => {
        const { gate } = gateFor(policy({ settings: { ...SETTINGS, deletesOrSends: 'off' }, tools: [['tool', { confirmed: false, heading: null }]] }));
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('keeps who manages for a short while, not asking Orbit for every call', async () => {
        const { gate, canManageBotTools } = gateFor(unconfirmed());
        await gate.decide(call({ person: MANAGER }));
        await gate.decide(call({ person: MANAGER }));
        expect(canManageBotTools).toHaveBeenCalledTimes(1);
    });

    it('asks Orbit once when several tools are judged at the same moment', async () => {
        const { gate, canManageBotTools } = gateFor(unconfirmed());
        await Promise.all([gate.decide(call({ person: MANAGER })), gate.decide(call({ person: MANAGER })), gate.decide(call({ person: MANAGER }))]);
        expect(canManageBotTools).toHaveBeenCalledTimes(1);
    });
});

describe('when Orbit can not be asked', () => {
    it('lets nothing through if the policy can not be read', async () => {
        const { gate } = gateFor(new ToolPolicyUnavailable());
        expect(await gate.decide(call())).toEqual({ kind: 'refuse', why: 'cannot_check', line: CANNOT_CHECK_TOOL_LINE });
    });

    it('lets nothing through if who manages the bot can not be read', async () => {
        const served = policy({ tools: [['tool', { confirmed: false, heading: null }]] });
        const gate = new ToolGate({ read: async () => served } as never, { check: vi.fn() } as never, { canManageBotTools: async () => Promise.reject(new Error('down')) });
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'cannot_check' });
    });

    it('does not make every call that follows wait for an Orbit that is not answering about who manages the bot', async () => {
        const served = policy({ tools: [['tool', { confirmed: false, heading: null }]] });
        const clock = { now: 1_000 };
        const canManageBotTools = vi.fn(async () => Promise.reject(new Error('down')));
        const gate = new ToolGate({ read: async () => served } as never, { check: vi.fn() } as never, { canManageBotTools } as never, () => clock.now);
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'cannot_check' });
        clock.now += 1_000;
        expect(await gate.decide(call({ person: MANAGER }))).toMatchObject({ kind: 'refuse', why: 'cannot_check' });
        expect(canManageBotTools).toHaveBeenCalledTimes(1);
        // Once the pause is over it asks again, and takes the answer when Orbit is back
        clock.now += 10_000;
        canManageBotTools.mockResolvedValueOnce(true as never);
        await gate.decide(call({ person: MANAGER }));
        expect(canManageBotTools).toHaveBeenCalledTimes(2);
    });
});

describe('offers', () => {
    it('offers a tool that runs or asks, and not one that is refused', async () => {
        const served = policy({ settings: { ...SETTINGS, makesNew: 'off' }, tools: [['look', { heading: 'looksUp' }], ['edit', { heading: 'changesThings' }], ['make', { heading: 'makesNew' }]] });
        const { gate } = gateFor(served);
        expect(await gate.offers(call({ toolName: 'look' }))).toBe(true);
        expect(await gate.offers(call({ toolName: 'edit' }))).toBe(true);
        expect(await gate.offers(call({ toolName: 'make' }))).toBe(false);
    });
});

describe("a ready-made App's actions on a Brick (Ask, Do, Ignore)", () => {
    const APP_SETTINGS: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'asksFirst', deletesOrSends: 'asksFirst' };
    const gmail = (tools: Array<[string, Partial<PolicyTool>]> = [], settings = APP_SETTINGS) =>
        policy({
            kind: 'appActions',
            settings,
            tools: [
                ['GMAIL_FETCH_EMAILS', { heading: 'looksUp', title: 'Fetch emails', fingerprint: 'row-1' }],
                ['GMAIL_CREATE_EMAIL_DRAFT', { heading: 'makesNew', title: 'Create email draft', fingerprint: 'row-2' }],
                ['GMAIL_ADD_LABEL_TO_EMAIL', { heading: 'changesThings', title: 'Add label to email', fingerprint: 'row-3' }],
                ['GMAIL_REPLY_TO_THREAD', { heading: 'deletesOrSends', title: 'Reply to thread', fingerprint: 'row-4' }],
                ['GMAIL_DELETE_MESSAGE', { heading: 'deletesOrSends', title: 'Delete message', fingerprint: 'row-5' }],
                ...tools,
            ],
        });
    const batch = (...slugs: string[]) => ({ tools: slugs.map((slug) => ({ tool_slug: slug, arguments: { id: slug } })), thought: 'x' });
    const appCall = (overrides: Partial<GateCall> = {}) => call({ toolName: 'COMPOSIO_MULTI_EXECUTE_TOOL', fingerprint: 'fp-batch', botName: 'Sam', appName: 'Gmail', ...overrides });

    it('offers the batch tool and runs the link’s own lookups, never asking for a review', async () => {
        const { gate, check } = gateFor(gmail());
        expect(await gate.decide(appCall())).toMatchObject({ kind: 'run' });
        expect(await gate.decide(appCall({ toolName: 'COMPOSIO_SEARCH_TOOLS' }))).toMatchObject({ kind: 'run', heading: 'looksUp' });
        expect(await gate.decide(appCall({ toolName: 'UNIVERSE_CODE_JOB_START' }))).toMatchObject({ kind: 'run', heading: 'looksUp' });
        expect(await gate.decide(appCall({ toolName: 'COMPOSIO_MANAGE_CONNECTIONS' }))).toMatchObject({ kind: 'run', heading: 'changesThings' });
        // Lookups need no permission; changing the App's connection needs the person's "change"
        expect(check).toHaveBeenCalledTimes(1);
        expect(check.mock.calls[0][1]).toBe('change');
    });

    it('holds the link’s own tools to their heading: Off and the person’s permissions still count', async () => {
        const off = gateFor(gmail([], { ...APP_SETTINGS, changesThings: 'off' }));
        expect(await off.gate.decide(appCall({ toolName: 'COMPOSIO_MANAGE_CONNECTIONS' }))).toMatchObject({ kind: 'refuse', why: 'off' });
        expect(await off.gate.decide(appCall({ toolName: 'COMPOSIO_SEARCH_TOOLS' }))).toMatchObject({ kind: 'run' });
        const lookupsOff = gateFor(gmail([], { ...APP_SETTINGS, looksUp: 'off' }));
        expect(await lookupsOff.gate.decide(appCall({ toolName: 'UNIVERSE_CODE_JOB_START' }))).toMatchObject({ kind: 'refuse', why: 'off' });
        const { gate, check } = gateFor(gmail());
        check.mockResolvedValue({ allowed: false, kind: 'refused', code: 'not_allowed', line: "You can't change things here." });
        expect(await gate.decide(appCall({ toolName: 'COMPOSIO_MANAGE_CONNECTIONS' }))).toMatchObject({ kind: 'refuse', why: 'no_permission' });
    });

    it('asks first before reconnecting an App that already works, as Changes things says, and runs a plain connection check', async () => {
        const manage = (args?: unknown) => appCall({ toolName: 'COMPOSIO_MANAGE_CONNECTIONS', fingerprint: 'fp-connect', ...(args !== undefined ? { args } : {}) });
        const { gate } = gateFor(gmail());
        expect(await gate.decide(manage({ toolkits: ['gmail'], reinitiate_all: true }))).toMatchObject({ kind: 'ask', heading: 'changesThings', notReviewed: false, fingerprint: 'fp-connect' });
        expect(await gate.decide(manage({ toolkits: ['gmail'], reinitiate_all: 'true' }))).toMatchObject({ kind: 'ask', heading: 'changesThings' });
        // Inputs it can't read can't show it is only a check
        expect(await gate.decide(manage('reinitiate everything'))).toMatchObject({ kind: 'ask', heading: 'changesThings' });
        expect(await gate.decide(manage({ toolkits: ['gmail'] }))).toMatchObject({ kind: 'run', heading: 'changesThings' });
        expect(await gate.decide(manage({ toolkits: ['gmail'], reinitiate_all: false }))).toMatchObject({ kind: 'run' });
        expect(await gate.decide(manage({ toolkits: ['gmail'], reinitiate_all: 'false' }))).toMatchObject({ kind: 'run' });
        expect(await gate.decide(manage())).toMatchObject({ kind: 'run' });
        const rightAway = gateFor(gmail([], { ...APP_SETTINGS, changesThings: 'rightAway' }));
        expect(await rightAway.gate.decide(manage({ reinitiate_all: true }))).toMatchObject({ kind: 'run', heading: 'changesThings' });
        const off = gateFor(gmail([], { ...APP_SETTINGS, changesThings: 'off' }));
        expect(await off.gate.decide(manage({ reinitiate_all: true }))).toMatchObject({ kind: 'refuse', why: 'off' });
        const { gate: noRight, check } = gateFor(gmail());
        check.mockResolvedValue({ allowed: false, kind: 'refused', code: 'not_allowed', line: "You can't change things here." });
        expect(await noRight.decide(manage({ reinitiate_all: true }))).toMatchObject({ kind: 'refuse', why: 'no_permission' });
    });

    it('judges any other tool of the provider on the link as an unknown action: its name, else Deletes or sends out', async () => {
        const { gate } = gateFor(gmail());
        expect(await gate.decide(appCall({ toolName: 'COMPOSIO_REMOTE_WORKBENCH' }))).toMatchObject({ kind: 'ask', heading: 'deletesOrSends' });
        const off = gateFor(gmail([], { ...APP_SETTINGS, deletesOrSends: 'off' }));
        expect(await off.gate.decide(appCall({ toolName: 'COMPOSIO_REMOTE_WORKBENCH' }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('splits a batch: reads run, what asks first asks, what is Off is refused with its words', async () => {
        const off = gmail([], { ...APP_SETTINGS, deletesOrSends: 'asksFirst' });
        off.tools.get('GMAIL_DELETE_MESSAGE')!.setting = 'off';
        const { gate } = gateFor(off);
        const split = await gate.split(appCall({ args: batch('GMAIL_FETCH_EMAILS', 'GMAIL_REPLY_TO_THREAD', 'GMAIL_DELETE_MESSAGE') }));
        expect(split.kind).toBe('parts');
        const parts = (split as Extract<typeof split, { kind: 'parts' }>).parts;
        expect(parts.map((part) => [part.slug, part.decision.kind])).toEqual([
            ['GMAIL_FETCH_EMAILS', 'run'],
            ['GMAIL_REPLY_TO_THREAD', 'ask'],
            ['GMAIL_DELETE_MESSAGE', 'refuse'],
        ]);
        expect((parts[2].decision as { line: string }).line).toBe('Delete message is off for Sam in Gmail.');
        expect(parts[1].decision).toMatchObject({ heading: 'deletesOrSends', notReviewed: false, policyRevision: 7, fingerprint: 'fp-batch' });
    });

    it('takes an action’s own choice over its heading’s, both ways', async () => {
        const served = gmail();
        served.tools.get('GMAIL_REPLY_TO_THREAD')!.setting = 'rightAway';
        served.tools.get('GMAIL_FETCH_EMAILS')!.setting = 'asksFirst';
        const { gate } = gateFor(served);
        const split = (await gate.split(appCall({ args: batch('GMAIL_FETCH_EMAILS', 'GMAIL_REPLY_TO_THREAD') }))) as Extract<Awaited<ReturnType<ToolGate['split']>>, { kind: 'parts' }>;
        expect(split.parts.map((part) => part.decision.kind)).toEqual(['ask', 'run']);
    });

    it('judges an action with no row by its name, else as Deletes or sends out', async () => {
        const { gate } = gateFor(gmail([], { ...APP_SETTINGS, deletesOrSends: 'off' }));
        const split = (await gate.split(appCall({ args: batch('GMAIL_SEND_EMAIL', 'GMAIL_SOMETHING_NEW') }))) as Extract<Awaited<ReturnType<ToolGate['split']>>, { kind: 'parts' }>;
        expect(split.parts.map((part) => [part.heading, part.decision.kind])).toEqual([
            ['deletesOrSends', 'refuse'],
            ['deletesOrSends', 'refuse'],
        ]);
    });

    it('still needs the permission an action’s heading needs, whatever its setting', async () => {
        const served = gmail();
        served.tools.get('GMAIL_REPLY_TO_THREAD')!.setting = 'rightAway';
        const { gate } = gateFor(served, { allowed: (action) => action !== 'deleteOrSend' });
        const split = (await gate.split(appCall({ args: batch('GMAIL_FETCH_EMAILS', 'GMAIL_REPLY_TO_THREAD') }))) as Extract<Awaited<ReturnType<ToolGate['split']>>, { kind: 'parts' }>;
        expect(split.parts.map((part) => part.decision.kind)).toEqual(['run', 'refuse']);
        expect((split.parts[1].decision as { why: string }).why).toBe('no_permission');
    });

    it('never judges a batch inside a batch as an action', async () => {
        const { gate } = gateFor(gmail());
        const split = (await gate.split(appCall({ args: batch('COMPOSIO_MULTI_EXECUTE_TOOL') }))) as Extract<Awaited<ReturnType<ToolGate['split']>>, { kind: 'parts' }>;
        expect(split.parts[0].decision.kind).toBe('refuse');
    });

    it('refuses a batch with nothing in it, and leaves any other call whole', async () => {
        const { gate } = gateFor(gmail());
        expect(await gate.split(appCall({ args: { tools: [] } }))).toMatchObject({ kind: 'refuse' });
        expect(await gate.split(appCall({ toolName: 'COMPOSIO_SEARCH_TOOLS', args: {} }))).toEqual({ kind: 'whole' });
        const own = gateFor(policy());
        expect(await own.gate.split(appCall({ args: batch('GMAIL_FETCH_EMAILS') }))).toEqual({ kind: 'whole' });
    });

    it('judges a card of several actions again as a whole: any part that may not run now stops it', async () => {
        const served = gmail();
        const { gate } = gateFor(served);
        expect(await gate.decide(appCall({ args: batch('GMAIL_REPLY_TO_THREAD', 'GMAIL_ADD_LABEL_TO_EMAIL') }))).toMatchObject({ kind: 'ask', heading: 'deletesOrSends' });
        served.tools.get('GMAIL_ADD_LABEL_TO_EMAIL')!.setting = 'off';
        expect(await gate.decide(appCall({ args: batch('GMAIL_REPLY_TO_THREAD', 'GMAIL_ADD_LABEL_TO_EMAIL') }))).toMatchObject({ kind: 'refuse', why: 'off' });
    });

    it('judges one action saved on its own card by its slug', async () => {
        const { gate } = gateFor(gmail());
        expect(await gate.decide(appCall({ toolName: 'GMAIL_ADD_LABEL_TO_EMAIL' }))).toMatchObject({ kind: 'ask', heading: 'changesThings', fingerprint: 'fp-batch' });
        expect(await gate.decide(appCall({ toolName: 'GMAIL_FETCH_EMAILS' }))).toMatchObject({ kind: 'run', heading: 'looksUp' });
    });

    it('lets nothing through when Orbit can’t be asked', async () => {
        const { gate } = gateFor(new ToolPolicyUnavailable());
        expect(await gate.split(appCall({ args: batch('GMAIL_FETCH_EMAILS') }))).toMatchObject({ kind: 'refuse', decision: { why: 'cannot_check' } });
    });
});

describe('a GitHub change that may touch a workflow (Change workflow files, consensus 9 Dec 2026)', () => {
    const github = (settings: Record<ToolHeading, ToolSetting> = { ...SETTINGS, changesThings: 'rightAway' }, own: ToolSetting | null = null) =>
        policy({
            kind: 'appActions',
            settings,
            tools: [
                ['github_write_files', { heading: 'changesThings', title: 'Commit files', fingerprint: 'row-w', setting: own }],
                ['github_read_file', { heading: 'looksUp', title: 'Read a file', fingerprint: 'row-r' }],
            ],
        });
    const commit = (overrides: Partial<GateCall> = {}) =>
        call({ toolName: 'github_write_files', fingerprint: 'row-w', botName: 'Builder', appName: 'GitHub', args: { repo: 'acme/tools', files: [{ path: '.github/workflows/ci.yml', content: 'x' }] }, ...overrides });
    const gateWith = (served: ServerPolicy, answer: Awaited<ReturnType<NonNullable<ConstructorParameters<typeof ToolGate>[2]['checkGitHubWorkflows']>>> | Error) => {
        const checkGitHubWorkflows = vi.fn(async () => {
            if (answer instanceof Error) throw answer;
            return answer;
        });
        const gate = new ToolGate({ read: vi.fn(async () => served) } as never, { check: vi.fn(async () => ({ allowed: true, kind: 'allowed' })) } as never, { canManageBotTools: vi.fn(async () => false), checkGitHubWorkflows }, () => 1_000);
        return { gate, checkGitHubWorkflows };
    };

    it('makes ONE card that also asks about the workflow, whether Commit files itself runs right away or asks first', async () => {
        const runs = gateWith(github(), { ask: true });
        expect(await runs.gate.decide(commit())).toEqual({ kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 7, fingerprint: 'row-w', coversWorkflows: true });
        const asks = gateWith(github({ ...SETTINGS, changesThings: 'asksFirst' }), { ask: true });
        expect(await asks.gate.decide(commit())).toEqual({ kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 7, fingerprint: 'row-w', coversWorkflows: true });
        // Orbit is asked with the call as it is
        expect(runs.checkGitHubWorkflows).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'github_write_files', args: commit().args }));
    });

    it('keeps the action’s own choice when the change touches no workflow', async () => {
        expect(await gateWith(github(), { ask: false }).gate.decide(commit())).toMatchObject({ kind: 'run' });
        const asks = await gateWith(github({ ...SETTINGS, changesThings: 'asksFirst' }), { ask: false }).gate.decide(commit());
        expect(asks).toMatchObject({ kind: 'ask' });
        expect((asks as { coversWorkflows?: boolean }).coversWorkflows).toBeUndefined();
    });

    it('marks an asking call whose check Orbit could not finish; a call that runs right away, or a finished check, is as it was', async () => {
        const asks = await gateWith(github({ ...SETTINGS, changesThings: 'asksFirst' }), { ask: false, unchecked: true }).gate.decide(commit());
        expect(asks).toEqual({ kind: 'ask', heading: 'changesThings', notReviewed: false, policyRevision: 7, fingerprint: 'row-w', workflowUnchecked: true });
        expect((asks as { coversWorkflows?: boolean }).coversWorkflows).toBeUndefined();
        // Right away shows no card, and the run checks again (Orbit asks for its card then)
        expect(await gateWith(github(), { ask: false, unchecked: true }).gate.decide(commit())).toMatchObject({ kind: 'run' });
        // Absent (an older Orbit, or the check finished) is the normal path
        const done = await gateWith(github({ ...SETTINGS, changesThings: 'asksFirst' }), { ask: false }).gate.decide(commit());
        expect((done as { workflowUnchecked?: boolean }).workflowUnchecked).toBeUndefined();
    });

    it('refuses with Orbit’s words when nothing may run, and lets nothing through when Orbit can’t say', async () => {
        expect(await gateWith(github(), { ask: false, stop: 'Changing workflow files is off for Builder in GitHub. Nothing was changed.' }).gate.decide(commit())).toEqual({
            kind: 'refuse',
            why: 'off',
            line: 'Changing workflow files is off for Builder in GitHub. Nothing was changed.',
        });
        expect(await gateWith(github(), null).gate.decide(commit())).toEqual({ kind: 'refuse', why: 'cannot_check', line: CANNOT_CHECK_TOOL_LINE });
        expect(await gateWith(github(), new Error('down')).gate.decide(commit())).toMatchObject({ kind: 'refuse', why: 'cannot_check' });
    });

    it('asks Orbit nothing for a tool that changes no branch, for a tool only offered, or when the action is Off', async () => {
        const { gate, checkGitHubWorkflows } = gateWith(github({ ...SETTINGS, changesThings: 'rightAway' }, 'off'), { ask: true });
        expect(await gate.decide(commit())).toMatchObject({ kind: 'refuse', why: 'off' });
        expect(await gate.decide(call({ toolName: 'github_read_file', fingerprint: 'row-r', args: { repo: 'acme/tools', path: 'a' } }))).toMatchObject({ kind: 'run' });
        expect(await gate.offers(commit({ args: undefined }))).toBe(false);
        expect(checkGitHubWorkflows).not.toHaveBeenCalled();
    });

    it('keeps the decision as it was for a server that is not Universe’s own GitHub (a person’s own server may name its tools the same)', async () => {
        expect(await gateWith(github(), 'not_github').gate.decide(commit())).toMatchObject({ kind: 'run' });
        const asks = await gateWith(github({ ...SETTINGS, changesThings: 'asksFirst' }), 'not_github').gate.decide(commit());
        expect(asks).toMatchObject({ kind: 'ask' });
        expect((asks as { coversWorkflows?: boolean }).coversWorkflows).toBeUndefined();
    });

    it('keeps the decision when Orbit lets this person not use the App at all: Orbit refuses the run itself the same way', async () => {
        expect(await gateWith(github(), 'not_allowed').gate.decide(commit())).toMatchObject({ kind: 'run' });
    });
});

describe('words said out loud (#2004)', () => {
    const open: Record<ToolHeading, ToolSetting> = { looksUp: 'rightAway', makesNew: 'rightAway', changesThings: 'rightAway', deletesOrSends: 'rightAway' };
    const args = { to: 'ali' };

    it('runs what changes things when the owner put that heading on Right away (it starts on Asks first)', async () => {
        const { gate } = gateFor(policy({ settings: open, tools: [['tool', { heading: 'changesThings' }]] }));
        const update = { toolTitle: 'Update a record' };
        expect(await gate.decide(call({ spoken: true, ...update, args: { name: 'x' } }))).toMatchObject({ kind: 'run', heading: 'changesThings', fromSpeech: true });
        // Not what names someone it goes to (SaidBack.ts)
        expect(await gate.decide(call({ spoken: true, ...update, args }))).toMatchObject({ kind: 'ask', heading: 'changesThings' });
        // Nor what is not known to be a plain change: nothing in its name says what it does
        expect(await gate.decide(call({ spoken: true, args: { name: 'x' } }))).toMatchObject({ kind: 'ask', heading: 'changesThings' });
    });

    // “Makes new things” starts on Right away, so on its own it says nothing about the owner
    it.each(['makesNew', 'deletesOrSends'] as const)('asks on a card for what %s, set to run right away', async (heading) => {
        const { gate } = gateFor(policy({ settings: open, tools: [['tool', { heading }]] }));
        expect(await gate.decide(call({ spoken: true, args }))).toEqual({ kind: 'ask', heading, notReviewed: false, policyRevision: 7, fingerprint: 'fp' });
        expect(await gate.decide(call({ args }))).toMatchObject({ kind: 'run', heading });
        // Only offered to the model, not called: nothing to hold
        expect(await gate.decide(call({ spoken: true }))).toMatchObject({ kind: 'run' });
    });

    it('looks things up as before, and never uses a server that was not checked', async () => {
        const { gate } = gateFor(policy({ settings: open, tools: [['tool', { heading: 'looksUp' }]] }));
        expect(await gate.decide(call({ spoken: true, toolTitle: 'Get a record', args }))).toMatchObject({ kind: 'run', heading: 'looksUp' });
        const unchecked = gateFor(policy({ state: 'notCheckedYet' }));
        expect(await unchecked.gate.decide(call({ spoken: true, args }))).toMatchObject({ kind: 'refuse', why: 'voice_unchecked' });
    });

    it("asks for each action of a ready-made App's batch that does something", async () => {
        const served = policy({ kind: 'appActions', settings: open, tools: [['GMAIL_SEND_EMAIL', { heading: 'deletesOrSends' }], ['GMAIL_FETCH_EMAILS', { heading: 'looksUp' }]] });
        const { gate } = gateFor(served);
        const batch = call({ toolName: 'COMPOSIO_MULTI_EXECUTE_TOOL', spoken: true, args: { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: {} }, { tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {} }] } });
        const split = await gate.split(batch);
        expect(split.kind === 'parts' && split.parts.map((part) => part.decision.kind)).toEqual(['ask', 'run']);
        const typed = await gate.split({ ...batch, spoken: false });
        expect(typed.kind === 'parts' && typed.parts.map((part) => part.decision.kind)).toEqual(['run', 'run']);
        expect(await gate.decide(batch)).toMatchObject({ kind: 'ask', heading: 'deletesOrSends' });
    });
});
