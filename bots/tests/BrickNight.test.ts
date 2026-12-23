/**
 * "Go over our chats at night" (universe-ux #135): a night reads only what the owner and their Brick said with nobody else there,
 * since the last one, leaves at most five short notes and says nothing. It is started only by the owner's yes in their own chat.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import axios from 'axios';
import { AdminApiService } from '../server/AdminApiService';
import { LEAVE_NOTES_TOOL, nightChat, readNightNotes, type NightLine } from '../server/BrickNight';
import { ModelTaskRunner, type TaskModelDeps } from '../server/BrickTaskModel';
import { BrickRunner, MODEL_KINDS, dueRunOf, type BrickRunnerApi, type BrickSpeaker, type DueRun, type RunReport } from '../server/BrickRunner';
import { THINK_OVERNIGHT_TOOL, runTaskTool, type TaskToolContext } from '../ai/BrickTasks';
import { hearForOvernight, isPlainStartYes, mayStartOvernight, type OvernightAsk } from '../ai/overnightYes';
import { DmReplyService } from '../server/DmReplyService';

const night = (over: Partial<DueRun> = {}): DueRun => ({
    runId: 'run-n',
    itemId: 'item-n',
    brickId: 'brick-1',
    userId: 'lina-uuid',
    matrixUserId: '@lina:matrix.test',
    kind: 'dream',
    words: 'Go over our chats at night',
    condition: null,
    outcome: null,
    steps: [],
    statusLine: null,
    timeZone: 'Asia/Kuwait',
    dueAt: '2026-12-23T00:00:00.000Z',
    late: false,
    fresh: false,
    attempt: 1,
    deliveredEventId: null,
    deliveredReport: null,
    since: null,
    ...over,
});

const YESTERDAY = Date.parse('2026-12-22T10:00:00.000Z');
const TODAY = Date.parse('2026-12-23T08:00:00.000Z');
const chat: NightLine[] = [
    { sender: 'person', message: 'an old line about the zoo', at: YESTERDAY },
    { sender: 'person', message: 'shorter please', at: TODAY },
    { sender: 'bot', message: 'Sure.', at: TODAY + 1 },
];

/** A model that answers each call of the night's one tool with these arguments. */
function setUp(args: Record<string, unknown> = { notes: [] }, lines: NightLine[] | null = chat) {
    const runBrickTask = vi.fn(async (opts: Parameters<TaskModelDeps['ai']['runBrickTask']>[0]) => {
        await opts.runTool(LEAVE_NOTES_TOOL, args);
        return { ended: 'final' as const };
    });
    const ownChat = vi.fn(async () => lines);
    const apps = { open: vi.fn() };
    const readPage = vi.fn();
    const runner = new ModelTaskRunner({ ai: { runBrickTask }, brick: async () => ({ name: 'Atlas', instructions: 'Be Atlas.', providerId: 'p1', deleted: false }), readPage, ownChat, apps });
    return { runner, runBrickTask, ownChat, apps, readPage };
}

const yes = async () => true;

