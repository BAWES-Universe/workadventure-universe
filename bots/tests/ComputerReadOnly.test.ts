import { describe, expect, it, vi } from 'vitest';
import { answeredLine, acceptedOfferArgs, blockedComputerCall, computerRequest, READ_ONLY_NOTE as READ_ONLY, rememberComputerOffer, settleQuestion, SYSTEM_TURN_NOTE, UNSEEN_YES_NOTE, unavailableForRequest } from '../ai/ComputerRequest';
import { JOB_FIRST_TOOL, RESUME_JOB_TOOL } from '../ai/ComputerControlTools';
import { noteServerTime, serverNow } from '../utils/chatServerClock';
import { AIService } from '../ai/AIService';
import { COMPUTER_CONTROL_TOOLS, COMPUTER_JOBS_TOOL } from '../ai/ComputerControlTools';
import { finalCommand, mentionsResume, mentionsRetry, plainWords, retryCommand, reportsSomeoneElse } from '../ai/ComputerTryAgain';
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
    pendingNewJob?: { title: string };
    dmSystemTurn?: boolean;
    newJobAsked?: { title: string };
    computerConfirmations?: unknown;
};
async function script(message: string, previousAt = toldAt - 1, how = 'error', on = true, offered = '', room = 'dm', nothingThere = false, eventTs: number | null = toldAt + 3, stateOverride?: Record<string, unknown>) {
    const line = { sender: 'bot' as const, message: offered, timestamp: toldAt + 1 };
    rememberComputerOffer(line, room, toldAt + 1);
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


/*
 * No word of theirs stands between an order and a start (their choice of 23 Dec): whether to start, and what to say to a job, is the model's to judge from the tool's description and the
 * jobs' record. What the words still decide: what may STOP, pause, cancel or re-order a job, what a yes to an offer may start, and that a line from the system starts nothing.
 */
type Script = Awaited<ReturnType<typeof script>>;
/** The controls that were really sent to Orbit, without the reads and the messages to a job. */
const changes = (admin: Script['admin']): string[] =>
    admin.controlComputerJobs.mock.calls.map(([, , ask]) => ask.action as string).filter((action) => action !== 'list' && action !== 'note');
const everyCall = async (run: Script['run']) => {
    for (const call of calls) await run(call);
};

describe('stop, pause and cancel: only on their own order', () => {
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
    it.each(calls)('on a question, $name $arguments stops, pauses, cancels and re-orders nothing', async (call) => {
        const { admin, run, note } = await script('Where are we?');
        expect(note).toContain('Preparing');
        await run(call);
        expect(changes(admin)).toEqual([]);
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
    ])('%s changes no job, whatever the model picks', async message => {
        const { admin, run } = await script(message);
        await everyCall(run);
        expect(changes(admin)).toEqual([]);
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
    it.each(['yes', 'نعم', 'try again', 'كمل'])('%s carries the offered attempt on when the model says try_again', async message => {
        const { admin, run } = await script(message);
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob).toHaveBeenCalledWith(brick, user, expect.objectContaining({ continuesJobId: old }));
    });
    it('accepts a clearly requested new task after a failure without reviving that failure', async () => {
        const { admin, run } = await script('Start a new job: open a different site in my browser');
        await run(calls[0]);
        await run(calls[1]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2]).not.toHaveProperty('continuesJobId');
    });
    it('never hides the start or page making on a question', () => {
        const status = computerRequest(undefined, 'وين وصلنا؟');
        expect(unavailableForRequest(status, 'use_computer')).toBe(false);
        expect(unavailableForRequest(status, 'tell_computer_job')).toBe(false);
        expect(unavailableForRequest(status, 'computer_jobs')).toBe(false);
        expect(unavailableForRequest(status, 'stop_computer')).toBe(false);
        expect(blockedComputerCall(status, 'stop_computer', {}, undefined)).toBe(READ_ONLY);
        expect(unavailableForRequest(status, 'computer_job_first')).toBe(true);
        expect(unavailableForRequest(status, 'make_artifact')).toBe(false);
        expect(unavailableForRequest(status, 'change_artifact')).toBe(false);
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

describe('compound requests in their own words (#2249)', () => {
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
    ])('%s reaches the existing control', async (message, name) => {
        const request = computerRequest(undefined, message);
        expect(request.readOnly).toBe(false);
        expect(request.control).toBe(name);
        expect(unavailableForRequest(request, name)).toBe(false);
        const { run, admin } = await script(message);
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
        'Continue', 'Carry on please', 'Keep going', 'Resume it', 'Finish the job', 'Pick it up from where you left off', 'كمل', 'كملها لو سمحت'])('%s continues the recorded attempt when the model says try_again', async message => {
        const request = computerRequest(undefined, message);
        expect(request.retry).toBe(true);
        expect(unavailableForRequest(request, 'use_computer')).toBe(false);
        const { run, admin } = await script(message, toldAt + 1);
        await run(calls[0]);
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        expect(admin.startComputerJob.mock.calls[0][2].continuesJobId).toBe(old);
    });
    it('a message that only asks is ordinary when there is no work on record to ask about', async () => {
        const { run, admin } = await script('What is the best way to book a hotel in Dubai?', toldAt - 1, 'error', true, '', 'dm', true);
        const [row] = await run({ name: 'use_computer', arguments: { job: 'Look up how to book a hotel in Dubai' } });
        expect(row.result.outcome).not.toBe('not_sent');
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });
    it.each(['Start a new job and continue the booking', 'Start another task and finish the booking', 'ابدا مهمة جديدة وكمل الحجز', 'Continue the booking as a new task', 'Start a new job to book a hotel and continue to checkout, don’t pay without asking', 'Start a new job and continue to checkout, wait for my OK before paying', 'ابدا مهمة جديدة وكمل الدفع، بس لا تدفع قبل ما تسالني'])(
        '“%s” is an order for a new job: it starts one', async message => {
            const { run, admin } = await script(message);
            await run({ name: 'use_computer', arguments: { job: message } });
            expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
        }
    );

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
    it.each([
        'Find anything?', 'Search done?', 'Download finished?', 'Send the report yet?', 'Search results?', 'Book the hotel?', 'Booking done', 'Report ready', 'The booking went through',
        'I assume the booking is done', 'And the booking', 'So the booking went through then', 'Booking status', 'الحجز تم', 'التقرير جاهز',
    ])('“%s” only asks: nothing is stopped, paused or cancelled', async message => {
        for (const stateOverride of [undefined, { on: true, read: false }]) {
            const { run, admin } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, stateOverride);
            await everyCall(run);
            expect(changes(admin), JSON.stringify(stateOverride)).toEqual([]);
        }
    });
    it('a question about new facts is about the work on record only when a job is live, or it names that work', () => {
        const settle = (message: string, state: Parameters<typeof settleQuestion>[1]) => {
            const request = computerRequest(undefined, message);
            settleQuestion(request, state);
            return request.readOnly;
        };
        const nothing = { read: true, retry: null, jobs: { live: [], ended: [] } };
        const running = { read: true, retry: null, jobs: { live: [{ title: 'Preview' }], ended: [] } };
        const finished = { read: true, retry: null, jobs: { live: [], ended: [{ title: 'Preview', status: 'done' }] } };
        const ask = 'What’s the cheapest flight to Dubai?';
        expect(computerRequest(undefined, ask).askWords).toBe(true);
        expect(settle(ask, nothing)).toBe(false);
        expect(settle(ask, running)).toBe(true);
        expect(settle(ask, finished)).toBe(false);
        expect(settle('How did the preview go?', finished)).toBe(true);
        expect(settle(ask, { read: false })).toBe(true);
    });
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
        ['sent before the offer was delivered (it waited in the room queue)', toldAt + 1 - 5_000],
        ['sent at the very moment the offer was delivered', toldAt + 1],
        ['with no event time to tell the order by', null],
    ])('a yes %s accepts no offer: the offered task is not bound to it (CodeRabbit on #2269)', async (_name, eventTs) => {
        const { memory } = await script('yes', toldAt - 1, 'error', true, 'Want me to start a new job to get the Lagoon links?', 'dm', false, eventTs);
        expect(computerRequest(memory as never, '', true).offer).toBeUndefined();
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
    ])('a yes is not bound to %s in %s', async (offered, room) => {
        const { memory } = await script('yes', toldAt - 1, 'error', true, offered, room);
        expect(computerRequest(memory as never, '', true).offer).toBeUndefined();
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

describe('an order starts, whatever is on record (their messages of 23 Dec)', () => {
    const none = { on: true, read: true, retry: null, jobs: { live: [], ended: [] } };
    const ended = (status: string) => ({ on: true, read: true, retry: null, jobs: { live: [], ended: [{ id: 'e', title: 'Preview', status, endedAt: toldAt, endedBy: 'error', files: [] }] } });
    const states = { 'nothing on record': none, 'a job running': { on: true, read: true, retry: null, jobs: { live: [job], ended: [] } }, 'a job that failed': ended('failed'), 'a job that was stopped': ended('stopped'), 'jobs that cannot be read': { on: true, read: false } };
    // The nine messages of 23 Dec that a word check held back, asked "new job?" about or turned into a question, and the orders of the audit's replay of the same day
    const theirs = [
        'See if can use your computer to analyze the audio music beats and timings and build me a rave threejs render artifact . For universe workforce song with bricks dancing like crazy and trippy stuff . I want a really impressive artifact for this song to share with friends',
        'yes thats exactly what i asked for', 'i said start', 'whyd u stop',
        'your computer was starting and you cut it out.. and the page you did clicking enter rave shows a download when click and does nothing even tho the intro page looks good. try the computer again.. and give it time to start',
        'dude. i told you to run your computer again and do what i initially prompted. whats wrong with you', 'whats wrong with you. i kept repeating what i wanted and u keep prompting me to prompt you again wtf is this',
        'I SAID START YOUR COMPUTER AND DO WHAT I WANT', 'YOU DIDNT START YOUR COMPUTER AND YOU GAVE ME ANOTHER ARTIFACT., YOUR COMPUTER JOBS USUALLY SHOW AND I SAW NOTHING. AND CLICKING ENTER THE RAVE SHOWS AN OPEN FILE DIALOG',
    ];
    const orders = theirs.concat([
        'Start your computer', 'Use your computer to find me flights to Dubai next week', 'Open your computer and install Blender', 'Can you use your computer to compare these three laptops',
        'I want you to use your computer to build a landing page', 'Please check my website on your computer and tell me what is broken', 'Go on your computer and make a chart of oil prices',
        'Download this playlist on your computer and sort it', 'See if you can find a cheaper hotel in Kuwait', 'Continue watching the price of the PS5 on your computer',
        'Use the computer. Don\'t stop until it is done', 'Run this python script on your computer and send me the output', 'Find out which restaurants are open tonight and book one', 'try again', 'do it again',
        'run it again', 'just do it', 'start it', 'go ahead', 'yes do it', 'yes please start', 'why don\'t you just start your computer', 'can you start?', 'Please use your computer for this and finish it today',
        'افتح الكمبيوتر وابحث عن فندق في دبي', 'شغل الكمبيوتر', 'why cant it just send the file and steer',
    ]);
    it.each(orders)('“%s” starts one job, with no card and no question back', async message => {
        for (const [name, state] of Object.entries(states)) {
            const { run, admin, memory } = await script(message, toldAt - 1, 'error', true, '', 'dm', false, toldAt + 3, state);
            await run({ name: 'use_computer', arguments: { job: 'Rave page' } });
            expect(admin.startComputerJob, name).toHaveBeenCalledTimes(1);
            expect(memory.pendingNewJob, name).toBeUndefined();
        }
    });

    it.each([
        ['an offer it was sent ahead of', 'Want me to start a new computer job to compare laptops?'],
        ['a question it was sent ahead of', 'Shall I go on with the laptops'],
    ])('a bare yes starts and tells nothing after %s', async (_name, line) => {
        const { run, admin, memory } = await script('yes', toldAt - 1, 'error', true, line, 'dm', false, toldAt);
        for (const call of [{ name: 'use_computer', arguments: { job: 'Compare laptops' } }, { name: 'tell_computer_job', arguments: { job: 'current', message: 'yes' } }]) await run(call);
        for (const name of [RESUME_JOB_TOOL, JOB_FIRST_TOOL]) expect(blockedComputerCall(computerRequest(memory as never, '', true), name, {}, memory as never), name).toBe(UNSEEN_YES_NOTE);
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs.mock.calls.filter(([, , ask]) => ask.action === 'note')).toEqual([]);
        expect(blockedComputerCall(computerRequest(memory as never, '', true), 'use_computer', {}, memory as never)).toBe(UNSEEN_YES_NOTE);
    });

    it('a second early yes is still early: their own unanswered one between does not make the question seen', () => {
        const line = { sender: 'bot' as const, message: 'Shall I go on with the laptops', timestamp: toldAt + 10 };
        const asked = (dmEventTs: number, question = line) => {
            const memory = { dmRoomId: 'dm', dmEventTs, conversationHistory: [question, { sender: 'person' as const, message: 'ok', timestamp: 1 }, { sender: 'person' as const, message: 'ok', timestamp: 2 }] };
            return computerRequest(memory as never, '', true).unseenYes;
        };
        expect(asked(toldAt + 9)).toBe(true);
        expect(asked(toldAt + 11)).toBe(false);
        // the line read back after a restart is another object with the same time: the early yes is early still
        expect(asked(toldAt + 9, JSON.parse(JSON.stringify(line)))).toBe(true);
    });

    it('a yes still answers the question they had seen when another line lands before it is read', () => {
        const at = (message: string, ts: number) => ({ sender: 'bot' as const, message, timestamp: ts, chatAt: ts });
        const asked = (...lines: ReturnType<typeof at>[]) => {
            const memory = { dmRoomId: 'dm', dmEventTs: toldAt, conversationHistory: [...lines, { sender: 'person' as const, message: 'yes', timestamp: 1 }] };
            const request = computerRequest(memory as never, '', true);
            expect(blockedComputerCall(request, 'use_computer', {}, memory as never) === UNSEEN_YES_NOTE).toBe(request.unseenYes);
            return request.unseenYes;
        };
        const question = at('Shall I go on with the laptops?', toldAt - 30);
        const later = at('Your other job finished.', toldAt + 10);
        expect(asked(question, later)).toBe(false);
        expect(asked(at('I will look into it.', toldAt - 30), later)).toBe(true);
        expect(asked(later)).toBe(true);
        // a line they had seen after the question may have settled it
        expect(asked(question, at('Already started it.', toldAt - 10), later)).toBe(true);
    });

    it('...also past their own question about something else, never past a message that may have taken the question up', () => {
        const at = (message: string, ts: number) => ({ sender: 'bot' as const, message, timestamp: ts, chatAt: ts });
        const theirs = (message: string) => ({ sender: 'person' as const, message, timestamp: 1 });
        const unseen = (between: string) => {
            const memory = { dmRoomId: 'dm', dmEventTs: toldAt, conversationHistory: [at('Shall I start it?', toldAt - 30), theirs(between), at('Here is how it is going.', toldAt + 10), theirs('go ahead')] };
            return answeredLine(memory as never).unseen;
        };
        expect(unseen('how’s my other job?')).toBe(false);
        for (const taken of ['yes', 'yes?', 'go ahead', 'sure, is it free?', 'can you start it?', 'and book the hotel', 'ok']) expect(unseen(taken), taken).toBe(true);
    });

    it('the clock a line is timed on is never set back, only forward: a slow transaction times no line before it arrived', () => {
        const read = (originTs: number, age: number, now: number) => noteServerTime([{ origin_server_ts: originTs, unsigned: { age } }], now);
        expect(serverNow(50_000)).toBe(50_000);
        // readings that say this server is ahead may be the clocks or only the way here: however many, nothing is set back
        for (let i = 0; i < 20; i++) read(70_000 + i, 200, 72_200 + i);
        expect(serverNow(100_000)).toBe(100_000);
        // a server behind the chat server is set forward, one kept for hours moves nothing
        read(120_000, 0, 110_000);
        read(1_000, 0, 9_000_000);
        expect(serverNow(200_000)).toBe(210_000);
        // the clock is shared by the tests of this file: enough level readings push these out again
        for (let i = 0; i < 20; i++) read(1_000, 0, 1_000);
        expect(serverNow(200_000)).toBe(200_000);
    });

    it('a line’s own time in the chat is what counts, once it was read back', () => {
        // kept at toldAt + 500, it reached the chat at toldAt + 10
        const line = { sender: 'bot' as const, message: 'Shall I go on with the laptops', timestamp: toldAt + 500, chatAt: toldAt + 10 };
        const asked = (dmEventTs: number) => {
            const memory = { dmRoomId: 'dm', dmEventTs, conversationHistory: [line, { sender: 'person' as const, message: 'ok', timestamp: 1 }] };
            return computerRequest(memory as never, '', true).unseenYes;
        };
        expect(asked(toldAt + 9)).toBe(true);
        expect(asked(toldAt + 11)).toBe(false);
    });

    it('a bare yes sent after a question that is no offer is theirs: it starts', async () => {
        const { run, admin } = await script('yes', toldAt - 1, 'error', true, 'Shall I go on with the laptops');
        await run({ name: 'use_computer', arguments: { job: 'Compare laptops' } });
        expect(admin.startComputerJob).toHaveBeenCalledTimes(1);
    });

    it.each(orders)('a line from the system carrying “%s” starts, tells and stops nothing', async message => {
        const { run, admin, memory } = await script(message);
        (memory as Fixture).dmSystemTurn = true;
        for (const call of calls) {
            const [row] = await run(call);
            expect(row.result.outcome).toBe('not_sent');
        }
        expect(admin.startComputerJob).not.toHaveBeenCalled();
        expect(admin.controlComputerJobs).not.toHaveBeenCalled();
        expect(blockedComputerCall(computerRequest(memory as never, '', true), 'use_computer', {}, memory as never)).toBe(SYSTEM_TURN_NOTE);
    });
});

describe('a page is made in chat when they ask for it (their message of 23 Dec, refused as “only a question”)', () => {
    const asked = [
        'you sent me the exact same thing i told u i dont want, and you also sent me the 2:04 version again.. stop using your computer now use the attached one and see if you can use your tools or other way to study the beats and come up with a rave artifact that is engaging and has dancing bricks',
        'make it again but with the song i sent', 'why did it stop? just build the page here', 'try another way and give me the rave page', 'it failed again, can you make it as a page in this chat?',
    ];
    it.each(asked)('“%s” keeps make_artifact and change_artifact open, and the start too', async message => {
        const { memory } = await script(message);
        const request = computerRequest(memory as never, '', true);
        for (const name of ['make_artifact', 'change_artifact', 'use_computer']) {
            expect(unavailableForRequest(request, name), name).toBe(false);
            expect(blockedComputerCall(request, name, {}, memory as never), name).toBeUndefined();
        }
    });
});
