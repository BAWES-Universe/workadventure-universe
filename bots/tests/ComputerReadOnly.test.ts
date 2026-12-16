import { describe, expect, it, vi } from 'vitest';
import { computerRequest, unavailableForRequest } from '../ai/ComputerRequest';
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

async function script(message: string, previousAt = toldAt - 1, how = 'error') {
    const memory = { userUuid: user, conversationHistory: [
        { sender: 'person', message: 'Open the preview', timestamp: previousAt },
        { sender: 'person', message, timestamp: toldAt + 2 },
    ] };
    const admin = {
        isConfigured: () => true,
        computerState: vi.fn().mockResolvedValue({
            on: true, read: true, retry: { id: old, title: 'Preview', how, toldAt },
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
