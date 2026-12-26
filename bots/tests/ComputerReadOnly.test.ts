import { describe, expect, it, vi } from 'vitest';
import { acceptedOfferArgs, askBeforeNewJob, blockedComputerCall, CARRY_ON_NOTE, NEW_JOB_ASK_NOTE, NEW_JOB_CARD_NOTE, newJobAskSaid, computerRequest, READ_ONLY_NOTE as READ_ONLY, rememberAskedNewJob, rememberComputerOffer, settleCarryOn, unavailableForRequest } from '../ai/ComputerRequest';
import { AIService } from '../ai/AIService';
import { COMPUTER_CONTROL_TOOLS, COMPUTER_JOBS_TOOL } from '../ai/ComputerControlTools';
import { finalCommand, mentionsResume, mentionsRetry, plainWords, retryCommand, reportsSomeoneElse, talksOfCarryingOn } from '../ai/ComputerTryAgain';
import { stillRunningLine } from '../ai/ComputerTryAgainWords';
import { ConfirmationQueue, startKeyFor } from '../ai/ComputerTools';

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

/** The fields of a person's memory these tests read and write (not the whole `BotPlayerMemory`, which has members the fixture never needs). */
type Fixture = {
    userUuid: string; dmRoomId: string; dmEventTs?: number; dmEventId?: string;
    conversationHistory: { sender: 'person' | 'bot'; message: string; timestamp: number }[];
    pendingNewJob?: { title: string; ask?: boolean; running?: string };
    newJobAskedLine?: string;
    newJobAsked?: { title: string };
    computerConfirmations?: unknown;
};
async function script(message: string, previousAt = toldAt - 1, how = 'error', on = true, offered = '', room = 'dm', nothingThere = false, eventTs: number | null = toldAt + 3, stateOverride?: Record<string, unknown>, askedTitle?: string) {
    const line = { sender: 'bot' as const, message: offered, timestamp: toldAt + 1 };
    if (askedTitle) rememberAskedNewJob(line, room, askedTitle, toldAt + 1);
    else rememberComputerOffer(line, room, toldAt + 1);
    const memory: Fixture = { userUuid: user, dmRoomId: 'dm', ...(eventTs === null ? {} : { dmEventTs: eventTs }), conversationHistory: [
        { sender: 'person', message: 'Open the preview', timestamp: previousAt },
        ...(offered ? [line] : []),
        { sender: 'person', message, timestamp: toldAt + 2 },
    ] };
    const admin = {
        isConfigured: () => true,
        computerState: vi.fn().mockResolvedValue(stateOverride ?? (nothingThere
            ? { on, read: true, retry: null, jobs: { live: [], ended: [] } }
            : {
                on, read: true, retry: { id: old, title: 'Preview', how, toldAt },
                jobs: { live: [job, queued], ended: [{ id: old, title: 'Preview', status: 'failed', endedAt: toldAt, endedBy: 'error', files: [] }] },
            })),
        startComputerJob: vi.fn().mockResolvedValue({ ok: true, job: { id: 'new', status: 'running' }, continued: true }),
        controlComputerJobs: vi.fn().mockResolvedValue({ ok: true, view: { job, queued: [queued], on: true } }),
    };
    const ai: Chat = Object.assign(Object.create(AIService.prototype), {
        ownBricks: new Set([brick]), computerOnCache: new Map(), adminApiService: admin,
        conversationMemory: { getMemory: () => memory },
    });
    await ai.computerOnFor(brick, 1);
    await ai.tryAgainNoteFor(brick, 1);
    // `turn` is a request made earlier in the turn (the dispatch uses it when it is given), at position 23 of the call
    const run = (call: { name: string; arguments: object }, turn?: unknown) =>
        ai.executeToolCalls([{ ...call, id: 'test' }], undefined, admin, undefined, user, undefined, brick, 1, ...(turn && typeof turn === 'object' ? [...Array(14).fill(undefined), turn] : []));
    return { admin, run, memory, note: ai.computerJobsNoteFor(brick, 1) };
}

