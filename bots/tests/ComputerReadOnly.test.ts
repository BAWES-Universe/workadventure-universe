import { describe, expect, it, vi } from 'vitest';
import { blockedComputerCall, computerRequest, rememberComputerOffer, unavailableForRequest } from '../ai/ComputerRequest';
import { AIService } from '../ai/AIService';
import { COMPUTER_CONTROL_TOOLS, COMPUTER_JOBS_TOOL } from '../ai/ComputerControlTools';

const brick = 'own-brick';
const old = 'failed-attempt';
const user = 'test-owner';
const toldAt = Date.parse('2026-12-01T12:00:00Z');
const progress = { control: 'brick', waitingFor: null, queuedFor: null, stepDone: 0, stepTotal: null, stepLabel: null };
const job = { ...progress, title: 'Preview', id: 'current', status: 'running', stepLabel: 'Preparing' };
const queued = { ...progress, title: 'Draft', id: 'next', status: 'queued', queuedFor: 'turn', stepDone: 0 };
const calls = [
    { name: 'use_computer', arguments: { job: 'Preview', try_again: true } },
    { name: 'use_computer', arguments: { job: 'Fresh work' } },
    ...COMPUTER_CONTROL_TOOLS.filter((name) => name !== COMPUTER_JOBS_TOOL).map((name) => ({
        name, arguments: { job: ['cancel_computer_job', 'computer_job_first'].includes(name) ? 'next' : 'current', message: 'carry on' },
    })),
];

type Chat = {
    computerOnFor(bot: string, player: number): Promise<boolean>;
    tryAgainNoteFor(bot: string, player: number): Promise<string>;
    computerJobsNoteFor(bot: string, player: number): string;
    executeToolCalls(calls: unknown[], ...args: unknown[]): Promise<{ result: Record<string, unknown> }[]>;
};

async function script(message: string, previousAt = toldAt - 1, how = 'error', on = true, offered = '', room = 'dm') {
    const line = { sender: 'bot' as const, message: offered, timestamp: toldAt + 1 };
    rememberComputerOffer(line, room);
    const memory = { userUuid: user, dmRoomId: 'dm', conversationHistory: [
        { sender: 'person', message: 'Open the preview', timestamp: previousAt },
        ...(offered ? [line] : []),
        { sender: 'person', message, timestamp: toldAt + 2 },
    ] };
    const admin = {
        isConfigured: () => true,
        computerState: vi.fn().mockResolvedValue({
            on, read: true, retry: { id: old, title: 'Preview', how, toldAt },
            jobs: { live: [job, queued], ended: [{ id: old, title: 'Preview', status: 'failed', endedAt: toldAt, endedBy: 'error', files: [] }] },
        }),
        startComputerJob: vi.fn().mockResolvedValue({ ok: true, job: { id: 'new', status: 'running' }, continued: true }),
        controlComputerJobs: vi.fn().mockResolvedValue({ ok: true, view: { job, queued: [queued], on: true } }),
    };
    const ai: Chat = Object.assign(Object.create(AIService.prototype), {
        ownBricks: new Set([brick]), computerOnCache: new Map(), adminApiService: admin,
        conversationMemory: { getMemory: () => memory },
    });
    await ai.computerOnFor(brick, 1);
    await ai.tryAgainNoteFor(brick, 1);
    const run = (call: { name: string; arguments: object }) => ai.executeToolCalls([{ ...call, id: 'test' }], undefined, admin, undefined, user, undefined, brick, 1);
    return { admin, run, note: ai.computerJobsNoteFor(brick, 1) };
}

describe('a failed attempt, an occupied computer and queued work (#2249)', () => {
    it.each(calls)('Where are we? blocks $name $arguments at dispatch', async (call) => {
        const { admin, run, note } = await script('Where are we?');
        expect(note).toContain('Preparing');
        await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs.mock.calls.map(([, , ask]) => ask.action)).toEqual([]);
    });
    it('still reads the jobs while the queue is occupied', async () => {
        const { run } = await script('Where are we?');
        const [read] = await run({ name: COMPUTER_JOBS_TOOL, arguments: {} });
        expect(read.result.jobs).toMatchObject([{ id: 'current' }, { id: 'next' }]);
    });
    it('explicit retry still carries the offered attempt', async () => {
        const { run, admin } = await script('Please try again');
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledWith(brick, user, expect.objectContaining({ continuesJobId: old }));
    });
});

