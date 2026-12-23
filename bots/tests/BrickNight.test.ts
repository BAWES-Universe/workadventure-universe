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
import { resultOf } from '../ai/ToolSteps';
import { hearForOvernight, isPlainStartYes, mayStartOvernight, sentAtOf, type OvernightAsk } from '../ai/overnightYes';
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
        return { admin, context: { admin: admin as unknown as TaskToolContext['admin'], botId: 'brick-night', userId: 'lina-uuid', overnight: { state: { turn: 2, said: 'yes', answering: true } } } };
    }

    it('starts and stops it for the owner, on their own clock', async () => {
        const on = context({ ok: true, on: true });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, on.context)).toMatchObject({ on: true });
        expect(on.admin.setOvernight).toHaveBeenCalledWith('brick-night', 'lina-uuid', true, 'Asia/Kuwait');
        const off = context({ ok: true, on: false });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: false }, off.context)).toMatchObject({ on: false });
    });

    /** A chat: each message is heard, and a reply that put the question marks it asked only when it is delivered. */
    function chat(answer: unknown = { ok: true, on: true }) {
        const { admin, context: ctx } = context(answer);
        const state: OvernightAsk = { turn: 0, said: '' };
        let lines: Array<{ line: string; onTold: () => void }> = [];
        let now = 1_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const call = () => runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, { ...ctx, overnight: { state, say: (line, onTold) => void lines.push({ line, onTold }) } });
        return {
            admin,
            state,
            call,
            /** `sentAt`: when it reached the server; left out, it was sent just now. */
            hear: (message: string, sentAt?: number) => hearForOvernight(state, message, sentAt ?? ++now),
            at: () => now,
            /** The reply reaches them (or never does): the lines it carried. */
            deliver: () => {
                const sent = lines.map((one) => one.line);
                ++now;
                for (const one of lines) one.onTold();
                lines = [];
                return sent;
            },
            lose: () => void (lines = []),
        };
    }

    it('puts the question under the reply itself, and starts only on their plain yes to it', async () => {
        const { admin, call, hear, deliver } = chat();
        // The first call starts nothing, even twice in one answer and even when the message is itself a yes
        hear('yes');
        expect(await call()).toMatchObject({ on: false, asking: true });
        expect(await call()).toMatchObject({ on: false });
        expect(deliver()[0]).toContain('Shall I start?');
        for (const other of ['how much is it?', 'yes but only on weekends', 'no', 'stop it', 'sure, after the weekend']) {
            hear(other);
            expect(await call()).toMatchObject({ on: false, note: expect.stringContaining('not a plain yes') });
            deliver();
        }
        expect(admin.setOvernight).not.toHaveBeenCalled();
        hear('yes please');
        expect(await call()).toMatchObject({ on: true });
        expect(admin.setOvernight).toHaveBeenCalledTimes(1);
    });

    it('takes no yes when the question never reached them', async () => {
        const { admin, call, hear, lose, state } = chat();
        hear('read this page for me');
        await call();
        lose();
        hear('ok thank you');
        expect(await call()).toMatchObject({ on: false });
        expect(state.toldAt).toBeUndefined();
        expect(admin.setOvernight).not.toHaveBeenCalled();
    });

    it('does not take a message typed before the question arrived, even when it is read after it', async () => {
        const { admin, call, hear, deliver, at } = chat();
        hear('think about our chats at night');
        await call();
        const typedWhileAnswering = at();
        deliver();
        hear('ok thank you', typedWhileAnswering);
        expect(await call()).toMatchObject({ on: false });
        expect(admin.setOvernight).not.toHaveBeenCalled();
        // That message ended the question; it was put again, and only an answer to that one counts
        deliver();
        hear('yes');
        expect(await call()).toMatchObject({ on: true });
    });

    it('ends the question at any next message, also one sent before it arrived or read before it did', async () => {
        const { admin, call, hear, deliver, at, state } = chat();
        hear('think about our chats at night');
        await call();
        const typedWhileAnswering = at();
        deliver();
        hear('and what is on my list?', typedWhileAnswering);
        hear('yes');
        expect(mayStartOvernight(state)).toBe(false);
        // Read before the reply that carried the question was delivered: that question was never asked
        await call();
        hear('one more thing', at());
        deliver();
        hear('yes');
        expect(mayStartOvernight(state)).toBe(false);
        expect(admin.setOvernight).not.toHaveBeenCalled();
    });

    it('takes the earlier of the Matrix time and the arrival, and none when either is missing', () => {
        expect(sentAtOf({ dmArrivedAt: 20, dmEventTs: 10 })).toBe(10);
        expect(sentAtOf({ dmArrivedAt: 10, dmEventTs: 20 })).toBe(10);
        expect(sentAtOf({ dmArrivedAt: 10 })).toBeUndefined();
        expect(sentAtOf({ dmEventTs: 10 })).toBeUndefined();
        expect(sentAtOf(undefined)).toBeUndefined();
    });

    it('takes no message whose time is not known as the answer', async () => {
        const { call, hear, deliver, state } = chat();
        hear('think about our chats at night');
        await call();
        deliver();
        hearForOvernight(state, 'yes');
        expect(mayStartOvernight(state)).toBe(false);
    });

    it('asks again after anything but a plain yes, and only the next one answers that', async () => {
        const { call, hear, deliver, state } = chat();
        hear('think about our chats at night');
        await call();
        deliver();
        hear('what will you read?');
        expect(mayStartOvernight(state)).toBe(false);
        hear('ok');
        expect(mayStartOvernight(state)).toBe(false);
    });

    it('says started again for a second call after one yes, without asking Orbit again', async () => {
        const { admin, call, hear, deliver } = chat();
        hear('think about our chats at night');
        await call();
        deliver();
        hear('yes');
        expect(await call()).toMatchObject({ on: true });
        expect(await call()).toMatchObject({ on: true, note: expect.stringContaining('Started') });
        expect(admin.setOvernight).toHaveBeenCalledTimes(1);
    });

    it('asks in Arabic when they write in Arabic, and only asks when there is nowhere to put the question', async () => {
        const { call, hear, deliver } = chat();
        hear('فكر في محادثاتنا بالليل');
        await call();
        expect(deliver()[0]).toContain('هل أبدأ؟');
        const { context: ctx } = context({ ok: true, on: true });
        const state: OvernightAsk = { turn: 0, said: '' };
        hearForOvernight(state, 'think at night');
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, { on: true }, { ...ctx, overnight: { state } })).toMatchObject({ on: false });
        expect(state.toldAt).toBeUndefined();
    });

    it('does not read as started when it only asked', () => {
        expect(resultOf('1', { on: false, asking: true }, THINK_OVERNIGHT_TOOL)).toMatchObject({ noChange: true, done: 'Asked before starting' });
        expect(resultOf('1', { on: true }, THINK_OVERNIGHT_TOOL)).toEqual({ id: '1', ok: true });
    });

    it('counts messages answered together as sent when the first of them was', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const replyNow = vi.fn(async (..._args: unknown[]) => {
            await gate;
            return { text: 'ok', media: [] };
        });
        const service = Object.assign(Object.create(DmReplyService.prototype), { waiting: new Map(), queues: new Map(), replyNow }) as DmReplyService;
        const person = { matrixUserId: '@lina:x', uuid: 'lina-uuid', name: 'Lina', isGuest: false };
        const answers = [
            service.reply('brick-night', person, 'think at night', [], { arrivedAt: 10 }),
            service.reply('brick-night', person, 'ok thank you', [], { arrivedAt: 20 }),
            service.reply('brick-night', person, 'yes', [], { arrivedAt: 90 }),
        ];
        release();
        await Promise.all(answers);
        expect(replyNow.mock.calls.map((call) => [call[2], (call[4] as { arrivedAt?: number }).arrivedAt])).toEqual([
            ['think at night', 10],
            ['ok thank you\nyes', 20],
        ]);
    });

    it('reads the usual ways of saying yes', () => {
        for (const yes of ['Yes.', 'go ahead', 'نعم', 'ايه، ابدأ', 'OK thanks', 'yes start tonight', 'yes I do', "yes let's do it", 'yes, go for it', '👍', '👍🏽', 'أيوة', 'موافقة', 'نعم ابدئي']) expect(isPlainStartYes(yes), yes).toBe(true);
        for (const not of ['yesterday', 'لا', 'yes and tell Omar', '', 'what is it', 'tonight', '👎', 'yes not tonight']) expect(isPlainStartYes(not), not).toBe(false);
    });

    it('does nothing without a clear on or off', async () => {
        const { admin, context: ctx } = context({ ok: true, on: true });
        expect(await runTaskTool(THINK_OVERNIGHT_TOOL, {}, ctx)).toHaveProperty('error');
        expect(admin.setOvernight).not.toHaveBeenCalled();
    });
});