describe('a failed attempt, an occupied computer and queued work (#2249)', () => {
    it.each(['Pause it if the upload is complete', 'Stop it if the upload is complete', 'Cancel it when it finishes', 'Pause it once it is done', 'Cancel it after the upload',
        'وقفها اذا خلص الرفع'])('%s is no order to stop now', async message => {
        const request = computerRequest(undefined, message);
        expect(request.control).toBeUndefined();
        expect(request.conditionalControl).toBe(true);
        const { run, admin } = await script(message);
        for (const call of calls.filter(c => !['tell_computer_job'].includes(c.name))) {
            expect((await run(call))[0].result.outcome).toBe('not_sent');
        }
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs.mock.calls.map(([, , ask]) => ask.action)).toEqual([]);
    });

    // Opus on e6f25a17 (M2, L1): a condition on how the job is NOW is an order to act now; only a condition on its future end is held back
    it.each([
        ['Stop it if it’s still running', 'stop_computer'], ['Stop it now if it’s still going', 'stop_computer'], ['Stop it if you haven’t already', 'stop_computer'],
        ['Stop it when you get a chance', 'stop_computer'], ['Stop it once you see this', 'stop_computer'], ['Stop it if it’s about to pay', 'stop_computer'],
        ['Stop it if it’s charging my card', 'stop_computer'], ['Stop it if it’s booking the wrong hotel', 'stop_computer'], ['Stop it if that’s okay with you', 'stop_computer'],
        ['Cancel it if it costs money', 'cancel_computer_job'], ['Cancel it if it hasn’t started', 'cancel_computer_job'], ['الغها اذا ما بدت', 'cancel_computer_job'],
        ['Pause it if it’s running', 'pause_computer_job'], ['Pause it whenever', 'pause_computer_job'], ['وقفها اذا لسا شغالة', 'stop_computer'], ['وقفها لو لسا شغالة', 'stop_computer'],
        ['Stop! If it pays I lose money', 'stop_computer'], ['Stop. If it pays I lose money', 'stop_computer'], ['Stop it, after all it’s the wrong hotel', 'stop_computer'],
        ['Pause it, if it is running', 'pause_computer_job'], ['Pause it. If the upload is complete', 'pause_computer_job'],
    ])('“%s” is an order to act now', (message, name) => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBe(name);
    });

    it.each(['Stop it after this step', 'Stop it, if the upload is complete', 'Cancel it when it finishes'])('“%s” is held back and asks', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    it.each(['Pause it', 'Pause it if you can', 'Stop it now', 'Pause it for now', 'Pause it until I sign in'])('%s still pauses or stops at once', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBeDefined();
    });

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
        const { admin, run } = await script('Start a new job: open a different site in my browser');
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

    it.each(['Stop making artifacts it is about what was rendered on that computer', 'Why are you making artifacts?', 'Show me the result in the Lagoon tab', 'Don’t make an artifact, show me the browser tab', 'ورني النتيجة في المتصفح',
        'Open the preview in a new browser tab', 'Show me the result in another browser window'])(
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
        ['Can you stop it?', 'stop_computer'],
        ['Can you stop it, please?', 'stop_computer'],
        ['Can you stop it for now?', 'pause_computer_job'],
        ['Could you stop it?', 'stop_computer'],
        ['Can you stop the job?', 'stop_computer'],
        ['Is it done? Stop it if not', 'stop_computer'],
        ['Why are you still running? I said stop', 'stop_computer'],
        ['تقدر توقفها؟', 'stop_computer'],
        ['تقدر توقفه؟', 'stop_computer'],
        ['ممكن توقفها؟', 'stop_computer'],
        ['هل يمكنك إيقاف المهمة؟', 'stop_computer'],
        ['خلصت؟ وقفها إذا ما خلصت', 'stop_computer'],
        ['ليش للحين شغال؟ قلت لك وقف', 'stop_computer'],
        ['Can you cancel the job?', 'cancel_computer_job'],
        ['ممكن تلغي المهمة؟', 'cancel_computer_job'],
        ['Could you pause it please?', 'pause_computer_job'],
        ['تقدر توقفها مؤقتاً؟', 'pause_computer_job'],
        ['What are you doing? Stop it', 'stop_computer'],
        ['Why is it so slow? cancel it', 'cancel_computer_job'],
        ['شنو صار؟ وقفه', 'stop_computer'],
        ['ليش تأخر؟ الغها', 'cancel_computer_job'],
        ['Where are we? Pause it', 'pause_computer_job'],
        ['وين وصلنا؟ وقفه مؤقتا', 'pause_computer_job'],
        ['Stop it. Please', 'stop_computer'],
        ['Cancel it! Please', 'cancel_computer_job'],
        ['وقفها. لو سمحت', 'stop_computer'],
    ])('%s reaches the existing control and no start', async (message, name) => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.control).toBe(name);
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

    it.each([
        'Run it again', 'Start it again', 'Restart the job', 'Do the same job again', 'redo', 'One more time please',
        'Can you give it another shot?', 'have another go?', 'اعد المحاولة', 'عيد المحاولة', 'جربها مرة ثانية',
        'هل يمكنك المحاولة مرة اخرى؟', 'أَعِد المحاولة', 'جربها مره ثانيه', 'جربها مرة أخرى',
        'will you try again?', 'ممكن تعيدها؟', 'Can you try again?', 'Can you retry please?', 'Could you try again, please?', "Please try it again, it's fixed now",
        'تقدر تعيدها؟', 'ممكن تحاول مرة ثانية؟', 'هل يمكنك إعادة المحاولة؟', 'لو سمحت عيدها، صلحت المشكلة الحين',
        'Could you retry? I signed in now.', 'Please retry, I fixed the password, I am signed in now.',
        'Why did it fail? Try again', 'ليش فشل؟ عيدها', 'I signed in now, try again', 'Why did it fail? Try again, please',
        'ok I fixed the password. retry', 'يلا عيدها', 'دخلت الحين، حاول مرة ثانية',
        'Try again. Please', 'عيدها. لو سمحت',
        'Continue', 'Carry on please', 'Keep going', 'Resume it', 'Finish the job', 'Pick it up from where you left off', 'كمل', 'كملها لو سمحت'])('%s continues only the recorded attempt', async message => {
        const request = computerRequest(undefined, message);
        expect(request.retry).toBe(true);
        expect(unavailableForRequest(request, 'use_computer')).toBe(false);
        const { run, admin } = await script(message, toldAt + 1);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2].continuesJobId).toBe(old);
    });

    it.each([
        'Can you tell me why it stopped?', 'Can you tell me if you can retry?', 'Could you not stop it?',
        'Why did you stop?', 'Can you explain “try again”?', 'Could you please not retry?', 'Can you "stop it"?',
        'Can you retry or cancel it?', 'Why did it fail? Retry?', 'Can you retry the status check?',
        'Please try it again, actually don’t', 'Can you retry if it is safe?', 'Try again, or maybe wait',
        'Can you retry, or should I sign in?', 'تقدر تعيدها إذا ممكن؟', 'Can you stop or pause it?', 'Where are we? Also search for a status update',
        'Could you retry later?', 'Can you pause it tomorrow?', 'تقدر تعيدها باجر؟',
        'Where are we? Send me the latest', 'Is the computer free? Check its status', 'Where are we? Also show me progress',
        'وين وصلنا؟ عطيني آخر تحديث', 'هل يمكنك شرح سبب التوقف؟', 'ممكن ما تعيدها؟', 'تقدر تقول لي ليش وقف؟',
        'وين وصلنا؟ لا تبحث عن رحلات', 'ليش فشل؟ «عيدها»', 'وين وصلنا؟ ابحث عن حالة المهمة',
        'Can you tell me whether the report is ready?', 'Could you check if the report is done?', 'Do you know if it finished?',
        'Let me know if the upload is complete', 'Can you see whether the job is running?', 'Tell me whether the report is ready',
        // Opus on e6f25a17 (M3): any message that only asks, in whatever words, is no start, stop or message to a job while there is work on record
        'Let me know if the hotel got booked', 'I wonder whether you booked it', 'Any idea if the report is ready?', 'Wondering if the booking went through',
        'Just checking whether the booking is done', 'Quick question: did the booking go through?', 'Curious whether the job worked', 'Could you find out whether the booking worked?',
        'Check if the hotel was booked', 'Please confirm the booking went through', 'Confirm whether the booking is done', 'Has the booking gone through yet?', 'So did it book?',
        'And the booking?', 'The booking went through right?', 'The report is ready, right?', 'I assume the booking is done?', 'Did you manage to book it?',
        'Were you able to book the hotel?', 'Was the hotel booked?', 'Booking done?', 'Report ready?', 'Can I see the report?', 'Can you show me the report?',
        'Show me what it found', 'What did it find?', 'How did the booking go?', 'Is the booking done and the report ready?',
        'قولي اذا الحجز تم', 'شوف اذا تم الحجز', 'طمني على الحجز', 'الحجز تم؟', 'التقرير جاهز؟', 'هل قدرت تحجز؟', 'ابي اعرف اذا خلص التقرير', 'ممكن تشوف اذا خلص التقرير؟',
    ])('no authority to mutate from %s', async message => {
        const { run, admin } = await script(message);
        for (const call of calls) await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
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

    it.each(['Where are we? Then book the cheapest one', 'Can you tell me whether the report is ready? Also make a new report', 'Is the report ready? Make a new report', 'ليش وقفت؟ دور لي رحلات لدبي',
        'Where are we? Also search flights to Dubai', 'Is the computer free? Search flights to Dubai',
        'وين وصلنا؟ بعد دور لي على رحلات لدبي', 'هل الكمبيوتر متاح؟ ابحث عن رحلات إلى دبي',
        'Where are we? Compare the fares', 'وين وصلنا؟ قارن أسعار الرحلات',
        'What did you find? get me the links too', 'شنو لقيت؟ جيب لي الروابط بعد'])('%s asks "Start a new job?" while a job is on record: nothing starts', async message => {
        const { run, admin, memory } = await script(message);
        await run(calls[0]);
        const [row] = await run({ name: 'use_computer', arguments: { job: message.split(/[?؟]/).at(-1)?.trim() } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(memory.pendingNewJob).toMatchObject({ ask: true });
        expect(memory.newJobAskedLine).toBeDefined();
    });

    it('a message that only asks is ordinary when there is no work on record to ask about', async () => {
        const { run, admin } = await script('What is the best way to book a hotel in Dubai?', toldAt - 1, 'error', true, '', 'dm', true);
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Look up how to book a hotel in Dubai' } });
        expect(row.result.outcome).not.toBe('not_sent');
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    // Opus delta #11. M1: only an ORDER that opens its sentence counts as asking for a new job (no refusal, condition, question, quote or plan in front of it, at any distance)
    it.each([
        'I don’t want you to go and start a new job, continue the booking', 'I do not think you should go ahead and start a new job; continue the booking',
        'Never in a million years would I want you to start a new job; continue the booking', 'There is really no reason at all for you to start a new job, continue the booking',
        'I didn’t ask you to go off and start a new job, continue the booking', 'Continue the booking, as a new task is too expensive', 'Continue the booking. Should I start a new job?',
        'Continue the booking. If it fails, start a new job', 'Continue the booking, then I’ll start a new job myself', 'The site has a button "Start a new task", ignore it and continue the booking',
        'Continue the booking and make a new task in my to-do app', 'Continue the booking; give me a new task list after', 'Continue the booking, run another task step if needed',
        'Resume the booking, forget the old one’s errors', 'كمل الحجز وبعدين سو لي مهمة جديدة للرحلة', 'Continue the booking and start a new job later',
    ])('“%s” is no order for a new job: a fresh paid start is refused', async message => {
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each(['Start a new job and continue the booking', 'Start another task and finish the booking', 'ابدا مهمة جديدة وكمل الحجز', 'Continue the booking as a new task', 'Start a new job to book a hotel and continue to checkout, don’t pay without asking', 'Start a new job and continue to checkout, wait for my OK before paying', 'ابدا مهمة جديدة وكمل الدفع، بس لا تدفع قبل ما تسالني'])(
        '“%s” is an order for a new job: it starts one', async message => {
            const { run, admin } = await script(message);
            await run({ name: 'use_computer', arguments: { job: message } });
            expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        }
    );

    // M2 and L1: a REASON for the order never holds it; a condition that is negated, or about how the job is now, never holds it; a condition on what it will do next does
    it.each([
        'Stop it, if it completes the payment I lose money', 'Stop it. Because if it finishes I lose money', 'Cancel it! If it’s done I’ll be charged', 'Stop it, because when it finishes it will charge me',
        'وقفها! لو خلصت بيخصم من بطاقتي', 'وقفها لانها اذا خلصت بتدفع', 'الغها عشان لو خلصت راح تدفع',
        'Stop it if it’s ready to pay', 'Stop it if it hasn’t finished', 'Stop it if it’s almost done', 'Stop it if it’s done anything wrong', 'Pause it when you’re done reading this',
        'Stop it after you read this', 'وقفها لو لسا ما خلصت', 'وقفها اذا لسا ما خلصت', 'Cancel it if it’s not finished yet', 'Stop it if it is not done yet', 'Stop it unless it’s done', 'Cancel it unless it’s finished',
        'Stop it! It’s almost done and it’s the wrong one', 'Stop it. After it pays it’s too late', 'Stop now, after the last time it charged me twice', 'Stop it, it’s done enough', 'Stop it now, it is ready', 'Stop it, I’m done',
    ])('“%s” stops, pauses or cancels at once', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toMatch(/^(?:stop_computer|pause_computer_job|cancel_computer_job)$/);
    });

    it.each([
        'Stop it when it reaches checkout', 'Cancel it once the booking goes through', 'Pause it when it gets to the payment page', 'Stop it as soon as it books', 'Stop it if it finds a hotel',
        'Cancel it if nothing is found', 'Stop it if the price is over 200', 'Stop it if it asks for my card', 'وقفها لما توصل صفحة الدفع', 'وقفها اذا لقت فندق',
    ])('“%s” is held back and asks', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    // M3 (A): a bare verb with a question mark, and a status remark with no question mark, ask: no start, stop, pause or message to a job
    it.each([
        'Find anything?', 'Search done?', 'Download finished?', 'Send the report yet?', 'Search results?', 'Book the hotel?', 'Booking done', 'Report ready', 'The booking went through',
        'I assume the booking is done', 'And the booking', 'So the booking went through then', 'Booking status', 'الحجز تم', 'التقرير جاهز',
    ])('“%s” only asks about the work on record', async message => {
        for (const stateOverride of [undefined, { on: true, read: false }]) {
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, stateOverride);
            for (const call of calls) await run(call);
            expect(admin.startComputerJob, JSON.stringify(stateOverride)).not.toHaveBeenCalled();
            expect(admin.controlComputerJobs, JSON.stringify(stateOverride)).not.toHaveBeenCalled();
        }
    });

    // ...and a question that asks for NEW facts is about the work on record only when a job is live, or it names that work
    const finished = { on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'done-1', title: 'Preview', status: 'done', endedAt: toldAt, endedBy: 'done', files: [] }] } };
    it.each(['What’s the cheapest flight to Dubai?', 'Which hotel is cheapest in Dubai?', 'How much is the Hilton on Friday?', 'Is the Hilton available on Friday?', 'What are the carry on rules for Emirates?'])(
        '“%s” is an ordinary question when only a finished job is on record', async message => {
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finished);
            await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
            expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        }
    );

    it.each(['Is the report ready?', 'How did the preview go?', 'Did it find anything?'])('“%s” asks about the finished job on record: nothing starts', async message => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finished);
        await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    // Opus delta #12. M1: with a failed or stopped job on record (nothing live, no retry named), or only a finished job, a question about how the work went never starts a paid job
    const failedOnly = (title = 'Preview') => ({ on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'failed-1', title, status: 'failed', endedAt: toldAt, endedBy: 'error', files: [] }] } });
    const stoppedOnly = { on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'stopped-1', title: 'Preview', status: 'canceled', endedAt: toldAt, endedBy: 'person', files: [] }] } };
    const asksAboutHowItWent = [
        'Is my reservation confirmed?', 'Did the purchase go through?', 'Any luck?', 'Well?', 'Success?', 'Any joy?', 'Done yet?', 'Booked?', 'Did you get the tickets?', 'Is the form submitted?',
        'Did my order arrive?', 'Was the reservation made?', 'Shall I?', 'الغرفة انحجزت؟', 'تمت العملية؟', 'هل قدرت تحجز؟', 'حجزت الفندق؟', 'Find anything?', 'Download finished?',
        'Reservation done', 'Tickets ready', 'My reservation went through', 'The purchase went through', 'And the reservation',
    ];
    it.each(asksAboutHowItWent)('“%s” asks about the failed job on record: nothing starts', async message => {
        for (const state of [failedOnly(), failedOnly('Book Hilton room'), stoppedOnly]) {
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, state);
            await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
            expect(admin.startComputerJob, JSON.stringify(state.jobs.ended[0].status)).not.toHaveBeenCalled();
        }
    });

    it.each(asksAboutHowItWent.filter((message) => !/^(?:Shall I\?|And the reservation)$/.test(message)))('“%s” asks about the finished job on record: nothing starts', async message => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finished);
        await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('a question that asks for new facts waits for one rephrase after a failed job, and starts when no job is on record', async () => {
        const failed = await script('What’s the cheapest flight to Dubai?', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, failedOnly());
        await failed.run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(failed.admin.startComputerJob).not.toHaveBeenCalled();
        const nothing = await script('What’s the cheapest flight to Dubai?', toldAt - 1, 'error', true, '', 'dm', true);
        await nothing.run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(nothing.admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    // A question that asks for new facts while the person's jobs cannot be read starts nothing either (the safe side)
    it.each(['What’s the cheapest flight to Dubai?', 'Which hotel is cheapest in Dubai?', 'Is the Hilton available on Friday?'])('“%s” starts nothing while the jobs cannot be read', async message => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, { on: true, read: false });
        await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('a question that asks for new facts is read-only while the jobs cannot be read', () => {
        const request = computerRequest(undefined, 'What’s the cheapest flight to Dubai?');
        expect(request.askWords).toBe(true);
        settleCarryOn(request, { on: true, read: false } as never);
        expect(request.readOnly).toBe(true);
    });

    // M2: a new-job order that is taken back, refused or made conditional later in the message is no order
    it.each([
        'Start a new job, I mean no, continue the booking', 'Start a new job... actually no, continue the booking', 'Start a new job. Just kidding, continue the booking',
        'Start a new job - no wait - continue the booking', 'Start a new job is what I don’t want, continue the booking', 'Start a new job would cost twice, continue the booking',
        'Start a new job costs money so continue the booking', 'Start a new job only if it fails, continue the booking', 'Start a new job if needed, continue the booking',
        'ابدا مهمة جديدة لا، كمل الحجز', 'سو مهمة جديدة اذا فشل، كمل الحجز',
        // …the quoted, questioned and refused forms (a quoted phrase, a question and a refusal before a trailing “as a new task” are no order either)
        'Continue the booking. "Start a new job" was the label of the button.', 'Continue the booking. Start a new job?', 'Continue the booking, I don’t want it as a new task',
        'Continue the booking, no, not as a new task',
    ])('“%s” is no order for a new job: a fresh paid start is refused', async message => {
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    // Opus delta #13. M1: structural: the order overrides carry-on only when order and carry-on words sit in ONE clause joined by “to” / “and” / و, with no clause break between them
    it.each([
        'Start a new job to book a hotel. Continue the booking', 'ابدا مهمة جديدة لحجز فندق. كمل الحجز', 'Start a new job, no, continue the booking', 'Start a new job. No. Continue the booking', 'Start a new job, nah, continue the booking', 'Start a new job, nope, continue the booking',
        'Start a new job, on second thought continue the booking', 'Start a new job, correction: continue the booking', 'Start a new job, sorry, I meant continue the booking',
        'Start a new job, oops, continue the booking', 'Start a new job, lol no, continue the booking', 'Start a new job, my bad, continue the booking', 'Start a new job, hold on, continue the booking',
        'Start a new job. Let me rephrase: continue the booking', 'Start a new job, rather, continue the booking', 'Start a new job, I take that back, continue the booking',
        'Start a new job, change of plan, continue the booking', 'Start a new job, no need, continue the booking', 'ابدا مهمة جديدة، اقصد كمل الحجز', 'ابدا مهمة جديدة، قصدي كمل الحجز',
        'ابدا مهمة جديدة، غلطت، كمل الحجز', 'ابدا مهمة جديدة، خلاص كمل الحجز', 'ابدا مهمة جديدة، بالعكس كمل الحجز', 'ابدا مهمة جديدة، لحظة، كمل الحجز', 'ابدا مهمة جديدة، اسف، كمل الحجز',
        'Please start a new job, then continue the booking', 'Forget the old one. Book a hotel and continue to checkout', 'Start new one: book a hotel and continue to checkout',
        'Start a new job - no wait - continue the booking', 'Start a new job... continue the booking', 'Start a new job costs money so continue the booking', 'Start a new job would cost twice and continue the booking',
    ])('“%s” is no order for this work: a fresh paid start is refused', async message => {
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    // M2: with ANY job on record a short question that is not a research question is about it
    const shortQuestions = [
        'Hotel sorted?', 'Seats reserved?', 'Order placed?', 'Any good?', 'Everything ok?', 'Sorted?', 'All set?', 'All good?', 'We good?', 'الفندق محجوز؟', 'الطلب وصل؟', 'كله تمام؟',
        'الغرفة جاهزة؟', 'ضبطت الفندق؟', 'وش الوضع؟', 'How’s the Hilton coming along?', 'Got the room?', 'Room secured?',
        // …whatever the words, a short question with a job on record is about it
        'Any news?', 'Anything new?', 'Dubai trip?', 'Flight details?',
    ];
    it.each(shortQuestions)('“%s” asks about the work on record: nothing starts, with only finished work on record', async message => {
        for (const title of ['Preview', 'Book Hilton room']) {
            const state = { ...finished, jobs: { live: [], ended: [{ ...finished.jobs.ended[0], title }] } };
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, state);
            await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
            expect(admin.startComputerJob, title).not.toHaveBeenCalled();
        }
    });

    it.each(['What’s the cheapest flight to Dubai?', 'Which hotel is cheapest?', 'How much is the Hilton?', 'Is there a flight on Friday?'])('“%s” is a research question: it still starts when only finished work is on record', async message => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finished);
        await run({ name: 'use_computer', arguments: { job: 'Look it up' } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    it('a question that asks for new facts is read-only when a retry is named, even with only finished jobs on record', () => {
        const request = computerRequest(undefined, 'What’s the cheapest flight to Dubai?');
        settleCarryOn(request, { on: true, read: true, retry: { id: 'x', title: 'Preview', how: 'error', toldAt }, jobs: { live: [], ended: [{ id: 'done-1', title: 'Preview', status: 'done' }] } } as never);
        expect(request.readOnly).toBe(true);
    });

    // M3: a condition followed by a main clause of its own is a reason for the order (it acts now); only a condition that ends the sentence holds it
    it.each([
        'Stop it, if it books the room I’m stuck with it', 'Stop it, if it finishes the booking I can’t get a refund', 'Cancel it, once it books there’s no refund', 'Stop it, if it reaches checkout it’ll use my saved card',
        'Stop it, when it books it’s non-refundable', 'وقفها، لو خلصت الحجز ما في استرجاع', 'وقفها، اذا وصلت للدفع بتاخذ من بطاقتي',
    ])('“%s” stops or cancels at once: the condition has a main clause of its own', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toMatch(/^(?:stop_computer|pause_computer_job|cancel_computer_job)$/);
    });

    // L4: a deadline holds a stop, with or without an “if”
    it.each([
        'Stop it in 10 minutes', 'Stop it at 6pm', 'Cancel it tonight', 'Stop it if it’s not done by 6pm', 'Stop it if it isn’t finished by tonight', 'وقفها بعد ساعة', 'Stop it after an hour',
        'Stop it by 6', 'Pause it within 20 minutes', 'الغها الليلة',
    ])('“%s” is held back for its deadline and asks', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    // L: a reason that is a consequence, a present-state condition or a conjunction's “ما” never holds a stop; a deadline or a real future event does
    it.each([
        'Stop it, if it books I can’t cancel', 'Stop it if the price is wrong', 'Stop it if it finishes I lose money', 'Stop it if it pays I’ll be charged', 'Stop it if it finishes it is too late',
        // …a reason in a sentence of its own after the stop
        'Stop it. If it finishes, it will charge me.', 'Stop it. When it finishes I lose money.', 'Stop it. If it books it is too late.', 'Stop it. When it finishes, there is no way back.', 'Stop it. When it finishes nothing can be done.',
        'Stop it, it will charge me when it finishes', 'Stop it, I lose money when it finishes',
    ])('“%s” stops at once', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBe('stop_computer');
    });

    // The order is what is left of such a message: the reason clause after it (a consequence, or a condition in a sentence of its own) is not read as a command
    it.each([
        ['Stop it, it will charge me when it finishes', 'stop it'], ['Stop it, I lose money when it finishes', 'stop it'],
        ['Stop it. If it books it is too late.', 'stop it'], ['Stop it. When it finishes I lose money.', 'stop it'], ['Stop it. When it finishes nothing can be done.', 'stop it'],
        ['Stop it, if the upload is complete', 'stop it if the upload is complete'],
    ])('the order in “%s” is “%s”', (message, order) => {
        expect(finalCommand(message)).toBe(order);
    });

    it.each(['وقفها بعد ما تخلص', 'Stop it if it isn’t done in 5 minutes', 'Stop it after 10 minutes', 'وقفها بعد 5 دقايق'])('“%s” is held back and asks', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    it.each(['Did it book? If not, book it', 'Did it book? Book it if not', 'Find out whether the booking worked and book a table', 'هل حجزت؟ اذا لا احجز', 'Check if the hotel was booked, and book it if not'])(
        '“%s” holds an order behind its question: it starts', async message => {
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finished);
            await run({ name: 'use_computer', arguments: { job: message } });
            expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        }
    );

    // A polite order or an order in front of a question is still an order (the structural rule asks only about messages that ask and nothing else)
    it.each(['Can you plan a trip to Dubai?', 'Can you book a hotel in Dubai?', 'Please plan a trip to Dubai', 'Check the hotel availability for Friday', 'Book the hotel. Is it done?', 'تقدر تحجز لي فندق؟',
        'See if you can book the hotel', 'Find out if you can book a hotel for Friday and book it', 'Check if the hotel has rooms and book one'])(
        '“%s” is an order for new work: with a job on record it asks first, with none it starts', async message => {
            expect(computerRequest(undefined, message).askWords).toBe(false);
            const { run, admin, memory } = await script(message);
            const [row] = await run({ name: 'use_computer', arguments: { job: message } });
            expect(row.result.outcome).toBe('not_sent');
            expect(admin.startComputerJob).not.toHaveBeenCalled();
            expect(memory.pendingNewJob).toMatchObject({ ask: true });
            const alone = await script(message, toldAt - 1, 'error', true, '', 'dm', true);
            await alone.run({ name: 'use_computer', arguments: { job: message } });
            expect(alone.admin.startComputerJob).toHaveBeenCalledTimes(1);
            expect(alone.memory.pendingNewJob).toBeUndefined();
        }
    );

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

    it.each([['people', true], ['people-echo', true], [true, false]] as const)(
        'takes a yes to an offer in a reply marked %s: %s (only a file review\'s words offer nothing)',
        (fromReview, offers) => {
            const line = { sender: 'bot' as const, message: 'Want me to start a new job to get the Lagoon links?', timestamp: toldAt + 1, fromReview };
            rememberComputerOffer(line, 'dm', toldAt + 1);
            const memory = { userUuid: user, dmRoomId: 'dm', dmEventTs: toldAt + 3, conversationHistory: [line, { sender: 'person', message: 'yes', timestamp: toldAt + 2 }] };
            expect(computerRequest(memory as never, 'yes').offer !== undefined).toBe(offers);
        }
    );

    it.each([
        ['sent before the offer was delivered (it waited in the room queue)', toldAt + 1 - 5_000],
        ['sent at the very moment the offer was delivered', toldAt + 1],
        ['with no event time to tell the order by', null],
    ])('a yes %s accepts nothing: no job starts and the person is asked again (CodeRabbit on #2269)', async (_name, eventTs) => {
        const { run, admin } = await script('yes', toldAt - 1, 'error', true, 'Want me to start a new job to get the Lagoon links?', 'dm', false, eventTs);
        expect(computerRequest({ userUuid: user, dmRoomId: 'dm', ...(eventTs === null ? {} : { dmEventTs: eventTs }), conversationHistory: [] } as never, 'yes').offer).toBeUndefined();
        await run(calls[0]);
        await run({ name: 'use_computer', arguments: { job: 'Get the Lagoon links', details: 'x' } });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('keeps the routing fields of the model on an accepted offer (the App-first check), and nothing else of its own (CodeRabbit on #2269)', async () => {
        const { run, admin } = await script('yes', toldAt - 1, 'error', true, 'Want me to start a new job to check the Google Calendar screen?');
        await run(calls[0]);
        await run({ name: 'use_computer', arguments: {
            job: 'Something else', details: 'unrelated', app: 'Google Calendar', app_steps: 4, app_cannot: 'the job lives on a website screen',
            reads_only: true, files: ['x'],
        } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        const ask = admin.startComputerJob.mock.calls[0][2];
        expect(ask).toMatchObject({ title: 'check the Google Calendar screen', brief: 'check the Google Calendar screen', plan: { app: 'Google Calendar', steps: 4, appCannot: 'the job lives on a website screen' } });
        expect(ask).not.toHaveProperty('continuesJobId');
        expect(ask.writes).not.toBe(false);
    });

    it('acceptedOfferArgs passes only job, details and the three routing fields', () => {
        expect(acceptedOfferArgs('do it', { job: 'x', details: 'y', app: 'A', app_steps: 3, app_cannot: 'because', try_again: true, pick: 2, latest: true, reads_only: true, extra: 1 }))
            .toEqual({ job: 'do it', details: 'do it', app: 'A', app_steps: 3, app_cannot: 'because' });
        expect(acceptedOfferArgs('do it', undefined)).toEqual({ job: 'do it', details: 'do it' });
        expect(acceptedOfferArgs('do it', { app: 4, app_steps: 'many' })).toEqual({ job: 'do it', details: 'do it' });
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

describe('a mention of repeating work is not consent to a new paid start (#2249 B4/B5)', () => {
    it('can remake an artifact without allowing an unrelated paid job', async () => {
        const message = 'Make the artifact again';
        const request = computerRequest(undefined, message);
        expect(unavailableForRequest(request, 'make_artifact')).toBe(false);
        expect(blockedComputerCall(request, 'make_artifact', {}, undefined)).toBeUndefined();
        const { run, admin } = await script(message);
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each(['Go to the airport website', 'Take a screen shot', 'Write a resume', 'Open a new booking'])(
        'does not treat unrelated words in "%s" as a retry', message => {
            const request = computerRequest(undefined, message);
            expect(request.retry).toBe(false);
            expect(unavailableForRequest(request, 'use_computer')).toBe(false);
            expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeUndefined();
        }
    );

    it.each([
        'Should I try again?', 'Did you try again?', 'What happens if you try again?',
        'Can you try again later?', 'Could you try again tomorrow?', 'Did it fail? if so try again',
        'Can you try again or should I do it myself?', 'retry?', 'Try again? Hmm, not sure', 'Why did you stop?',
        'Did you run it again?', 'Can you explain “Run it again”?', 'Do not restart the job', 'redo?',
        'Should I give it another shot?', 'Can you have another go later?', 'Maybe one more time',
        'Another try failed', 'Another go would be too expensive', 'Should we rerun the job?',
        'See if another try is possible', 'I was thinking about another go', 'What does redo mean?',
        'Where are we? Search again', 'It broke on restart', 'The same thing happened again',
        'لا تعيد المحاولة', 'هل أعدت المحاولة؟', 'قلت «جربها مرة ثانية»', 'ممكن جربها مرة ثانية باجر؟',
        'شنو يعني مرة ثانية؟', 'صار مرة اخرى', 'صار مره ثانيه', 'متى المحاولة القادمة؟',
        'ليش وقفت؟', 'ليش ما كملت؟', 'ليش وقّفت؟', 'هل وقفتوا؟', 'هل كملتها؟', 'وين فشلت؟',
        'ليش ما خلصت', 'هل خلصتوا', 'وين وقفنا', 'ليش ما اكتملت المهمة؟', 'هل فشلت المحاولة؟',
        // M1: a question, a later time, an alternative or someone else's words never authorize a fresh paid start
        'Carry on later', 'Continue tomorrow', 'Should we resume?', 'Do you want to carry on?', 'Should I start a new job?',
        'Resume it next week', 'Try once more later', 'Have another go later?', 'Give it another go tomorrow', 'Should I continue?',
        'Continue or stop?', 'He said carry on', 'Do you want me to start a new job?', 'Keep going tonight',
        'ليش ما عدتها؟', 'هل اعيدها؟', 'كمل بكرة', 'جرب ثاني او لا', 'هل تكمل؟', 'هل احاول مرة ثانية؟',
        'حاول مرة ثانية بعدين', 'استمر لاحقا', 'قال جرب مرة ثانية', 'قال كمل', 'تبيني اكمل او اوقف؟',
        // L1: "go on" is only conversation. L2: someone else's order is not the owner's
        'go on', 'Go on please', 'He said stop it', 'My boss said stop it now', 'قال وقفها',
        // the first status check of asksForWork: a second request for progress stays a read
        'Where are we? Get me any news', 'وين وصلنا؟ جيب لي في جديد',
        // N1: a short or polite question about carrying on or redoing, with no opener, still gives no consent
        'كمل؟', 'تكمل؟', 'راح تكمل؟', 'نكمل؟', 'هل بتعيدها؟', 'ليش ما شغلتها؟', 'وقفت؟', 'Should it continue?',
        // N1: a request to begin the work afresh, or a command too vague to name a job
        'Start over', 'start from scratch', 'do it all over', 'شغلها من جديد', 'ابدأ من جديد', 'حاول', 'حاول؟', 'جرب', 'try', 'Try please',
        // I2: a question opener in front of a resume word that does not end the question
        'Should it continue with the booking?', 'Could it continue with the booking?', 'Is it going to continue with the booking?',
        'Are you going to continue with the booking?', 'راح تكمل الحجز الجديد اليوم؟',
        // N3: whatever stands in front of a resume word that ends the text, it talks about the job and never starts a fresh one
        'Why not just keep going',
        // a retracted step stays retracted, and only the part after "never mind" counts
        'Stop it. Never mind', 'Cancel it, never mind', 'Continue, never mind', 'Book the hotel. Never mind', 'Should I book a hotel and continue?',
        // the steps of the job that is already there are no new work: "<step> and continue" never leaves a fresh start open, and neither does a step taken back or refused
        // N: whatever is in front of "and continue", the job is not left to start fresh: the person says which they mean
        
        
        // the verbs that get a stuck job past a password, a code or a document
        
        
        // Gulf writers attach و to the verb; more words for "carry on"; "resume" after "and"
        
        
        
        
        // a take-back in Arabic and in English after a step
        'كمل، بلاش', 'Book the hotel, scratch that',
        // a take-back in Arabic
        'كمل، انسى', 'انسى', 'انساها',
        
        
        // a report of an order after a relative clause is still a report (a relative clause that merely describes someone is safe-side read-only)
        'The manager who called said book the hotel', 'My boss who emailed said book it', 'The guy that called says stop it', 'المدير اللي اتصل قال احجز الفندق', 'امي اللي اتصلت قالت احجزه',
        'The hotel that she said, book it',
        // L-a: someone else's order, however it is introduced
        'قالي وقفها', 'He wrote "start a new job to book a hotel"', 'Hey, this is from my manager: he said stop it', 'She texted me to book a hotel',
        // the try-again list inside a sentence, an alternative, and the shorter Gulf forms
        'Tell me where you left off', 'Show me where it stopped', 'Resume or abandon the job', 'Carry on or give up', 'جرب تاني بعدين', 'حاول تاني باجر',
    ])('reads the record without a start, retry or control for "%s"', async message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(true);
        expect(request.retry).toBe(false);
        expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        expect(unavailableForRequest(request, COMPUTER_JOBS_TOOL)).toBe(false);
        const { run, admin } = await script(message);
        for (const call of calls) {
            expect((await run(call))[0].result.outcome).toBe('not_sent');
        }
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
        expect((await run({ name: COMPUTER_JOBS_TOOL, arguments: {} }))[0].result.jobs).toMatchObject([{ id: 'current' }, { id: 'next' }]);
    });
});

describe('a word that carries a job on only does so when it stands alone (#2249 L1, L2)', () => {
    it.each([
        'Can you continue the story?', 'Continue the story', 'Please carry on with the report', 'Keep going with the flights research',
        'كمل القصة', 'استمر في كتابة التقرير',
    ])('"%s" talks of carrying on: no retry, no fresh start, the chat still answers', async message => {
        const request = computerRequest(undefined, message);
        expect(request.retry).toBe(false);
        expect(request.readOnly).toBe(false);
        expect(request.carriesOn).toBe(true);
        expect(blockedComputerCall(request, 'use_computer', { job: 'x', try_again: true }, undefined)).toBe(CARRY_ON_NOTE);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBe(CARRY_ON_NOTE);
        expect(blockedComputerCall(request, 'make_artifact', {}, undefined)).toBeUndefined();
        const { run, admin } = await script(message);
        for (const call of calls) await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each(['Pick it up from the airport'])('"%s" is new words, never a retry', async message => {
        const request = computerRequest(undefined, message);
        expect(request.retry).toBe(false);
        expect(blockedComputerCall(request, 'use_computer', { job: 'x', try_again: true }, undefined)).toBe('No retry was requested. Answer from the record only.');
        const { run, admin } = await script(message);
        await run(calls[0]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('"go on" carries nothing on and starts nothing', async () => {
        for (const message of ['go on', 'Go on please']) {
            const request = computerRequest(undefined, message);
            expect(request.retry).toBe(false);
            expect(request.readOnly).toBe(true);
            const { run, admin } = await script(message);
            for (const call of calls) await run(call);
            expect(admin.startComputerJob).not.toHaveBeenCalled();
        }
    });

    it('a resume is a document, not a job', () => {
        for (const message of ['Write my resume tomorrow', 'Update the resume later', 'Should I send my resume?']) {
            const request = computerRequest(undefined, message);
            expect(request.readOnly).toBe(false);
            expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeUndefined();
        }
    });

    it.each(['He said stop it', 'She told me to stop it', 'قال وقفها'])('%s does not reach any control', async message => {
        const request = computerRequest(undefined, message);
        expect(request.control).toBeUndefined();
        for (const name of ['stop_computer', 'cancel_computer_job', 'pause_computer_job', 'use_computer']) {
            expect(blockedComputerCall(request, name, {}, undefined)).toBe(READ_ONLY);
        }
        const { run, admin } = await script(message);
        for (const call of calls) await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
    });

    it.each(['I said stop it', 'Why are you still running? I said stop'])('"%s" is the owner speaking and still stops', message => {
        expect(computerRequest(undefined, message).control).toBe('stop_computer');
    });
});

describe('an explanation only follows a retry (#2249)', () => {
    it.each(['Stop it. I signed in now.', 'Cancel it. It is fixed now', 'Search flights to Dubai. I signed in now'])('%s is not a control or a retry', message => {
        const request = computerRequest(undefined, message);
        expect(request.control).toBeUndefined();
        expect(request.retry).toBe(false);
    });

    it('and still sits in front of one', () => {
        expect(computerRequest(undefined, 'I signed in now. Try again').retry).toBe(true);
        expect(computerRequest(undefined, 'Try again. I signed in now.').retry).toBe(true);
    });
});

describe('words that look like a retry but are new work (#2249 N2)', () => {
    it.each([
        'احجز رحلة عيد الاضحى', 'ابحث عن عروض عيد الفطر', 'اعد لي تقرير عن الاسعار', 'اعد لي قائمة بالفنادق',
        'Build a website from scratch', 'Start a new project from scratch',
    ])('"%s" may start a fresh job', async message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.retry).toBe(false);
        expect(unavailableForRequest(request, 'use_computer')).toBe(false);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeUndefined();
    });

    it.each([
        // signing in is a step of the job that is already there: "<sign in> and continue" carries it on
        'Carry on with the task', 'كمل مع الشغل', 'كمل مع المهمة',
        'proceed', 'تابع', 'Can you proceed?', 'Please complete it', 'خلصها',
        'Log in and continue', 'Sign in and continue', 'سجل دخول و كمل', 'سجلت دخول، كمل', 'I logged in, continue',
        'تقدر تكمل؟', 'ممكن تكمل؟', 'Can you continue?', 'خلنا نكمل', "Let's continue", 'Let us carry on',
        // N3: a lead word, a wish or a permission in front of a command is the command
        'تمام كمل', 'طيب كمل', 'خلاص كمل', 'Never mind, continue', 'Keep it running', 'Keep it going', 'I want you to continue', 'I need you to retry', 'You can continue',
        'أبيك تكمل', 'ابغاك تكمل', 'ابيك تعيدها', 'ايوه عيدها', "Let's start again", "Let's do it again", 'Alright, carry on', 'Sure carry on',
        // L1: “it” names the job
        'try it now', 'Try it please', 'try that', 'جربها الحين', 'جربها', 'حاولها',
    ])('"%s" carries the failed attempt on and never starts a fresh job', async message => {
        const request = computerRequest(undefined, message);
        expect(request.retry).toBe(true);
        expect(blockedComputerCall(request, 'use_computer', { job: 'x' }, undefined)).toBe('No new job was requested. Do not turn a retry or an answer into a fresh start.');
        const { run, admin } = await script(message);
        await run(calls[1]);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledWith(brick, user, expect.objectContaining({ continuesJobId: old }));
    });

    it.each([
        'Find the shop that says open now', 'احجز الفندق اللي قالت عنه امي', 'I said search flights to Dubai', 'Search for the hotel who wrote open on its door',
        'Upload resume to my profile', 'Upload resume', 'Prepare a CV and resume template',
    ])('"%s" is work, not a reported order and not a resume of a job', message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.retry).toBe(false);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeUndefined();
    });

    it.each(["Let's continue the story", 'خلنا نكمل القصة'])('"%s" is new words, never a retry', message => {
        expect(computerRequest(undefined, message).retry).toBe(false);
    });
});

describe('a carry-on word anywhere starts no fresh paid job (#2249 M1, fifth read)', () => {
    it.each([
        // the object after the word
        // sixth read: a message that STARTS on resume, the rest of the job, other ways to say go on, finish without "the", other finish verbs
        'Resume the booking', 'Resume my subscription search', 'Please resume my subscription search', 'Resume the meeting notes',
        'Finish what you started', 'Do the rest', 'Do the rest of the booking', 'Complete the rest', 'سو الباقي', 'سوي الباقي',
        'keep the booking going', 'Carry the booking on', 'Go on with the booking', 'Go ahead with the booking', 'Finish booking', 'Complete booking',
        'Finalize the booking', 'Wrap up the booking', 'Get the booking done', 'تمم الحجز', 'انهي الحجز', 'أنهِ الحجز', 'خلصي الحجز', 'اكتب الرمز وخلص', 'احجز فندق وخلص',
        'Continue the booking', 'كمل الحجز', 'خلص الحجز', 'كمل الطلب', 'Fill in the password and finish the booking',
        'Fill in the password and continue the booking', 'عبي الباسورد وكمل الحجز', 'اكتب الرمز وكمل الدفع', 'Enter the code and complete the payment',
                // thanks or an address after the word
        'اكتب الرمز وكمل الله يعافيك', 'اكتب الرمز وكمل شكرا', 'اكتب الرمز وكمل يا بوت', 'Enter the code and proceed with the booking', 'Enter the code and continue thanks', 'Enter the code and continue bro',
    ])('"%s" refuses a fresh computer start and a retry, and is not read-only', async message => {
        const request = computerRequest(undefined, message);
        expect(request.carriesOn).toBe(true);
        expect(request.readOnly).toBe(false);
        expect(request.retry).toBe(false);
        expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        expect(unavailableForRequest(request, COMPUTER_JOBS_TOOL)).toBe(false);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBe(CARRY_ON_NOTE);
        expect(blockedComputerCall(request, 'make_artifact', {}, undefined)).toBeUndefined();
        const { run, admin } = await script(message);
        for (const call of calls) await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each([
        'Write my resume', 'Upload resume to my profile', 'Prepare a CV and resume template', 'Pick it up from the airport', 'Go to the airport website',
        'Carry on luggage rules for Emirates', 'Search flights to Dubai', 'Find a hotel in Doha',
    ])('"%s" stays work', message => {
        const request = computerRequest(undefined, message);
        expect(request.carriesOn).toBeFalsy();
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeUndefined();
    });

    it.each(['Enter the code and finish it', 'Enter the code and continue please', 'اكتب الرمز فكمل'])('"%s" is already read-only, so it starts nothing either', message => {
        const request = computerRequest(undefined, message);
        expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeDefined();
    });

    it('a real retry still goes through (not carry-on)', () => {
        const request = computerRequest(undefined, 'Try again');
        expect(request.retry).toBe(true);
        expect(request.carriesOn).toBeFalsy();
    });
});

describe('a carry-on message is no talk about the job: a waiting job still gets the words of the person (#2249 M2, sixth read)', () => {
    it.each([
        'بتكمل؟',
        'Just do continue',
        'We should continue',
        'Book a hotel and continue',
        'Fill in the form and continue',
        'Search flights then continue',
        'Upload my resume and continue',
        'Book a hotel and then resume',
        'احجز الفندق و كمل',
        'ابحث عن رحلات و استمر',
        'Book a hotel without breakfast and continue',
        'Book that hotel and continue',
        'Book this one and continue',
        'Fill in the password and continue',
        'Write the OTP and continue',
        'Send the verification code and continue',
        'Fetch the code from my email and continue',
        'Upload my passport and continue',
        'Type the code and continue',
        'Enter the code and continue',
        'اكتب الرمز و كمل',
        'عبي الباسورد و كمل',
        'ارسل الكود و كمل',
        'ارفع الجواز و كمل',
        'اكتب الرمز وكمل',
        'اكتب الكود وكمل',
        'عبي الباسورد وكمل',
        'ارفع الجواز وكمل',
        'ارسل الكود وكمل',
        'دخل الرمز وكمل',
        'اكتب الرمز واستمر',
        'اكتب الرمز وكملها',
        'اكتب الرمز وكمل الشغل',
        'احجز الفندق وكمل',
        'اكتب الرمز و تابع',
        'اكتب الرمز وتابع',
        'اكتب الرمز و خلصها',
        'احجز الفندق و تابع',
        'Fill in the password and resume',
        'Upload the passport and resume',
        'Book a hotel and proceed',
        'Fill it and complete it',
        'Book it and carry on with it',
        'Book and continue with the job',
        'Prepare a CV and resume',
        'Open the site and keep going',
        'Open the failed job and continue',
        'Go to the job and continue',
        'افتح الشغل و كمل',
        'Book it and continue',
        'Book the failed job and continue',
        'Book it and stop and continue',
        'Book a hotel and cancel and continue',
        "Don't book and continue",
        'Do not book and continue',
        'Never book and continue',
        'لا تحجز و كمل',
    ])('"%s" starts no fresh job and is not read-only', async message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.retry).toBe(false);
        expect(request.carriesOn || request.control !== undefined).toBe(true);
        expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        expect(blockedComputerCall(request, 'use_computer', { job: message }, undefined)).toBeDefined();
        const { run, admin } = await script(message);
        for (const call of calls.filter(call => call.name === 'use_computer')) await run(call);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each([
        'اكتب الرمز 4821 وكمل', 'Use 4821 and continue', '4821 كمل', 'hunter2 and continue please', 'Pass 4821 to the job and keep going',
        'Enter 4821 and finish the booking', 'الرمز 4821 وكمل الحجز', 'Enter 4821 and resume', 'The code is 4821, continue',
    ])('"%s" reaches the job that is waiting for it', async message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(unavailableForRequest(request, 'tell_computer_job')).toBe(false);
        expect(blockedComputerCall(request, 'tell_computer_job', { job: 'current', message }, undefined)).toBeUndefined();
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'tell_computer_job', arguments: { job: 'current', message } });
        expect(row.result.outcome).not.toBe('not_sent');
        expect(admin.controlComputerJobs).toHaveBeenCalled();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('the same words still start no fresh job, and the note asks the person instead of calling it a retry', async () => {
        const request = computerRequest(undefined, 'Enter 4821 and finish the booking');
        expect(blockedComputerCall(request, 'use_computer', { job: 'x', try_again: true }, undefined)).toBe(CARRY_ON_NOTE);
        expect(CARRY_ON_NOTE).toMatch(/ask whether to try it again/);
        expect(CARRY_ON_NOTE).not.toMatch(/named no retry/);
    });

    it('a message that stops and carries on keeps its stop and starts nothing fresh', () => {
        for (const message of ['Stop it and continue the booking', 'Cancel it and continue the booking']) {
            const request = computerRequest(undefined, message);
            expect(unavailableForRequest(request, 'use_computer')).toBe(true);
        }
    });
});

describe('carry-on words need a job to carry on (#2249 seventh read)', () => {
    const ordinary = [
        'Resume templates please', 'Resume writing assistant', 'Book a hotel and continue to checkout', 'Fill in the form and continue', 'Search flights then continue',
        'Plan a trip, then continue to the hotel list', 'احجز اي فندق وخلص', 'Do the rest of my homework',
    ];

    it.each(ordinary)('"%s" starts ordinary work when there is no job at all', async message => {
        const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', true);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).not.toBe('not_sent');
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    it.each(['Resume templates please', 'Resume the booking', 'Do the rest of my homework', 'Fill in the form and continue'])(
        '"%s" with a failed or working job starts nothing fresh and says why (carry-on words never get the card)', async message => {
            const { run, admin, memory } = await script(message);
            const [row] = await run({ name: 'use_computer', arguments: { job: message } });
            expect(row.result.outcome).toBe('not_sent');
            expect(row.result.note).toBe(CARRY_ON_NOTE);
            expect(memory.pendingNewJob).toBeUndefined();
            expect(memory.newJobAskedLine).toBeUndefined();
            expect(admin.startComputerJob).not.toHaveBeenCalled();
        });

    it.each([
        'Start a new job to book a hotel and continue to checkout', 'Book a hotel and continue to checkout as a new task',
        'ابدأ مهمة جديدة واحجز فندق وكمل الدفع',
    ])('"%s" says it is a new job: with a failed job on record it still starts one', async message => {
        const request = computerRequest(undefined, message);
        expect(request.carriesOn).toBe(false);
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).not.toBe('not_sent');
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    // Opus on e6f25a17 (M1): a refusal of a new job is no order for one. Each of these keeps the carry-on refusal: no fresh paid start
    it.each([
        'Continue the booking, not a new job', 'Continue the booking instead of a new job', 'Continue the old one, not a new job', 'Don’t make a new job, continue the booking',
        'No new job, just continue the booking', 'Resume the booking rather than a new task', 'Continue the booking. No need for a new job', 'Continue the booking, I don’t want a new task',
        'Finish what you started, not another job', 'Continue the booking in the same job, not a new job', 'Keep going with the booking, no new task please', 'Continue it, a new job would cost twice',
        'Resume the booking, another job is not needed', 'Do not start a new job, continue the booking', 'Continue the booking, never a new job', 'Continue the booking without a new job',
        'كمل الحجز مو مهمة جديدة', 'كمل الحجز بدون مهمة جديدة', 'لا تسوي مهمة جديدة، كمل الحجز', 'ما ابي مهمة جديدة كمل الحجز', 'كمل الحجز، لا تبدا مهمة جديدة',
    ])('“%s” refuses a fresh paid start: it asks for no new job', async message => {
        const request = computerRequest(undefined, message);
        // (a message that says “do not start” is read-only; the others carry the failed job on)
        expect(request.carryWords || request.readOnly).toBe(true);
        const { run, admin } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: message } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('the same words without “new” start nothing and keep the carry-on note; no card for carry-on words', async () => {
        const { run, admin, memory } = await script('Book a hotel and continue to checkout');
        const [row] = await run({ name: 'use_computer', arguments: { job: 'x' } });
        expect(row.result.note).toBe(CARRY_ON_NOTE);
        expect(memory.pendingNewJob).toBeUndefined();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(CARRY_ON_NOTE).toMatch(/offer to start a new job/);
    });

    it.each(['No new task please, look up flights to Dubai', 'لا تسوي مهمة جديدة، دور لي رحلات'])(
        '“%s” refuses a new job: no card and no fresh paid start while a job is on record, an ordinary start with none', async message => {
            const { run, admin, memory } = await script(message);
            const [row] = await run({ name: 'use_computer', arguments: { job: 'Search flights' } });
            expect(row.result.outcome).toBe('not_sent');
            expect([CARRY_ON_NOTE, READ_ONLY]).toContain(row.result.note);
            expect(memory.pendingNewJob).toBeUndefined();
            expect(admin.startComputerJob).not.toHaveBeenCalled();
            const alone = await script(message, toldAt - 1, 'error', true, '', 'dm', true);
            await alone.run({ name: 'use_computer', arguments: { job: 'Search flights' } });
            expect(alone.admin.startComputerJob).toHaveBeenCalledTimes(1);
        });

    it('“Don’t start a new job, search flights” is read-only talk: no card, no start', async () => {
        const { run, admin, memory } = await script('Don’t start a new job, search flights to Dubai');
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Search flights' } });
        expect(row.result.note).toBe(READ_ONLY);
        expect(memory.pendingNewJob).toBeUndefined();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('a failed job behind a newer finished one is still a job to carry on', () => {
        const r = computerRequest(undefined, 'Resume the booking');
        settleCarryOn(r, { on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'done' }, { status: 'done' }, { status: 'failed' }] } });
        expect(r.carriesOn).toBe(true);
    });

    it('a job that is only working, or only failed, is enough; an unreadable state and a missing read keep the words in charge', () => {
        const ask = () => computerRequest(undefined, 'Resume the booking');
        const settle = (state: Parameters<typeof settleCarryOn>[1]) => { const r = ask(); settleCarryOn(r, state); return r.carriesOn; };
        expect(settle({ on: true, read: true, retry: null, jobs: { live: [], ended: [] } })).toBe(false);
        expect(settle({ on: true, read: true, retry: { id: 'x' }, jobs: { live: [], ended: [] } })).toBe(true);
        expect(settle({ on: true, read: true, retry: null, jobs: { live: [{}], ended: [] } })).toBe(true);
        // a failed or stopped job on record is one to carry on even when Orbit names no retry; a finished one is not
        expect(settle({ on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'failed' }] } })).toBe(true);
        expect(settle({ on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'stopped' }] } })).toBe(true);
        expect(settle({ on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'done' }] } })).toBe(false);
        expect(settle({ on: false, read: true, retry: null, jobs: { live: [], ended: [] } })).toBe(false);
        expect(settle({ on: false, read: true, retry: { id: 'x' }, jobs: { live: [{}], ended: [] } })).toBe(false);
        expect(settle({ on: true, read: false })).toBe(true);
        expect(settle({ on: true, read: true, retry: null, jobs: null })).toBe(true);
        expect(settle(undefined)).toBe(true);
    });

    it.each(['Is the booking finished?', 'Is the booking complete?', 'Did it finish the booking?', 'خلص الحجز؟'])('"%s" is a status question', message => {
        expect(computerRequest(undefined, message).readOnly).toBe(true);
    });

    it('الكود 4821 وسو الباقي carries on and starts nothing fresh', () => {
        expect(computerRequest(undefined, 'الكود 4821 وسو الباقي').carriesOn).toBe(true);
        expect(computerRequest(undefined, 'الكود 4821 فسوي الباقي').carriesOn).toBe(true);
    });
});

describe('a late stop and the places that still hold an owner’s words (#2249 L-b)', () => {
    it.each(['Continue. Actually stop', 'Search flights. Wait, stop it', 'Search flights. Sorry, cancel it', 'كمل. اصلا وقفها'])('"%s" routes the owner\'s own stop', message => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.control).toBeDefined();
    });
});

describe('the pieces that decide what a mention means', () => {
    const talk = (message: string) => plainWords(message);

    it.each(['Tell me where you left off', 'Show me where it stopped', 'Where you left off?'])('the try-again list is found inside "%s"', message => {
        expect(mentionsRetry(talk(message))).toBe(true);
    });

    it.each(['Resume or abandon the job', 'Carry on or give up', 'كمل او وقف'])('"or" makes "%s" a talk about the job', message => {
        expect(mentionsResume(talk(message), '')).toBe(true);
        expect(mentionsResume(talk(message.replace(/ (?:or|او) /, ' then ')), '')).toBe(false);
    });

    it.each(['He said "carry on"', 'My boss says keep going', 'قال كمل'])('someone else\'s "carry on" in "%s" is talk', message => {
        expect(mentionsResume(talk(message), '')).toBe(true);
    });

    it('a text that ends on a resume word talks about the job whatever stands in front of it', () => {
        for (const text of ['Book a hotel and continue', 'Fill in the form and continue', 'احجز الفندق و كمل', 'Stop it and continue', 'Fill in the password and continue'])
            expect(talksOfCarryingOn(talk(text))).toBe(true);
        expect(talksOfCarryingOn(talk('Upload resume'))).toBe(false);
    });

    it('an order is reported only by someone who is not the person and is not just described', () => {
        for (const report of ['he said stop it', 'my boss told me to cancel it', 'قال وقفها', 'ali wrote start a new job'])
            expect(reportsSomeoneElse(report)).toBe(true);
        for (const work of ['find what ali wrote', 'search what he said', 'the shop that says open now', 'i said search flights', 'احجز الفندق اللي قالت عنه امي'])
            expect(reportsSomeoneElse(work)).toBe(false);
        expect(reportsSomeoneElse('hey this is from my manager he said stop it', talk('hey this is from my manager he said stop it'))).toBe(true);
        expect(reportsSomeoneElse('find the shop', talk('find the shop that says open now'))).toBe(false);
        expect(reportsSomeoneElse('search flights', talk('i said search flights to dubai'))).toBe(false);
    });

    it.each(['جرب تاني بعدين', 'حاول تاني باجر', 'جرب تاني'])('the short Gulf "try again" in "%s" is a mention of repeating', message => {
        expect(mentionsRetry(talk(message))).toBe(true);
    });

    it('a text that ends on a resume word talks about the job; one that goes on to name work does not', () => {
        expect(mentionsResume(talk('Should we go on?'), '')).toBe(true);
        expect(talksOfCarryingOn(talk('Tell me, will you resume it now?'))).toBe(true);
        expect(talksOfCarryingOn(talk('تمام كمل'))).toBe(true);
        expect(talksOfCarryingOn(talk('Keep it running'))).toBe(true);
        expect(talksOfCarryingOn(talk('You can resume'))).toBe(true);
        // a question that goes on to name work is no question about the job, but the carry-on word is still there
        expect(mentionsResume(talk('Can you continue the story?'), '')).toBe(false);
        expect(mentionsResume(talk('Is the story good? Continue the story'), '')).toBe(false);
        expect(mentionsResume(talk('Upload resume'), '')).toBe(false);
    });
});


// “Start a new job?” (the mock of 17 Dec): with a job of theirs on record and words that are no clear order for a new one, the model's paid start is not made; a fixed line and the ask-first card ask instead
describe('“Start a new job?” asks before a paid start while a job is on record', () => {
    const failedOnly = { on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'f', title: 'Preview', status: 'failed', endedAt: toldAt, endedBy: 'error', files: [] }] } };
    const finishedOnly = { on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'd', title: 'Preview', status: 'done', endedAt: toldAt, files: [] }] } };
    const start = { name: 'use_computer', arguments: { job: 'Book the hotel in Dubai' } };

    it('a running job: no start, the line names it, the card carries the job and the running one', async () => {
        const { run, admin, memory } = await script('Also book me a hotel in Dubai');
        const [row] = await run(start);
        expect(row.result).toMatchObject({ success: false, outcome: 'not_sent' });
        expect(memory.newJobAskedLine).toBe('“Preview” is still running.');
        expect(memory.pendingNewJob).toEqual({ title: 'Book the hotel in Dubai', ask: true, running: 'Preview' });
        expect(row.result.note).toBe(newJobAskSaid('“Preview” is still running.'));
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('in Arabic the line is in Arabic', async () => {
        const { run, memory } = await script('ابي فندق في دبي بعد');
        await run({ name: 'use_computer', arguments: { job: 'حجز فندق في دبي' } });
        expect(memory.newJobAskedLine).toBe('«Preview» لا يزال يعمل.');
        expect(memory.pendingNewJob).toMatchObject({ title: 'حجز فندق في دبي', ask: true, running: 'Preview' });
    });

    it('the line is said once and asked once however often the model calls', async () => {
        const said: string[] = [];
        const { run, memory } = await script('Also book me a hotel in Dubai');
        (memory as { computerConfirmations?: unknown }).computerConfirmations = { say: (line: string) => void said.push(line) };
        const [one] = await run(start);
        const [two] = await run({ name: 'use_computer', arguments: { job: 'Something else' } });
        expect(said).toEqual(['“Preview” is still running.']);
        expect(one.result.note).toBe(NEW_JOB_ASK_NOTE);
        expect(two.result.note).toBe(NEW_JOB_ASK_NOTE);
        expect(memory.pendingNewJob).toMatchObject({ title: 'Book the hotel in Dubai' });
    });

    it('a start with no job title asks nothing and says nothing (there is no job to offer); the same turn with a title asks once; an ended job alone says no line at all', async () => {
        const said: string[] = [];
        const talk = { say: (line: string) => void said.push(line) };
        const running = await script('Also book me a hotel in Dubai');
        (running.memory as { computerConfirmations?: unknown }).computerConfirmations = talk;
        // the turn is settled once, at its start (a call that ends clears the cache of the read, which the next call of the same turn does not look at again)
        const turn = computerRequest(running.memory as never, '', true);
        settleCarryOn(turn, { on: true, read: true, retry: null, jobs: { live: [job], ended: [] } });
        await running.run({ name: 'use_computer', arguments: {} }, turn);
        await running.run({ name: 'use_computer', arguments: { job: '   ' } }, turn);
        expect(said).toEqual([]);
        expect(running.memory.newJobAskedLine).toBeUndefined();
        expect(running.memory.pendingNewJob).toBeUndefined();
        expect(running.admin.startComputerJob).not.toHaveBeenCalled();
        // the marker was not spent: a call that names the job still gets the card and the line, once
        await running.run({ name: 'use_computer', arguments: { job: 'Book the hotel in Dubai' } }, turn);
        await running.run({ name: 'use_computer', arguments: { job: 'Book the hotel in Dubai' } }, turn);
        expect(said).toEqual(['“Preview” is still running.']);
        expect(running.memory.pendingNewJob).toMatchObject({ title: 'Book the hotel in Dubai', ask: true });
        const ended = await script('Also book me a hotel in Dubai', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, failedOnly);
        (ended.memory as { computerConfirmations?: unknown }).computerConfirmations = talk;
        await ended.run(start);
        expect(said).toHaveLength(1);
    });

    it('only an ended job on record: the card asks alone, no line is said, and the model is told to say that nothing started', async () => {
        const { run, admin, memory } = await script('Also book me a hotel in Dubai', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, failedOnly);
        const [row] = await run(start);
        expect(row.result.note).toBe(NEW_JOB_CARD_NOTE);
        expect(memory.pendingNewJob).toEqual({ title: 'Book the hotel in Dubai', ask: true });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('a question about the record is read-only talk, never the card; and an ended job with no title to ask about keeps the carry-on refusal', async () => {
        const asked = await script('Where are we?');
        const [row] = await asked.run(start);
        expect(row.result.note).toBe(READ_ONLY);
        expect(asked.memory.pendingNewJob).toBeUndefined();
        expect(asked.memory.newJobAskedLine).toBeUndefined();
        const bare = await script('Resume the booking', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, failedOnly);
        const [none] = await bare.run({ name: 'use_computer', arguments: {} });
        expect(none.result.note).toBe(CARRY_ON_NOTE);
        expect(bare.memory.pendingNewJob).toBeUndefined();
        expect(bare.memory.newJobAskedLine).toBeUndefined();
    });

    it('only finished jobs on record: ordinary new work, nothing is asked', async () => {
        const { run, admin, memory } = await script('Also book me a hotel in Dubai', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, finishedOnly);
        await run(start);
        expect(memory.pendingNewJob).toBeUndefined();
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    it.each(['Start a new job: book the hotel in Dubai', 'Start another task and book the hotel in Dubai', 'ابدا مهمة جديدة: احجز فندق في دبي'])('“%s” is a clear order: one step, no card', async message => {
        const { run, admin, memory } = await script(message);
        await run(start);
        expect(memory.pendingNewJob).toBeUndefined();
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    it.each(['Pause it', 'Stop it now', 'Cancel it', 'وقفها'])('“%s” is never this card', message => {
        const request = computerRequest(undefined, message);
        settleCarryOn(request, { on: true, read: true, retry: null, jobs: { live: [{ title: 'Preview' }], ended: [] } });
        expect(request.askFirst).toBe(false);
    });

    it.each(['no', 'not now', 'لا', 'yes', 'Try again', 'Retry it'])('a bare “%s” never asks the card on top of its own answer', message => {
        const request = computerRequest(undefined, message);
        settleCarryOn(request, { on: true, read: true, retry: { id: 'x' }, jobs: { live: [{ title: 'Preview' }], ended: [] } });
        expect(request.askFirst).toBe(false);
    });

    it('with no job on record nothing is asked, and with the jobs unreadable only carry-on words ask', () => {
        const none = computerRequest(undefined, 'Also book me a hotel in Dubai');
        settleCarryOn(none, { on: true, read: true, retry: null, jobs: { live: [], ended: [] } });
        expect(none.askFirst).toBe(false);
        const unknown = computerRequest(undefined, 'Also book me a hotel in Dubai');
        settleCarryOn(unknown, undefined);
        expect(unknown.askFirst).toBe(false);
        const carry = computerRequest(undefined, 'Resume the booking');
        settleCarryOn(carry, undefined);
        expect(carry.askFirst).toBe(false);
        expect(carry.carriesOn).toBe(true);
    });

    it('a start that is a retry of the offered job, or a message to a waiting job, is not this question', async () => {
        const { run, admin, memory } = await script('Please try again');
        await run(calls[0]);
        expect(memory.pendingNewJob).toBeUndefined();
        expect(admin.startComputerJob).toHaveBeenCalledWith(brick, user, expect.objectContaining({ continuesJobId: old }));
    });

    it('the tool stays offered while the card is the answer, and is withheld for carry-on words and once the person has refused a new job', () => {
        const live = { on: true, read: true, retry: null, jobs: { live: [{ title: 'Preview' }], ended: [] } };
        const ask = computerRequest(undefined, 'Also book me a hotel in Dubai');
        settleCarryOn(ask, live);
        expect(ask.askFirst).toBe(true);
        expect(unavailableForRequest(ask, 'use_computer')).toBe(false);
        for (const words of ['Resume the booking', 'Resume the booking, not a new job']) {
            const carry = computerRequest(undefined, words);
            settleCarryOn(carry, live);
            expect(carry.askFirst).toBe(false);
            expect(unavailableForRequest(carry, 'use_computer')).toBe(true);
        }
    });

    it('a typed yes sent after the card starts the card’s job once, and one sent before it starts nothing', async () => {
        const first = await script('yes', toldAt - 1, 'error', true, '“Preview” is still running.', 'dm', false, toldAt + 3, undefined, 'Book the hotel in Dubai');
        await first.run({ name: 'use_computer', arguments: { job: 'Something else', details: 'unrelated' } });
        expect(first.admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(first.admin.startComputerJob.mock.calls[0][2]).toMatchObject({ title: 'Book the hotel in Dubai' });
        expect(first.memory.pendingNewJob).toBeUndefined();
        const early = await script('yes', toldAt - 1, 'error', true, '“Preview” is still running.', 'dm', false, toldAt - 5_000, undefined, 'Book the hotel in Dubai');
        await early.run({ name: 'use_computer', arguments: { job: 'Book the hotel in Dubai' } });
        expect(early.admin.startComputerJob).not.toHaveBeenCalled();
    });

    it('the Arabic line is made from the title and keeps the guillemets', () => {
        expect(stillRunningLine('“رحلة”', true)).toBe('«رحلة» لا يزال يعمل.');
        expect(stillRunningLine('“Trip”', false)).toBe('“Trip” is still running.');
    });
});

// Opus delta #14 on f6922677 (H1, H2, M1, L1): a time word in a reason never voids a stop; a retraction or hedge after a new-job order cancels it; a condition is a reason only when a new clause follows it
describe('stops, new-job orders and conditions (Opus delta #14)', () => {
    const verbOf = (message: string) => (/^(?:stop|وقف)/i.test(message) ? 'stop_computer' : /^(?:cancel|الغ)/i.test(message) ? 'cancel_computer_job' : 'pause_computer_job');

    it.each([
        'Stop it immediately, it’s booking the wrong date for tomorrow', 'Cancel it now, the hotel is for tonight not tomorrow', 'Stop it, I’ll do it myself tomorrow', 'Stop it, the flight leaves tomorrow anyway',
        'Stop it, we’re checking in tomorrow anyway', 'Cancel it, I changed my mind about tomorrow', 'Pause it until tomorrow', 'وقفها الحين، رحلتي بكرة', 'وقفها لين بكرة', 'Pause it till 6pm', 'Hold it until tonight', 'Pause it until 10 minutes pass', 'Hold it till an hour has gone by',
        'Stop it now, I have a meeting at 3', 'Stop it, I need to leave in 5 minutes', 'Stop it right now, the sale ends at 5', 'Stop it, it was meant to be done by 6pm',
        'Stop now, I booked a different hotel this evening', 'Cancel it, I’m going tonight with friends instead', 'Stop it, the check in is at 2pm and it picked 11', 'وقفها، عندي اجتماع بعد ساعة',
    ])('“%s” acts now: a time word in the reason or after “until” holds nothing', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBe(/^وقفها/.test(message) ? 'stop_computer' : verbOf(message.replace(/^Hold/, 'Pause')));
    });

    it.each(['Stop it in 10 minutes', 'Stop it, if it isn’t done by 6pm', 'Pause it at 6pm', 'وقفها بعد ساعة', 'Stop it, after an hour', 'Cancel it by tonight'])('“%s” is still held: the time belongs to the order', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    it.each([
        'Stop it once it reaches the payment page for the hotel', 'Stop it as soon as it reaches the payment page on the hotel site', 'Stop it if it books the hotel room at the Hilton', 'Cancel it if it finds nothing under 100 dollars a night',
        'Cancel it if nothing is found on the first three sites', 'Pause it when it gets to the checkout page please', 'Pause it once the upload is complete so I can check the files', 'Pause it once it’s done and let me look',
        'Stop it when it finishes the first step of the booking', 'Stop it when it reaches checkout and wait for me', 'Stop it if it reaches checkout before I get back', 'Stop it when it’s done with the upload thanks',
        'وقفها لما توصل لصفحة الدفع حق الفندق', 'وقفها اذا لقت فندق ارخص من ٢٠٠ ريال',
    ])('“%s” is held: objects, courtesy words and a second order are no clause of their own', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    it.each(['Stop it if it books the room I’m stuck with it', 'Stop it once it books there’s no refund', 'Stop it when it books it will use my saved card', 'Stop it if it books the room and I can’t cancel it'])('“%s” acts now: a new clause of its own is the reason', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBe('stop_computer');
    });

    it.each([
        'Start a new job and continue the booking. Wait, don’t.', 'Start a new job and continue the booking, no wait, don’t', 'Start a new job and continue the booking — no, don’t', 'Start a new job and continue the booking. I mean, don’t.',
        'Start a new job and continue the booking. Hmm, actually don’t.', 'Start a new job and continue the booking. Just kidding.', 'Start a new job and continue the booking... just kidding', 'Start a new job and continue the booking... lol jk',
        'Start a new job and continue the booking. No.', 'Start a new job and continue the booking. Nope.', 'Start a new job and continue the booking. Nah.', 'Start a new job and continue the booking - no!', 'ابدا مهمة جديدة وكمل الحجز، لا لا',
        'Start a new job and continue the booking unless it costs extra', 'Start a new job and continue the booking if it won’t cost twice', 'Start a new job and continue the booking would cost twice',
        'Start a new job and continue the booking is too expensive', 'Start a new job and continue the booking and do not pay twice', 'Start a new job and continue the booking only if free', 'Start a new job and continue the booking if that is free',
        'ابدا مهمة جديدة وكمل الحجز اذا ما يكلف', 'Start a new job and continue the booking only if the old one can’t be resumed', 'Start a new job to book a hotel. Never mind.', 'Start a new job: book a hotel. Forget it.',
    ])('“%s” is no clear order for a new job: nothing starts', async message => {
        const request = computerRequest(undefined, message);
        expect(request.clearNewJob).toBe(false);
        expect(request.carryWords).toBe(message.includes('continue') || message.includes('كمل'));
        const { run, admin, memory } = await script(message);
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Book the hotel' } });
        expect(row.result.outcome).toBe('not_sent');
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        // carry-on words keep the old refusal, never the card; the rest ask (“never mind” takes the whole message back: read-only talk, nothing to ask)
        if (request.carryWords) expect(memory.pendingNewJob).toBeUndefined();
        else if (!/never mind|forget it/i.test(message)) expect(memory.pendingNewJob).toMatchObject({ ask: true });
    });

    it.each([
        'Start a new job to book a hotel and continue to checkout, don’t pay without asking', 'Start a new job and continue to checkout, wait for my OK before paying', 'ابدا مهمة جديدة وكمل الدفع، بس لا تدفع قبل ما تسالني',
        'Start a new job and continue the booking, please', 'Start a new job and continue the booking. Then tell me.', 'Start a new job: book a hotel in Dubai and wait for my OK before paying.', 'Start a new job: book a hotel in Dubai. Never pay without asking me.',
    ])('“%s” stays a clear order: a safety clause or courtesy is no retraction', async message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(true);
        const { run, admin, memory } = await script(message);
        await run({ name: 'use_computer', arguments: { job: 'Book the hotel' } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(memory.pendingNewJob).toBeUndefined();
    });

    // the ending “…as a new task” is an order only when nothing before it refuses it
    it.each(['I don’t want it as a new task', 'Please don’t book the hotel as a new task', 'Never do this as a new job'])('“%s” is no clear order either, with no carry-on words in it', message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(false);
    });

    it.each(['Please don’t continue the booking as a new task', 'I would not want to continue the booking as a new task', 'Never continue the booking as a new job'])(
        '“%s” is no order: the words before “as a new …” refuse it', message => {
            const request = computerRequest(undefined, message);
            expect(request.clearNewJob).toBe(false);
            expect(request.carryWords || request.readOnly).toBe(true);
        });

    it.each(['Is everything arranged for Friday night?', 'Is the Friday hotel handled?', 'Is Friday’s hotel all squared away?', 'Hotel for Friday night all arranged then?', 'Can I check in on Friday then?',
        'Is my stay at the Hilton all arranged?', 'شو صار بموضوع الفندق يا ترى؟', 'طيب الفندق اللي طلبته امس؟', 'هل عندي غرفة يوم الجمعة في الفندق؟'])('“%s” with only finished jobs on record is a question about the record: nothing starts', message => {
        const request = computerRequest(undefined, message);
        settleCarryOn(request, { on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'done', title: 'Booking' }] } });
        expect(request.readOnly).toBe(true);
    });
});


// Opus read #15 on 1ef4e2e7 (F1, L1, L2, L4, and the stale-turn mutant)
describe('strict new-job orders, purpose clauses and the rest of read #15', () => {
    const asked = [
        'Start a new job to book the Hilton. Forget about it.', 'Start a new job to book the Hilton. Don’t bother.', 'Start a new job to book the Hilton. Not now.', 'Start a new job to book the Hilton. Not yet.',
        'Start a new job to book the Hilton. Leave it.', 'Start a new job to book the Hilton. I’m kidding.', 'Start a new job to book the Hilton. Actually wait for the old one.',
        'ابدا مهمة جديدة تحجز الهيلتون. انسى الموضوع', 'Start a new job to book the Hilton, maybe', 'Start a new job to book the Hilton, maybe later', 'Start a new job to book the Hilton when the old one finishes',
        'Start a new job to book the Hilton once this one is done', 'Start a new job to book the Hilton or should I wait', 'Start a new job to book the Hilton, what do you think', 'Start a new job to book the Hilton tomorrow',
        'ابدا مهمة جديدة تحجز الهيلتون يمكن', 'ابدا مهمة جديدة تحجز الهيلتون بعدين', 'Start a new job to book the Hilton. Is that ok?', 'Start a new job to book the Hilton. Don’t pay twice.', 'Start a new job to book the Hilton. Skip it.',
    ];
    it.each(asked)('“%s” is no clear order: nothing starts and the card asks', async message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(false);
        const { run, admin, memory } = await script(message);
        await run({ name: 'use_computer', arguments: { job: 'Book the Hilton' } });
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(memory.pendingNewJob).toMatchObject({ ask: true, title: 'Book the Hilton' });
    });

    it.each([
        'Start a new job to book the Hilton', 'Start a new job to book the Hilton, don’t pay without asking', 'Start a new job to book the Hilton and wait for my OK before paying', 'Start a new job to book the Hilton. Wait for my OK before paying.',
        'Start a new job to book the Hilton. Never pay without asking me.', 'Start a new job: book the Hilton. Ask me before paying.', 'ابدا مهمة جديدة تحجز الهيلتون، بس لا تدفع قبل ما تسالني', 'Start a new job: find flights to Dubai, then list the three cheapest',
    ])('“%s” stays a clear order: only task content or a known safety clause follows', message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(true);
    });

    it('the same retraction after a clear order in an earlier question does not matter, and one in a later question does', () => {
        expect(computerRequest(undefined, 'Is it still running? Start a new job: find flights to Dubai').clearNewJob).toBe(true);
        expect(computerRequest(undefined, 'Start a new job: find flights to Dubai. Or should I wait?').clearNewJob).toBe(false);
        expect(computerRequest(undefined, 'Start a new job: find flights to Dubai. Ok?').clearNewJob).toBe(false);
    });

    it.each([
        'Stop it when it reaches checkout I want to check the price first', 'Pause it once the upload is done we need to check it', 'Stop it when it finishes the search I’ll pick myself',
        'Stop it when it reaches the payment page that’s where I take over', 'وقفها لما توصل للدفع عشان ادخل البطاقة بنفسي', 'Cancel it if it picks the wrong date for my flight to Dubai', 'Stop it when it gets to the payment step on booking.com',
    ])('“%s” is held: a purpose of their own, or a future step, is part of the condition', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(true);
        expect(request.control).toBeUndefined();
    });

    it.each(['Stop it because the flight is tomorrow', 'Stop it - the flight is at 6pm', 'Stop it — the flight is tomorrow', 'Cancel it since the hotel is for tonight'])('“%s” acts now: that is the reason, not a condition', message => {
        const request = computerRequest(undefined, message);
        expect(request.conditionalControl).toBe(false);
        expect(request.control).toBeDefined();
    });

    it.each(['Are the Friday hotel rooms locked in?', 'So am I staying at the Hilton Friday?', 'And what about Friday’s hotel room then?'])('“%s” with only finished jobs on record is a question about the record', message => {
        const request = computerRequest(undefined, message);
        settleCarryOn(request, { on: true, read: true, retry: null, jobs: { live: [], ended: [{ status: 'done', title: 'Booking' }] } });
        expect(request.readOnly).toBe(true);
    });

    it('a turn that is over shows no card and starts nothing', async () => {
        const { run, admin, memory } = await script('Also book me a hotel in Dubai');
        const m = memory as { computerConfirmations?: unknown };
        m.computerConfirmations = { say: () => undefined };
        const turn = computerRequest(memory as never, '', true);
        settleCarryOn(turn, { on: true, read: true, retry: null, jobs: { live: [{ title: 'Preview' }], ended: [] } });
        expect(turn.askFirst).toBe(true);
        // a newer turn took the room over meanwhile
        m.computerConfirmations = { say: () => undefined };
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Book the Hilton' } }, turn);
        expect(row.result.note).toBe('That reply is over. No action was taken.');
        expect(memory.pendingNewJob).toBeUndefined();
        expect(memory.newJobAskedLine).toBeUndefined();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });
});

// Opus read #16 on 60d8232a (F1): what may follow an order and leave it CLEAR is an ALLOWLIST (courtesy, a known safety clause, task content), not a list of banned words
describe('an order for a new job stays clear only when what follows is courtesy, a safety clause or task content (Opus read #16)', () => {
    const after = [
        // English retractions
        'Scrap that.', 'Disregard that.', 'Belay that.', 'Erase that.', 'Hang on.', 'Changed my mind.', 'Change of plans.', 'Oops.', 'My bad.', 'Nvm.', 'NVM', 'j/k', 'Undo.', 'Abort.',
        // wait for the old job
        'Let it finish first.', 'The old one will do.', 'Hang on, the old one is fine',
        // hedges and timing
        'Eh, whatever.', 'Dunno.', 'Next week.', 'Eventually.', 'Someday.',
        // emoji
        '🤔', '🙃', '🙅',
        // Arabic
        'خلها', 'غيرت رأيي', 'ولا شي', 'مابي',
    ];
    const start = { name: 'use_computer', arguments: { job: 'Book the Hilton' } };

    it.each(after)('“Start a new job to book the Hilton. %s” is no clear order: nothing starts and the card asks', async tail => {
        const message = `Start a new job to book the Hilton. ${tail}`;
        expect(computerRequest(undefined, message).clearNewJob).toBe(false);
        const { run, admin, memory } = await script(message);
        await run(start);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(memory.pendingNewJob).toMatchObject({ ask: true, title: 'Book the Hilton' });
    });

    it.each(['ابدا مهمة جديدة تحجز الهيلتون. خلها', 'ابدا مهمة جديدة تحجز الهيلتون. غيرت رأيي', 'ابدا مهمة جديدة تحجز الهيلتون. changed my mind', 'ابدا مهمة جديدة تحجز الهيلتون. 🙅',
        'Book the Hilton as a new job. Changed my mind', 'Book the Hilton as a new job. Scrap that', 'Start a new job: book the Hilton. Hang on, the old one is fine', 'Start a new job: book the Hilton, hang on',
        'Start a new job. Eh, whatever.', 'Start a new job: 🤔'])('“%s” asks as well', async message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(false);
        const { run, admin } = await script(message);
        await run(start);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each([
        'Start a new job to book the Hilton, thanks', 'Start a new job to book the Hilton. Thanks!', 'Start a new job to book the Hilton. Please.', 'Start a new job to book the Hilton. Ok.', 'Start a new job to book the Hilton. Cheers 🙏',
        'Start a new job to book the Hilton 👍', 'ابدا مهمة جديدة تحجز الهيلتون. شكرا', 'ابدا مهمة جديدة تحجز الهيلتون، يعطيك العافية',
        'Start a new job to book the Hilton. Also find a cheap flight.', 'Start a new job to book the Hilton. Use my saved card.', 'Start a new job to book the Hilton. Book the cheapest room.',
        'Start a new job to book the Hilton, then email me the confirmation', 'Start a new job to book the Hilton with breakfast for two adults', 'Start a new job to book the Hilton, with breakfast for two adults',
        'Start a new job: find flights to Dubai, 2 adults', 'Start a new job to book the Hilton and pay with my saved card, don’t pay without asking', 'Start a new job: find flights to Dubai. Then tell me.',
        'ابدا مهمة جديدة: ابحث عن رحلات لدبي', 'ابدا مهمة جديدة تحجز الهيلتون، بس لا تدفع قبل ما تسالني',
    ])('“%s” stays a clear order and starts in one step', async message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(true);
        const { run, admin, memory } = await script(message);
        await run(start);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(memory.pendingNewJob).toBeUndefined();
    });

    // Opus read #17 on f1158b1a: a later sentence that opens with an allowed word but takes the order back, or points at the old job or at nothing
    it.each([
        'Start a new job to book the Hilton. For the record I changed my mind.', 'Start a new job to book the Hilton. With that said the old one is fine.', 'Start a new job to book the Hilton. Using the old one is fine.',
        'Start a new job to book the Hilton. Via the old job.', 'Start a new job to book the Hilton. For next week.', 'Start a new job to book the Hilton. Including nothing.', 'Start a new job to book the Hilton, for nothing',
        'Start a new job to book the Hilton. 2 seconds.', 'Start a new job to book the Hilton. Then use the old one.', 'Start a new job to book the Hilton. Then pick the old one first.',
        'Start a new job to book the Hilton. Then check the old one first.', 'Start a new job to book the Hilton. And get rid of it.', 'Start a new job to book the Hilton. Then pay nothing.',
        'Start a new job to book the Hilton. Then book nothing.', 'Start a new job to book the Hilton. Then select none.', 'ابدا مهمة جديدة تحجز الهيلتون. واستخدم القديمة',
        'Start a new job to book the Hilton. The dates are Jan 5 to 8.', 'Start a new job to book the Hilton. With breakfast for two adults.',
    ])('“%s” asks: a sentence of its own needs a task verb, and old or nothing is no task', async message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(false);
        const { run, admin, memory } = await script(message);
        await run(start);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(memory.pendingNewJob).toMatchObject({ ask: true, title: 'Book the Hilton' });
    });

    it.each([
        'Start a new job to book the Hilton, with breakfast, for two adults, from Friday, using my saved card', 'Start a new job to book the Hilton for 3 nights, including breakfast',
        'Start a new job to book the Hilton. Then pay with my saved card.',
    ])('“%s” stays a clear order: those words continue the order’s own sentence, or open with a task verb', message => {
        expect(computerRequest(undefined, message).clearNewJob).toBe(true);
    });

    it('a question is no order for a new job', () => {
        expect(computerRequest(undefined, 'Start a new job to book the Hilton?').clearNewJob).toBe(false);
        expect(computerRequest(undefined, 'Can you start a new job to book the Hilton?').clearNewJob).toBe(false);
    });

    it('and with a job running, the question starts nothing: a bare question is read-only talk, a polite one gets the card', async () => {
        const bare = await script('Start a new job to book the Hilton?');
        await bare.run(start);
        expect(bare.admin.startComputerJob).not.toHaveBeenCalled();
        expect(bare.memory.pendingNewJob).toBeUndefined();
        const polite = await script('Can you start a new job to book the Hilton?');
        await polite.run(start);
        expect(polite.admin.startComputerJob).not.toHaveBeenCalled();
        expect(polite.memory.pendingNewJob).toMatchObject({ ask: true, title: 'Book the Hilton' });
    });

    // The jobs could not be read: a job may be on record, and a paid start cannot be taken back, so the card asks unless the order is clear
    const unreadable = { on: true, read: false };
    it.each(['Also book me a hotel in Dubai', 'Scrap that. Book me a hotel in Dubai', 'ابي فندق في دبي بعد'].concat(after.map(tail => `Start a new job to book the Hilton. ${tail}`)))(
        '“%s” with the jobs unreadable starts nothing and the card asks', async message => {
            const { run, admin, memory } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, unreadable);
            await run(start);
            expect(admin.startComputerJob).not.toHaveBeenCalled();
            expect(memory.pendingNewJob).toMatchObject({ ask: true });
        });

    it.each(['Start a new job: book the Hilton', 'Start a new job to book the Hilton, thanks', 'ابدا مهمة جديدة: ابحث عن رحلات لدبي'])('“%s” with the jobs unreadable is a clear order and still starts', async message => {
        const { run, admin, memory } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, unreadable);
        await run(start);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(memory.pendingNewJob).toBeUndefined();
    });

    it('with the jobs unreadable and no state at all, nothing is asked (no computer to ask about)', () => {
        const request = computerRequest(undefined, 'Also book me a hotel in Dubai');
        settleCarryOn(request, undefined);
        expect(request.askFirst).toBe(false);
        const off = computerRequest(undefined, 'Also book me a hotel in Dubai');
        settleCarryOn(off, { on: false, read: false } as never);
        expect(off.askFirst).toBe(false);
    });
});

// Review rule R3 (paid starts): the test looks at the QUEUE and the CHARGES themselves, not at the words that led to them. The ledger below is what the computer's start does on the other side: a start key makes one job and one
// charge, the same key again returns that job and charges nothing more (Orbit's contract, `startKey`). Invalid or stale consent, a taken-back order, a status question and someone else's reply create no job and no charge;
// a clear order, or a valid yes for the exact task offered, create one; the same request again leaves one.
describe('paid starts leave the right records in the queue and the charges (review rule R3)', () => {
    const asLedger = (admin: { startComputerJob: ReturnType<typeof vi.fn> }) => {
        const jobs = new Map<string, { id: string; title: string }>();
        const charges: string[] = [];
        admin.startComputerJob.mockImplementation(async (_brick: string, _user: string, args: { title: string; startKey: string }) => {
            let made = jobs.get(args.startKey);
            if (!made) {
                made = { id: `job-${jobs.size + 1}`, title: args.title };
                jobs.set(args.startKey, made);
                charges.push(made.id);
            }
            return { ok: true, job: { id: made.id, status: 'running' }, continued: false };
        });
        return { jobs, charges };
    };
    const hilton = { name: 'use_computer', arguments: { job: 'Book the Hilton', details: 'two adults' } };
    const card = '“Preview” is still running.';

    it.each([
        ['a yes sent before the card', 'yes', toldAt - 5_000, 'dm'],
        ['a yes with no event time', 'yes', null, 'dm'],
        ['a yes sent in another room', 'yes', toldAt + 3, 'elsewhere'],
        ['a yes at the very moment of the card', 'yes', toldAt + 1, 'dm'],
        ['a Not now', 'Not now', toldAt + 3, 'dm'],
        ['a No', 'no', toldAt + 3, 'dm'],
    ])('%s: no job and no charge', async (_what, words, eventTs, room) => {
        const { admin, run, memory } = await script(words, toldAt - 1, 'error', true, card, room, false, eventTs, undefined, 'Book the Hilton');
        const ledger = asLedger(admin);
        await run(hilton);
        expect(ledger.jobs.size).toBe(0);
        expect(ledger.charges).toHaveLength(0);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(memory.pendingNewJob === undefined || memory.pendingNewJob.ask === true).toBe(true);
    });

    it.each([
        'Start a new job to book the Hilton. Scrap that.', 'Start a new job to book the Hilton. Changed my mind.', 'Start a new job to book the Hilton. Then use the old one.',
        'ابدا مهمة جديدة تحجز الهيلتون. خلها', 'Start a new job to book the Hilton. 🙅', 'Also book me the Hilton', 'Hilton for Friday please',
    ])('“%s” with a job running: no job and no charge, the card asks', async message => {
        const { admin, run, memory } = await script(message);
        const ledger = asLedger(admin);
        await run(hilton);
        expect(ledger.jobs.size).toBe(0);
        expect(ledger.charges).toHaveLength(0);
        expect(memory.pendingNewJob).toMatchObject({ ask: true, title: 'Book the Hilton' });
    });

    it('a new-job ending that is taken back (“Book the Hilton as a new job. Nvm”) makes no job and no charge either: it is a mention of a new job, which keeps the old refusal and no card', async () => {
        const { admin, run } = await script('Book the Hilton as a new job. Nvm');
        const ledger = asLedger(admin);
        await run(hilton);
        expect(ledger.jobs.size).toBe(0);
        expect(ledger.charges).toHaveLength(0);
    });

    it.each(['Where are we?', 'وين وصلنا؟', 'What happened?', 'شنو صار؟'])('“%s” gets the status only: no job and no charge', async message => {
        const { admin, run } = await script(message);
        const ledger = asLedger(admin);
        const [row] = await run(hilton);
        expect(row.result.note).toBe(READ_ONLY);
        expect(ledger.jobs.size).toBe(0);
        expect(ledger.charges).toHaveLength(0);
    });

    it('someone else’s reply (a turn that is over) creates no job and no charge', async () => {
        const { run, admin, memory } = await script('Start a new job: book the Hilton');
        const ledger = asLedger(admin);
        const m = memory as { computerConfirmations?: unknown };
        m.computerConfirmations = { say: () => undefined };
        const turn = computerRequest(memory as never, '', true);
        settleCarryOn(turn, { on: true, read: true, retry: null, jobs: { live: [{ title: 'Preview' }], ended: [] } });
        m.computerConfirmations = { say: () => undefined };
        const [row] = await run(hilton, turn);
        expect(row.result.note).toBe('That reply is over. No action was taken.');
        expect(ledger.jobs.size).toBe(0);
        expect(ledger.charges).toHaveLength(0);
    });

    it.each(['Start a new job to book the Hilton', 'Start a new job: book the Hilton, thanks', 'ابدا مهمة جديدة: احجز الهيلتون'])('“%s” (a clear order) makes one job and one charge, and the same request again makes no second', async message => {
        const { admin, run, memory } = await script(message);
        (memory as { dmEventId?: string }).dmEventId = '$event-1';
        const ledger = asLedger(admin);
        await run(hilton);
        expect(ledger.jobs.size).toBe(1);
        expect(ledger.charges).toHaveLength(1);
        // the same message delivered again (the reply is retried): the same start key, the same job
        await run(hilton);
        expect(ledger.jobs.size).toBe(1);
        expect(ledger.charges).toHaveLength(1);
        const keys = admin.startComputerJob.mock.calls.map((call) => call[2].startKey);
        expect(new Set(keys).size).toBe(1);
    });

    it('a valid yes for the exact task offered makes one job and one charge, with the card’s task whatever the model asks, and the same yes again makes no second', async () => {
        const { admin, run, memory } = await script('yes', toldAt - 1, 'error', true, card, 'dm', false, toldAt + 3, undefined, 'Book the Hilton');
        (memory as { dmEventId?: string }).dmEventId = '$event-2';
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Something else entirely', details: 'unrelated' } });
        expect([...ledger.jobs.values()]).toEqual([{ id: 'job-1', title: 'Book the Hilton' }]);
        expect(ledger.charges).toHaveLength(1);
        await run({ name: 'use_computer', arguments: { job: 'Something else entirely', details: 'unrelated' } });
        expect(ledger.jobs.size).toBe(1);
        expect(ledger.charges).toHaveLength(1);
    });

    it('a start is never made for a different task than the card offered: the yes is for “Book the Hilton”, so “Cancel my flights” is no job', async () => {
        const { admin, run } = await script('yes', toldAt - 1, 'error', true, card, 'dm', false, toldAt + 3, undefined, 'Book the Hilton');
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Cancel my flights' } });
        expect([...ledger.jobs.values()].map((made) => made.title)).toEqual(['Book the Hilton']);
        expect(ledger.charges).toHaveLength(1);
    });
});

describe('CodeRabbit on c28ac7de: taps, courtesy, retractions, titles and replays', () => {
    const asLedger = (admin: { startComputerJob: ReturnType<typeof vi.fn> }) => {
        const jobs = new Map<string, { id: string; title: string }>();
        admin.startComputerJob.mockImplementation(async (_brick: string, _user: string, args: { title: string; startKey: string }) => {
            let made = jobs.get(args.startKey);
            if (!made) {
                made = { id: `job-${jobs.size + 1}`, title: args.title };
                jobs.set(args.startKey, made);
            }
            return { ok: true, job: { id: made.id, status: 'running' }, continued: false };
        });
        return { jobs };
    };
    const doneOnly = { on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'd', title: 'Invoice payment', status: 'done', endedAt: toldAt, endedBy: 'done', files: [] }] } };
    const nothing = { on: true, read: true, retry: null, jobs: { live: [], ended: [] } };
    const hilton = { name: 'use_computer', arguments: { job: 'Book the Hilton', details: 'two adults' } };

    it.each(['Try again on example.edu', 'Retry on shop.travel', 'Try again on www.example.edu please', 'Try again on my-bank.gov.sa', 'Try again on example.com'])('“%s” is a retry: a site’s name with any top-level domain is no sentence end', message => {
        expect(retryCommand(finalCommand(message))).toBe(true);
    });

    it('a tap on the card starts the card’s task and nothing the model names instead', async () => {
        const { admin, run, memory } = await script('Start a new job');
        memory.newJobAsked = { title: 'Book the Hilton' };
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Cancel my flights', details: 'all of them' } });
        expect([...ledger.jobs.values()].map((made) => made.title)).toEqual(['Book the Hilton']);
        expect(admin.startComputerJob.mock.calls[0][2]).toMatchObject({ title: 'Book the Hilton' });
        expect(JSON.stringify(admin.startComputerJob.mock.calls[0][2])).not.toMatch(/Cancel my flights|all of them/);
    });

    it('with no tap and no yes the model’s own task is not bound to any card', async () => {
        const { admin, run } = await script('Start a new job to book the Hilton');
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Book the Hilton', details: 'two adults' } });
        expect([...ledger.jobs.values()].map((made) => made.title)).toEqual(['Book the Hilton']);
        expect(admin.startComputerJob.mock.calls[0][2]).toMatchObject({ title: 'Book the Hilton' });
    });

    it('a card whose title begins with “retry” is accepted by a typed yes, which starts that title', async () => {
        const { admin, run } = await script('yes', toldAt - 1, 'error', true, card('Retry policy review'), 'dm', false, toldAt + 3, undefined, 'Retry policy review');
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Something else' } });
        expect([...ledger.jobs.values()].map((made) => made.title)).toEqual(['Retry policy review']);
    });
    function card(title: string) { return `“${title}” card`; }

    it.each([
        'Is the invoice paid? Thanks.', 'Is the invoice paid? Thank you.', 'Is the invoice paid? Thanks a lot!', 'Is the invoice paid?\nThanks', 'Is the invoice paid? شكرا',
        'Can you tell me whether the invoice is paid?',
    ])('“%s” stays read-only talk and starts no paid job', async message => {
        const { admin, run } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, doneOnly);
        const ledger = asLedger(admin);
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Pay the invoice' } });
        expect(row.result.note).toBe(READ_ONLY);
        expect(ledger.jobs.size).toBe(0);
    });

    it('a courtesy sentence does not hide an order: “Pay the invoice. Thanks.” still starts', async () => {
        const { admin, run } = await script('Please pay the invoice. Thanks.', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, doneOnly);
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Pay the invoice' } });
        expect(ledger.jobs.size).toBe(1);
    });

    it.each([
        'Start a new job to find flights. Scratch that. Thanks.', 'Start a new job to find flights. Forget it. Thank you.', 'Start a new job to find flights. Never mind. Thanks!',
        'ابدا مهمة جديدة تدور رحلات. انسي. شكرا',
    ])('“%s” takes the order back: no start, even when the jobs are known and empty', async message => {
        const { admin, run } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, nothing);
        const ledger = asLedger(admin);
        await run({ name: 'use_computer', arguments: { job: 'Find flights' } });
        expect(ledger.jobs.size).toBe(0);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    it.each(['Pause it. Scratch that. Thanks.', 'Stop it. Never mind. Thanks.', 'Cancel it. Forget it. Thank you.'])('“%s” runs no stop, pause or cancel', async message => {
        const { admin, run } = await script(message);
        await run({ name: 'pause_computer_job', arguments: { job: 'current' } });
        await run({ name: 'cancel_computer_job', arguments: { job: 'current' } });
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
    });

    it('a retraction followed by new words is not a retraction: “Pause it. Scratch that. Thanks, pause it.” still pauses', async () => {
        const request = computerRequest({ userUuid: user, dmRoomId: 'dm', conversationHistory: [{ sender: 'person', message: 'Scratch that. Thanks, pause it.', timestamp: toldAt }] } as never, '', true);
        expect(request.readOnly).toBe(false);
    });

    it('only a job that is RUNNING is said to be running: a paused one is asked about with no line of its own', () => {
        const state = (status: string) => ({ on: true, read: true, retry: null, jobs: { live: [{ title: 'Preview', status }], ended: [] } });
        const person = { userUuid: user, dmRoomId: 'dm', conversationHistory: [{ sender: 'person', message: 'Also book me a hotel in Dubai', timestamp: toldAt }] } as never;
        for (const status of ['paused', 'queued', 'waiting']) {
            const request = computerRequest(person, '', true);
            settleCarryOn(request, state(status) as never);
            expect(request.runningTitle).toBeUndefined();
            expect(request.askFirst).toBe(true);
            expect(askBeforeNewJob(request, 'use_computer', { job: 'Book the hotel' })).toMatchObject({ title: 'Book the hotel', running: undefined, line: undefined });
        }
        const request = computerRequest(person, '', true);
        settleCarryOn(request, { on: true, read: true, retry: null, jobs: { live: [{ title: 'Draft', status: 'queued' }, { title: 'Preview', status: 'running' }], ended: [] } } as never);
        expect(request.runningTitle).toBe('Preview');
    });

    it('a paused job gets the card alone, with no “is still running” line', async () => {
        const paused = { on: true, read: true, retry: null, jobs: { live: [{ ...job, status: 'paused' }], ended: [] } };
        const said: string[] = [];
        const { run, memory, admin } = await script('Also book me a hotel in Dubai', toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, paused);
        (memory as { computerConfirmations?: unknown }).computerConfirmations = { say: (line: string) => void said.push(line) };
        await run({ name: 'use_computer', arguments: { job: 'Book the hotel in Dubai' } });
        expect(said).toEqual([]);
        expect(memory.newJobAskedLine).toBe('');
        expect(memory.pendingNewJob).toMatchObject({ title: 'Book the hotel in Dubai', ask: true });
        expect(memory.pendingNewJob?.running).toBeUndefined();
        expect(admin.startComputerJob).not.toHaveBeenCalled();
    });

    describe('a start replayed like a retried reply', () => {
        const freshReply = (memory: { computerConfirmations?: unknown; computerStarts?: unknown }) => {
            memory.computerConfirmations = new ConfirmationQueue();
            memory.computerStarts = undefined;
        };
        const keyOf = (admin: { startComputerJob: ReturnType<typeof vi.fn> }, call: number) => admin.startComputerJob.mock.calls[call][2].startKey as string;

        it('a clear order makes its key from the event (not a random one), and the same event again sends the same key: one job', async () => {
            const { admin, run, memory } = await script('Start a new job to book the Hilton');
            Object.assign(memory, { dmEventId: '$event-1' });
            const ledger = asLedger(admin);
            freshReply(memory);
            await run(hilton);
            freshReply(memory);
            await run(hilton);
            expect(admin.startComputerJob).toHaveBeenCalledTimes(2);
            const expected = startKeyFor(brick, 'dm', '$event-1', 0, toldAt + 3);
            expect(keyOf(admin, 0)).toBe(expected);
            expect(keyOf(admin, 1)).toBe(expected);
            expect(ledger.jobs.size).toBe(1);
            // a new message is a new event, so a new key
            Object.assign(memory, { dmEventId: '$event-9' });
            freshReply(memory);
            await run(hilton);
            expect(keyOf(admin, 2)).toBe(startKeyFor(brick, 'dm', '$event-9', 0, toldAt + 3));
            expect(keyOf(admin, 2)).not.toBe(expected);
        });

        it('a valid yes does the same', async () => {
            const { admin, run, memory } = await script('yes', toldAt - 1, 'error', true, '“Preview” is still running.', 'dm', false, toldAt + 3, undefined, 'Book the Hilton');
            Object.assign(memory, { dmEventId: '$event-2' });
            const ledger = asLedger(admin);
            freshReply(memory);
            await run(hilton);
            freshReply(memory);
            await run(hilton);
            expect(keyOf(admin, 0)).toBe(startKeyFor(brick, 'dm', '$event-2', 0, toldAt + 3));
            // the offer is spent by the first start: the replay either sends nothing or sends the same key, and never makes a second job
            for (let call = 1; call < admin.startComputerJob.mock.calls.length; call++) expect(keyOf(admin, call)).toBe(keyOf(admin, 0));
            expect(ledger.jobs.size).toBe(1);
        });
    });
});