describe('the instruction stays with the turn', () => {
    it.each([
        'وين وصلنا؟', 'وين وصلت؟', 'شنو صار؟', 'لا تعيد المحاولة، ليش وقف؟',
        'Don’t retry, just tell me why', 'What does "retry" mean?', '"retry"', 'Why?',
        'Did it work?', 'Are we there yet?', 'How’s the render?', 'How is my render going?',
        'Show me progress on my render', "Where's my render?", 'Don’t do anything',
        'Update me', 'Any update on the render?', 'What did you do?', 'Are you still working?',
    ])('%s never sends a job or control, regardless of model choice', async message => {
        const { admin, run } = await script(message);
        const results = await Promise.all(calls.map(run));
        expect(results.every(([row]) => row.result.outcome === 'not_sent')).toBe(true);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
    });

    it.each(['No, thanks', 'لا شكرا'])('a decline cannot start work but can answer a waiting job (%s)', async message => {
        const { admin, run } = await script(message);
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        const request = computerRequest(undefined, message);
        expect(unavailableForRequest(request, 'tell_computer_job')).toBe(false);
        for (const name of ['make_artifact', 'change_artifact']) {
            expect(unavailableForRequest(request, name)).toBe(true);
            expect((await run({ name, arguments: {} }))[0].result.outcome).toBe('not_sent');
        }
    });

    it.each(['yes', 'نعم', 'try again', 'كمل'])('binds %s to the offered attempt only', async message => {
        const { admin, run } = await script(message);
        await run(calls[1]);
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob).toHaveBeenCalledWith(brick, user, expect.objectContaining({ continuesJobId: old }));
    });

    it.each(['rule', 'allowance', 'unanswered'])('a %s notice was not a retry offer', async how => {
        const { admin, run } = await script('yes', toldAt - 1, how);
        await run(calls[0]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('does not treat a later yes as a retry or a fresh start', async () => {
        const { admin, run } = await script('yes', toldAt + 1);
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('accepts a clearly requested new task after a failure without reviving that failure', async () => {
        const { admin, run } = await script('Open a different site in my browser');
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2]).not.toHaveProperty('continuesJobId');
    });

    it('withholds invalid tools before announcing work, keeping real reads and requested artifacts', () => {
        const status = computerRequest(undefined, 'وين وصلنا؟');
        expect(unavailableForRequest(status, 'use_computer')).toBe(true);
        expect(unavailableForRequest(status, 'computer_jobs')).toBe(false);
        expect(unavailableForRequest(status, 'make_artifact')).toBe(true);
        expect(unavailableForRequest(computerRequest(undefined, 'yes'), 'use_computer')).toBe(true);
        expect(unavailableForRequest(computerRequest(undefined, 'yes'), 'use_computer', true)).toBe(false);
        expect(unavailableForRequest(computerRequest(undefined, 'Make an artifact for my browser'), 'make_artifact')).toBe(false);
    });

    it.each(['Stop making artifacts it is about what was rendered on that computer', 'Why are you making artifacts?', 'Show me the result in the Lagoon tab', 'Don’t make an artifact, show me the browser tab', 'ورني النتيجة في المتصفح'])(
        'keeps the named destination for %s', async message => {
            const { run } = await script(message);
            for (const name of ['make_artifact', 'change_artifact']) {
                expect((await run({ name, arguments: {} }))[0].result.outcome).toBe('not_sent');
            }
        }
    );

    it('uses the current screen even when the same waiting job handed back between reads', async () => {
        const { run, admin } = await script('Where are we?');
        const waiting = { ...job, status: 'waiting', waitingFor: 'signin', control: 'person' };
        admin.controlComputerJobs.mockResolvedValueOnce({ ok: true, view: { job: { ...waiting, screenHeldByPerson: true }, queued: [queued], on: true } });
        admin.computerState.mockResolvedValueOnce({ ...(await admin.computerState()), jobs: { live: [{ ...waiting, screenHeldByPerson: false }, queued], ended: [] } });
        const [read] = await run({ name: COMPUTER_JOBS_TOOL, arguments: {} });
        expect(read.result.note).toContain('sign in');
        expect(read.result.note).not.toContain('have the screen');
    });

    it('does not answer idle from a list read before the retry appeared', async () => {
        const { run, admin } = await script('Where are we?');
        admin.controlComputerJobs.mockResolvedValueOnce({ ok: true, view: { job: null, queued: [], on: true } });
        const [read] = await run({ name: COMPUTER_JOBS_TOOL, arguments: {} });
        expect(read.result.note).toContain('Preparing');
        expect(read.result.note).not.toContain('Nothing is working');
    });
});

describe('compound requests in the owner’s own words (#2249)', () => {
    it.each([
        ['What are you doing? Stop it', 'stop_computer'],
        ['Why is it so slow? cancel it', 'cancel_computer_job'],
        ['شنو صار؟ وقفه', 'stop_computer'],
        ['ليش تأخر؟ الغها', 'cancel_computer_job'],
        ['Where are we? Pause it', 'pause_computer_job'],
        ['وين وصلنا؟ وقفه مؤقتا', 'pause_computer_job'],
    ])('%s reaches the existing control and no start', async (message, name) => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(unavailableForRequest(request, name)).toBe(false);
        const { run, admin } = await script(message);
        await run(calls[1]);
        await run(calls[0]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        await run(calls.find(c => c.name === name)!);
        expect(admin.controlComputerJobs).toHaveBeenCalledWith(brick, user, expect.objectContaining({ action: 'list' }));
        expect(admin.controlComputerJobs.mock.calls.some(([, , ask]) => ask.action === 'stop')).toBe(false);
    });

    it.each(['Where are we?', 'شنو صار؟', 'Where are we? “stop it”', 'Where are we? Get me an update', 'Retry status?', 'What happened? Don’t cancel it', 'شنو صار؟ لا توقفه'])(
        'keeps the controls available on %s without acting on a suggestion from the model', async message => {
            const request = computerRequest(undefined, message);
            for (const name of ['stop_computer', 'cancel_computer_job', 'pause_computer_job']) {
                expect(unavailableForRequest(request, name)).toBe(false);
                expect(blockedComputerCall(request, name, {}, undefined)).toBeTruthy();
            }
        }
    );

    it.each(['Why did it fail? Try again', 'ليش فشل؟ عيدها', 'I signed in now, try again', 'Why did it fail? Try again, please',
        'ok I fixed the password. retry', 'يلا عيدها', 'دخلت الحين، حاول مرة ثانية'])('%s continues only the recorded attempt', async message => {
        const { run, admin } = await script(message, toldAt + 1);
        await run(calls[1]);
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2].continuesJobId).toBe(old);
    });

    it.each(['Why did it fail? “try again”', 'ليش فشل؟ «عيدها»', 'Why did it fail? do not retry', 'ليش فشل؟ لا تعيدها',
        'Why did it say "error, try again"?', 'Why did it fail? retry?', 'Did you try again?', 'Retry failed', 'I signed in now, “try again”', 'What did you find? "get me the links too"'])(
        'no start from %s', async message => {
            const { run, admin } = await script(message);
            await run(calls[0]);
            await run(calls[1]);
            expect(admin.startComputerJob).not.toHaveBeenCalled();
        }
    );

    it.each(['What did you find? get me the links too', 'شنو لقيت؟ جيب لي الروابط بعد'])('%s requests new work', async message => {
        const { run, admin } = await script(message);
        await run(calls[0]);
        await run({ name: 'use_computer', arguments: { job: 'Get the links' } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2]).not.toHaveProperty('continuesJobId');
    });

    it.each([
        ['yes', 'Want me to start a new job to get the Lagoon links?', 'get the Lagoon links'],
        ['ok', 'I found the listings. Shall I start a new computer job to get the links?', 'get the links'],
        ['sure', 'Do you want me to start a new job to fetch the listings?', 'fetch the listings'],
        ['نعم', 'تبيني أبدأ مهمة جديدة لجمع الروابط؟', 'لجمع الروابط'],
    ])('binds %s to the delivered task, ignoring a different model brief', async (message, offered, task) => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, offered);
        await run(calls[0]);
        await run({ name: 'use_computer', arguments: { job: 'Something else', details: 'unrelated' } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2]).toMatchObject({ title: task, brief: task });
        expect(admin.startComputerJob.mock.calls[0][2]).not.toHaveProperty('continuesJobId');
    });

    it.each([
        ['Want me to start a new job to fetch links?', 'elsewhere'],
        ['Want me to start a new job to try again?', 'dm'],
        ['Should I start a new job to get links or send a message?', 'dm'],
        ['Do you like the links?', 'dm'],
        ['“Want me to start a new job to get the links?”', 'dm'],
    ])('a yes cannot authorize %s in %s', async (offered, room) => {
        const { run, admin } = await script('yes', toldAt - 1, 'error', true, offered, room);
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each(['Put my watch list in a nice page', 'Show me my screen time as a chart', 'Open the results in a new tab',
        'اعرض وقت الشاشة في رسم', 'افتح النتائج في تبويب جديد', 'Show me how to use a browser'])('keeps normal artifacts available for %s', message => {
        for (const name of ['make_artifact', 'change_artifact']) {
            const request = computerRequest(undefined, message);
            expect(unavailableForRequest(request, name)).toBe(false);
            expect(blockedComputerCall(request, name, {}, undefined)).toBeUndefined();
        }
    });

    it.each(['Show me the result in the Lagoon tab', 'ورني النتيجة في المتصفح'])('computer off leaves artifacts alone for %s', async message => {
        const { run } = await script(message, toldAt, 'error', false);
        expect((await run({ name: 'make_artifact', arguments: {} }))[0].result.outcome).not.toBe('not_sent');
    });
});