describe('a night', () => {
    it('reads what was said since the last one, has one tool only, and no web and no Apps', async () => {
        const { runner, runBrickTask, ownChat, apps } = setUp({ notes: [{ text: 'You asked for short answers twice.', kind: 'save', fact: 'Likes short answers.' }] });
        const outcome = await runner.run(night({ since: '2026-12-23T00:00:00.000Z' }), yes);
        expect(ownChat).toHaveBeenCalledWith('brick-1', 'lina-uuid');
        const asked = runBrickTask.mock.calls[0][0];
        expect(asked.user).toContain('Them: shorter please');
        expect(asked.user).not.toContain('zoo');
        expect(asked.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([LEAVE_NOTES_TOOL]);
        expect(asked.usage).toEqual({ runId: 'run-n', attempt: 1, userId: 'lina-uuid' });
        expect(apps.open).not.toHaveBeenCalled();
        expect(outcome).toEqual({ kind: 'notes', notes: [{ text: 'You asked for short answers twice.', kind: 'save', fact: 'Likes short answers.' }] });
    });

    it('asks no model when they said nothing since the last one', async () => {
        const { runner, runBrickTask } = setUp();
        expect(await runner.run(night({ since: '2026-12-23T09:00:00.000Z' }), yes)).toEqual({ kind: 'notes', notes: [] });
        expect(runBrickTask).not.toHaveBeenCalled();
    });

    it('is left for later when the chat could not be read', async () => {
        const { runner, runBrickTask } = setUp({ notes: [] }, null);
        expect(await runner.run(night(), yes)).toEqual({ kind: 'unsure' });
        expect(runBrickTask).not.toHaveBeenCalled();
    });

    it('never passes a key to the model or keeps one in a note', () => {
        const key = ['sk', 'proj', 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0'].join('-');
        expect(nightChat([{ sender: 'person', message: `my key is ${key}`, at: TODAY }])).not.toContain(key);
        expect(readNightNotes({ notes: [{ text: `Your key is ${key}`, kind: 'note' }, { text: 'Fine', kind: 'save', fact: key }, { text: 'A picnic day is open', kind: 'open' }] })).toEqual({ notes: [{ text: 'A picnic day is open', kind: 'open' }] });
    });

    it('keeps at most five short notes, and a save with nothing to save is a plain note', () => {
        const read = readNightNotes({ notes: [{ text: 'x'.repeat(500), kind: 'save' }, ...Array.from({ length: 8 }, (_, i) => ({ text: `n${i}`, kind: 'odd' }))] });
        const notes = 'notes' in read ? read.notes : [];
        expect(notes).toHaveLength(5);
        expect(notes[0]).toEqual({ text: 'x'.repeat(200), kind: 'note' });
        expect(readNightNotes({})).toHaveProperty('error');
    });
});

describe('what counts as our own chats', () => {
    it('is what was said with nobody else there: a direct message or alone on the map, never a room with others', async () => {
        const conversationHistory = [
            { sender: 'person', message: 'in a direct message', timestamp: 1, heard: { place: 'dm', with: [] } },
            { sender: 'person', message: 'alone on the map', timestamp: 2, heard: { place: 'nearby', with: [] } },
            { sender: 'person', message: 'in a meeting with Omar', timestamp: 3, heard: { place: 'nearby', with: ['omar-uuid'] } },
            { sender: 'bot', message: 'kept from before places were', timestamp: 4 },
        ];
        const getMemoryByUserUuid = vi.fn(() => ({ conversationHistory }));
        const self = { conversationMemory: { getMemoryByUserUuid }, botManager: { getBot: () => ({}) }, loadedBots: new Set<string>(), ensureMemoriesLoaded: async () => {} };
        const lines = await DmReplyService.prototype.ownChat.call(self as unknown as DmReplyService, 'brick-1', 'lina-uuid');
        expect(getMemoryByUserUuid).toHaveBeenCalledWith('brick-1', 'lina-uuid');
        expect(lines?.map((line) => line.message)).toEqual(['in a direct message', 'alone on the map', 'kept from before places were']);
    });
});

describe('what the runner does with a night', () => {
    it('asks Orbit for nights, and reads when the last one was', () => {
        expect(MODEL_KINDS).toContain('dream');
        const raw = { ...night(), since: '2026-12-22T00:00:00.000Z' };
        expect(dueRunOf(raw)).toMatchObject({ kind: 'dream', since: '2026-12-22T00:00:00.000Z' });
        expect(dueRunOf({ ...night(), since: undefined })).toMatchObject({ since: null });
    });

    it('reports the notes and says nothing to anyone', async () => {
        const reports: RunReport[] = [];
        const api = {
            claimDue: vi.fn(async () => ({ runs: [night()], held: [] })),
            checkRun: vi.fn(async () => ({ ok: true as const })),
            report: vi.fn(async (_id: string, report: RunReport) => {
                reports.push(report);
                return { tellPerson: false, askPerson: null };
            }),
        } as unknown as BrickRunnerApi;
        const speaker = { say: vi.fn() } as unknown as BrickSpeaker;
        const model = { run: vi.fn(async () => ({ kind: 'notes' as const, notes: [{ text: 'A picnic day is open', kind: 'open' as const }] })) };
        const runner = new BrickRunner(api, speaker, console, model);
        await runner.tick();
        await vi.waitFor(() => expect(reports).toHaveLength(1));
        expect(reports[0]).toEqual({ attempt: 1, state: 'done', outcome: 'quiet', result: 'Went over our chats', notes: [{ text: 'A picnic day is open', kind: 'open' }] });
        expect(speaker.say).not.toHaveBeenCalled();
    });

    it('says nothing when a night fails, even when Orbit asks for the person to be told', async () => {
        const api = {
            claimDue: vi.fn(async () => ({ runs: [night()], held: [] })),
            checkRun: vi.fn(async () => ({ ok: true as const })),
            report: vi.fn(async () => ({ tellPerson: true, askPerson: null })),
            keepTold: vi.fn(async () => true),
        } as unknown as BrickRunnerApi;
        const speaker = { say: vi.fn() } as unknown as BrickSpeaker;
        const model = { run: vi.fn(async () => ({ kind: 'failed' as const, error: 'down' })) };
        const runner = new BrickRunner(api, speaker, { ...console, warn: vi.fn(), error: vi.fn() } as unknown as Console, model);
        await runner.tick();
        await vi.waitFor(() => expect(api.report).toHaveBeenCalledWith('run-n', expect.objectContaining({ state: 'failed' })));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(speaker.say).not.toHaveBeenCalled();
    });

    it('still gets everything else from an Orbit that does not know nights', async () => {
        vi.stubEnv('BOT_SERVICE_TOKEN', 'token');
        const request = vi.spyOn(axios, 'request').mockImplementation(async (config) => {
            if (JSON.stringify(config.data).includes('dream')) throw Object.assign(new Error('400'), { response: { status: 400, data: {} } });
            return { data: { runs: [] } } as never;
        });
        const service = new AdminApiService('https://orbit.test/', 'admin-token');
        await expect(service.claimDueItems(MODEL_KINDS)).resolves.toMatchObject({ runs: [] });
        expect((request.mock.calls.at(-1)![0] as { data: { kinds: string[] } }).data.kinds).toEqual(['reminder', 'schedule', 'watch', 'goal']);
        request.mockRestore();
        vi.unstubAllEnvs();
    });
});

describe('the chat tool', () => {
    function context(answer: unknown) {
        const admin = {
            isConfigured: () => true,
            brickItemSettings: vi.fn(async () => ({ ok: true as const, timeZone: 'Asia/Kuwait', workdays: null, limits: {} })),
            setOvernight: vi.fn(async () => answer),
        };
        return { admin, context: { admin: admin as unknown as TaskToolContext['admin'], botId: 'brick-night', userId: 'lina-uuid', mayStartOvernight: () => true } };
    }

    it('starts and stops it for the owner, on their own clock', async () => {
        const on = context({ ok: true, on: true });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, on.context)).toMatchObject({ on: true });
        expect(on.admin.setOvernight).toHaveBeenCalledWith('brick-night', 'lina-uuid', true, 'Asia/Kuwait');
        const off = context({ ok: true, on: false });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: false }, off.context)).toMatchObject({ on: false });
    });

    it('starts only on their plain yes to the question, whatever the model calls', async () => {
        const { admin, context: ctx } = context({ ok: true, on: true });
        const state: OvernightAsk = { turn: 0, said: '' };
        const say = async (message: string) => {
            hearForOvernight(state, message);
            return runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, { ...ctx, mayStartOvernight: () => mayStartOvernight(state) });
        };
        // The first call starts nothing, even twice in one answer and even when the message is itself a yes
        expect(await say('yes')).toMatchObject({ on: false });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, { ...ctx, mayStartOvernight: () => mayStartOvernight(state) })).toMatchObject({ on: false });
        for (const other of ['how much is it?', 'yes but only on weekends', 'no', 'stop it', 'sure, after the weekend']) expect(await say(other)).toMatchObject({ on: false });
        expect(admin.setOvernight).not.toHaveBeenCalled();
        expect(await say('yes please')).toMatchObject({ on: true });
        expect(admin.setOvernight).toHaveBeenCalledTimes(1);
    });

    it('does not take a yes that does not answer the question', async () => {
        const state: OvernightAsk = { turn: 0, said: '' };
        hearForOvernight(state, 'think about our chats at night');
        expect(mayStartOvernight(state)).toBe(false);
        hearForOvernight(state, 'what will you read?');
        hearForOvernight(state, 'ok');
        expect(mayStartOvernight(state)).toBe(false);
        for (const yes of ['Yes.', 'go ahead', 'نعم', 'ايه، ابدأ', 'OK thanks']) expect(isPlainStartYes(yes)).toBe(true);
        for (const not of ['yesterday', 'لا', 'yes and tell Omar', '', 'what is it']) expect(isPlainStartYes(not)).toBe(false);
    });

    it('does nothing without a clear on or off', async () => {
        const { admin, context: ctx } = context({ ok: true, on: true });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, {}, ctx)).toHaveProperty('error');
        expect(admin.setOvernight).not.toHaveBeenCalled();
    });
});
