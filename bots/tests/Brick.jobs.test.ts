import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import type { BrickNote } from '../ai/BrickTools';
import { finishJobsReply, jobsToolDefinitions, showJobs, SHOW_JOBS_TOOL, SIDE_BY_SIDE } from '../ai/BrickJobs';
import { COMPUTER_CONTROL_TOOLS } from '../ai/ComputerControlTools';
import { ConfirmationQueue, COMPUTER_TOOL, computerToolsNote } from '../ai/ComputerTools';
import { type JobNote, jobLine } from '../ai/JobStatusLine';
import { OFFER_FILE_TOOL } from '../mcp/ComputerFileCard';
import { MCPConnector } from '../mcp/MCPConnector';
import { ConversationMemory } from '../memory/ConversationMemory';
import { AdminApiService } from '../server/AdminApiService';
import { DmReplyService } from '../server/DmReplyService';
import { openToolGate } from './helpers/openToolGate';

vi.mock('../client/BotClient', () => ({ BotClient: vi.fn() }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

const owner = 'sample-owner';
const brick = { isDefault: false, ownerId: 'sample-account', ownerUuid: owner };
const person = { matrixUserId: '@alice:matrix.test', uuid: owner, isGuest: false, name: 'Alice' };
const roomId = '!room';
const card = { kind: 'jobs', at: expect.any(Number) };

function service() {
    const memory = { userUuid: owner, dmRoomId: roomId, isGuest: false, pendingBricks: [] as BrickNote[] };
    const admin = { isConfigured: () => true } as AdminApiService;
    const ai = openToolGate(new AIService({ getMemory: () => memory } as never, admin, ''));
    ai.noteBrick('bot', brick);
    for (const method of ['runComputerToolCall', 'runOfferFileCall', 'runComputerControlCall']) {
        vi.spyOn(ai as never, method as never).mockResolvedValue({ error: 'No job line' } as never);
    }
    const run = (names: string[], channel: 'world' | 'dm' = 'dm', present?: string[], forOthers = false) =>
        ai['executeToolCalls'](names.map((name, i) => ({ name, id: 'tc' + i, arguments: '{}' })), undefined, admin, new Map(), owner, undefined, 'bot', 7,
            undefined, undefined, false, undefined, undefined, present, false, forOthers, false, undefined, channel, undefined, undefined, { apps: new Map(), offered: new Set(names) });
    return { ai, memory, run, admin };
}

describe('the jobs card at actual tool dispatch', () => {
    it.each([COMPUTER_TOOL, OFFER_FILE_TOOL, ...COMPUTER_CONTROL_TOOLS, SHOW_JOBS_TOOL])('attaches even if %s produces no job line', async name => {
        const { run, memory } = service();
        await run([name]);
        expect(memory.pendingBricks).toEqual([card]);
    });

    it('registers show_jobs only for the signed-in owner in a private chat', async () => {
        vi.spyOn(MCPConnector, 'discoverToolsWithMapping').mockResolvedValue({ tools: [], toolServerMap: new Map() } as never);
        const { ai, admin } = service();
        const build = async (channel: 'world' | 'dm', identifier: string, signedIn = true) => {
            const { tools } = await ai['buildTools']('bot', undefined, admin, channel, undefined, { signedIn, identifier }, true);
            return tools.map(tool => tool.function.name);
        };
        expect(await build('dm', owner)).toContain('show_jobs');
        expect(await build('world', owner)).not.toContain('show_jobs');
        expect(await build('dm', 'visitor')).not.toContain('show_jobs');
        expect(await build('dm', owner, false)).not.toContain('show_jobs');
        expect(jobsToolDefinitions(owner, { signedIn: false, identifier: owner })).toEqual([]);
        expect(jobsToolDefinitions('temp-user', { signedIn: true, identifier: 'temp-user' })).toEqual([]);
    });

    it('never attaches in a group, nearby, to a visitor, or with a missing or guest identity', async () => {
        const { run, memory } = service();
        const names = [SHOW_JOBS_TOOL, COMPUTER_TOOL];
        await run(names, 'dm', ['someone']);
        await run(names, 'world');
        await run(names, 'dm', undefined, true);
        expect(memory.pendingBricks).toEqual([]);
        expect(showJobs(memory, owner, false)).toHaveProperty('error');
        for (const change of [{ userUuid: 'visitor' }, { dmRoomId: '' }, { isGuest: true }, { isGuest: undefined }]) {
            expect(showJobs({ ...memory, ...change }, owner, true)).toHaveProperty('error');
        }
        expect(memory.pendingBricks).toEqual([]);
    });

    it('deduplicates across tools and status lines and leaves every other card intact', async () => {
        const { run, memory } = service();
        const usage = { kind: 'usage', at: Date.now() } as const;
        memory.pendingBricks.push(usage);
        await run([COMPUTER_TOOL, SHOW_JOBS_TOOL, ...COMPUTER_CONTROL_TOOLS]);
        const { input } = turn('many', 'queued');
        await finishJobsReply({ ...input, bricks: memory.pendingBricks });
        expect(memory.pendingBricks).toEqual([usage, card]);
    });

    it('gives a wordless card a short answer without sending job details to the model', async () => {
        const { memory } = service();
        expect(showJobs(memory, owner, true)).toEqual({ shown: true, note: expect.stringContaining('do not repeat the rows') });
        const { input } = turn('silent');
        expect(await finishJobsReply({ ...input, confirmations: undefined, bricks: memory.pendingBricks, lines: [], words: '' })).toBe("Here's where things stand.");
        expect(await finishJobsReply({ ...input, confirmations: undefined, lines: [], words: '' })).toBe('');
        expect(input.bricks).toEqual([]);
    });

    it('covers jobs from notes, side-by-side facts and the real priority control', () => {
        const rules = computerToolsNote();
        expect(rules).toContain('Call show_jobs whenever you mention jobs from notes');
        expect(rules).toContain('working side by side, call show_jobs');
        expect(rules).toContain('chat, use Apps, read pages and files, and keep scheduled reminders, briefings and goal checks');
        expect(rules).toContain('Only one writing job runs at a time');
        expect(rules).toContain("Say if it's more urgent and I'll move it up.");
        expect(rules).toContain('use computer_job_first and confirm only a successful move');
    });
});

function orbit() {
    const told = new Set<string>();
    const jobsIntroduction = vi.fn(async (botId: string, _owner: string, action: 'read' | 'set'): Promise<'new' | 'told' | 'unknown'> => {
        if (action === 'set') told.add(botId);
        return told.has(botId) ? 'told' : 'new';
    });
    return { jobsIntroduction };
}
function turn(botId: string, state: JobNote['state'] = 'started', admin = orbit()) {
    const confirmations = new ConfirmationQueue();
    confirmations.add('job', async () => undefined, { state });
    const lines = confirmations.tell();
    const input = { admin, botId, brick, person, roomId, bricks: [] as BrickNote[], confirmations, lines, words: 'On it.' };
    return { input, lines, deliver: (id?: string) => confirmations.deliver(id) };
}

describe('the first delivered computer start', () => {
    it('hands a status-only job to the Matrix reply and sets the mark only when that event is kept', async () => {
        const dm = Object.create(DmReplyService.prototype) as DmReplyService;
        const memory = new ConversationMemory();
        const { input } = turn('integration');
        const { botId, admin, confirmations } = input;
        Object.assign(dm, {
            playerIds: new Map(), nextPlayerId: -1, loadedBots: new Set([botId]), botManager: { getBot: () => null },
            getBotConfig: async () => ({ botId, brick, name: 'Guide', aiProviderRef: 'p' }),
            shouldShowToolCalls: async () => false,
            aiService: {
                generateBotResponseStream: async function* (id: string, playerId: number) {
                    memory.getMemory(id, playerId)!.computerConfirmations = confirmations;
                    yield { content: 'On it.', done: true };
                },
                botLimitsFor: () => ({ fileTextChars: 2_000_000 }), readCharsFor: () => 50_000,
            },
            conversationMemory: memory, adminApiService: admin,
            conversationStorage: { startConversation: vi.fn(), addMessage: vi.fn(async () => undefined) },
            collectImageUrls: async () => [],
        });
        const result = await dm['replyNow'](botId, person, 'hello', [], { roomId });
        expect(result?.bricks).toEqual([card]);
        expect(result?.text).toContain(jobLine({ state: 'started' }));
        expect(result?.text).toContain('While it works I can keep chatting and use your Apps. Another computer job waits its turn.');
        result?.keep?.();
        expect(admin.jobsIntroduction).toHaveBeenCalledExactlyOnceWith(botId, owner, 'read');
        result?.keep?.('$accepted');
        expect(admin.jobsIntroduction).toHaveBeenLastCalledWith(botId, owner, 'set');
    });

    it.each(['queued', 'recovered', 'done', 'ended'] as const)('a %s line alone attaches a card without introducing or marking', async state => {
        const { input, lines, deliver } = turn(state, state);
        await finishJobsReply(input);
        await deliver('$event');
        expect(input.bricks).toEqual([card]);
        expect(lines).toEqual([jobLine({ state })]);
        expect(input.admin.jobsIntroduction).not.toHaveBeenCalled();
    });

    it('removes stale jobs markers and never reads a mark outside the owner chat', async () => {
        for (const change of [{ roomId: '' }, { person: { ...person, isGuest: true } }, { brick: null }, { brick: { ...brick, deleted: true } }, { brick: { ownerUuid: 'someone' } }]) {
            const { input } = turn('restricted');
            input.bricks.push({ kind: 'jobs', at: Date.now() });
            await finishJobsReply({ ...input, ...change });
            expect(input.bricks).toEqual([]);
            expect(input.admin.jobsIntroduction).not.toHaveBeenCalled();
        }
    });

    it('uses the same Orbit mark on two devices, only after delivery, separately for each Brick', async () => {
        const admin = orbit();
        for (const [id, delivered, introduced] of [['one', false, true], ['one', true, true], ['one', true, false], ['two', true, true]] as const) {
            const { input, lines, deliver } = turn(id, 'started', admin);
            await finishJobsReply(input);
            expect(lines.filter(line => line === SIDE_BY_SIDE)).toHaveLength(introduced ? 1 : 0);
            await deliver(delivered ? '$accepted' : undefined);
        }
        expect(admin.jobsIntroduction.mock.calls.filter(([, , action]) => action === 'set')).toEqual([['one', owner, 'set'], ['two', owner, 'set']]);
    });

    it('suppresses an overlapping read of the same mark', async () => {
        const first = turn('overlap');
        const second = turn('overlap');
        await Promise.all([finishJobsReply(first.input), finishJobsReply(second.input)]);
        expect([...first.lines, ...second.lines].filter(line => line === SIDE_BY_SIDE)).toHaveLength(1);
    });

    it('fails closed for an unreadable mark and checks again at the next start', async () => {
        const admin = orbit();
        admin.jobsIntroduction.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('unknown');
        for (const introduced of [false, false, true]) {
            const { input, lines, deliver } = turn('outage', 'started', admin);
            await finishJobsReply(input);
            await deliver('$accepted');
            expect(lines.includes(SIDE_BY_SIDE)).toBe(introduced);
        }
        expect(admin.jobsIntroduction).toHaveBeenCalledTimes(4);
    });

    it('retries an unconfirmed write on the next turn without saying the line again', async () => {
        const admin = orbit();
        admin.jobsIntroduction.mockResolvedValueOnce('new').mockResolvedValueOnce('unknown');
        const first = turn('retry', 'started', admin);
        await finishJobsReply(first.input);
        await first.deliver('$accepted');
        const second = turn('retry', 'started', admin);
        await finishJobsReply(second.input);
        expect(second.lines).not.toContain(SIDE_BY_SIDE);
        expect(admin.jobsIntroduction.mock.calls.map(([, , action]) => action)).toEqual(['read', 'set', 'set']);
    });

    it('uses Orbit’s service route and accepts only a confirmed read or set', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'fixture-token');
        const admin = new AdminApiService('https://orbit.test', 'fixture');
        const request = vi.spyOn(axios, 'request');
        request.mockResolvedValueOnce({ data: { status: 'ok', toldAt: null } });
        expect(await admin.jobsIntroduction('one/two', owner, 'read')).toBe('new');
        expect(request).toHaveBeenCalledWith(expect.objectContaining({
            method: 'post', url: 'https://orbit.test/api/bricks/one%2Ftwo/usage/side-by-side', data: { personId: owner, action: 'read' },
            headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' }),
        }));
        for (const data of [{ status: 'not_owner', toldAt: null }, { status: 'ok' }, { status: 'ok', toldAt: 'invalid' }]) {
            request.mockResolvedValueOnce({ data });
            expect(await admin.jobsIntroduction('bot', owner, 'read')).toBe('unknown');
        }
        request.mockRejectedValueOnce(new Error('unreachable'));
        expect(await admin.jobsIntroduction('bot', owner, 'read')).toBe('unknown');
        request.mockResolvedValueOnce({ data: { status: 'ok', toldAt: null } });
        expect(await admin.jobsIntroduction('bot', owner, 'set')).toBe('unknown');
        request.mockResolvedValueOnce({ data: { status: 'ok', toldAt: '2026-12-17T07:42:00Z' } });
        expect(await admin.jobsIntroduction('bot', owner, 'set')).toBe('told');
        expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ data: { personId: owner, action: 'set' } }));
    });
});
