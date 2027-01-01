/**
 * Goals and checks using the computer, waiting for the month, and the once-a-month line: what the check is told and offered, how it waits
 * for its job without saying things twice, and the fixed words (no model) for the run-out card.
 */
import { describe, expect, it, vi } from 'vitest';

import { COMPUTER_TIME_CHOICE_KEY, timeCardText, askedSaid, computerTimeChoiceOf, reminderAt, renewedSaid, reminderWords, waitSaid } from '../ai/ComputerTimeCard';
import { BrickRunner, type BrickRunnerApi, type BrickSpeaker, type BrickTaskModel, type DueRun, type TaskOutcome } from '../server/BrickRunner';
import { useComputer, type TaskComputer } from '../server/BrickTaskComputer';
import { jobLine } from '../ai/JobStatusLine';
import { taskPrompt } from '../server/BrickTaskRun';
import { computerReportOf, computerTimeOf, reportText, TIME_WARNING_AR, TIME_WARNING_TEXT } from '../server/ComputerReports';

const NOW = new Date('2026-11-15T06:06:00Z');
const run = (over: Partial<DueRun> = {}): DueRun => ({
    runId: 'run-1', itemId: 'item-1', brickId: 'brick-1', userId: 'user-1', matrixUserId: '@sara:x', kind: 'goal', words: 'Watch flight prices', condition: null, outcome: 'Booked', steps: [], statusLine: null,
    timeZone: 'Asia/Kuwait', dueAt: '2026-11-15T06:00:00Z', late: false, fresh: false, attempt: 1, deliveredEventId: null, deliveredReport: null, leaseUntil: '2026-11-15T06:16:00Z', ...over,
});
const brick = { name: 'Scout', instructions: '' };

describe('what a check is told about the computer', () => {
    it('offers it only with their yes, says how to give one, and keeps the old words where there is no computer', () => {
        expect(taskPrompt(run({ computer: 'allowed' }), brick, NOW, { computer: true })).toContain('Your owner said you may use your computer for this one');
        expect(taskPrompt(run({ computer: 'not_agreed' }), brick, NOW)).toContain('turn on "May use the computer"');
        expect(taskPrompt(run(), brick, NOW)).toContain('use an app, or use a computer in a check');
    });

    it('says how late it is and why when it waited for them', () => {
        expect(taskPrompt(run({ computer: 'allowed', waitedComputer: true, late: true }), brick, NOW, { computer: true })).toContain('6 minutes late because they had your computer');
    });
});

describe('a check using the computer', () => {
    const computer = (looks: Array<Awaited<ReturnType<TaskComputer['look']>>>, started: Awaited<ReturnType<TaskComputer['start']>> = { ok: true, job: { id: 'job-1', status: 'running', queuedFor: null } }) => {
        const look = vi.fn(async () => looks.shift() ?? looks[0] ?? null);
        const start = vi.fn(async () => started);
        return { start, look, wait: vi.fn(async () => undefined) };
    };
    const ask = { title: 'Check prices', brief: 'KWI to IST on 12 Dec', reads_only: true };

    it('waits for the job and hands the check what it found', async () => {
        const one = computer([{ status: 'running', over: false, endedBy: null, answer: null }, { status: 'done', over: true, endedBy: null, answer: 'KWD 96' }]);
        expect(await useComputer(one, run(), ask, async () => true, () => NOW)).toBe(JSON.stringify({ computer_found: 'KWD 96' }));
        expect(one.start).toHaveBeenCalledWith(expect.anything(), { title: 'Check prices', brief: 'KWI to IST on 12 Dec', writes: false });
    });

    it('stops waiting for a start that outlasts the check, and counts what it left to do', async () => {
        vi.useFakeTimers();
        try {
            const slow: TaskComputer = { ...computer([]), start: () => new Promise(() => undefined) };
            const pending = vi.fn();
            const said = useComputer(slow, run({ leaseUntil: '2026-11-15T06:07:00Z' }), ask, async () => true, () => NOW, undefined, pending);
            await vi.advanceTimersByTimeAsync(6 * 60_000);
            expect(await said).toContain('may or may not have started');
            expect(pending).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('ends quietly when the job waits for them, is in line, or outlasts the check: the job speaks for itself', async () => {
        const waiting = await useComputer(computer([{ status: 'waiting', over: false, endedBy: null, answer: null }]), run(), ask, async () => true, () => NOW);
        const queued = await useComputer(computer([], { ok: true, job: { id: 'job-1', status: 'queued', queuedFor: 'allowance' } }), run(), ask, async () => true, () => NOW);
        const long = computer([{ status: 'running', over: false, endedBy: null, answer: null }]);
        const still = await useComputer(long, run({ leaseUntil: '2026-11-15T06:07:00Z' }), ask, async () => true, () => NOW);
        for (const said of [waiting, queued, still]) expect(said).toContain('nothing_new');
        expect(queued).toContain('computer time is used up');
        expect(long.wait).not.toHaveBeenCalled();
    });

    it('says when the share of computer time for goals is used up', async () => {
        const said = await useComputer(computer([], { ok: false, reason: 'goals_time' }), run(), ask, async () => true, () => NOW);
        expect(said).toContain('used their share');
    });

    it('does not call a lost answer "nothing started", a paused job "in line", or an empty failed job something it read', async () => {
        const lost = computer([]);
        lost.start.mockRejectedValue(new Error('socket hang up'));
        expect(await useComputer(lost, run(), ask, async () => true, () => NOW)).toContain('may or may not have started');
        const refused = computer([]);
        refused.start.mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
        expect(await useComputer(refused, run(), ask, async () => true, () => NOW)).toContain('nothing was started');
        const paused = await useComputer(computer([], { ok: true, job: { id: 'job-1', status: 'queued', queuedFor: 'paused' } }), run(), ask, async () => true, () => NOW);
        expect(paused).toContain('does not go on by itself');
        const failed = await useComputer(computer([{ status: 'failed', over: true, endedBy: null, answer: null }]), run(), ask, async () => true, () => NOW);
        expect(JSON.parse(failed)).toEqual({ error: expect.stringContaining('did not finish') });
    });
});

describe('the month running out', () => {
    const raw = { key: 'k', jobId: 'j', botId: 'b', title: 'Hotel form', kind: 'paused', seq: 1, pausedWhy: 'allowance', renewsAt: '2026-12-01T00:00:00.000Z' };

    it('says whether the job starts again by itself, and offers the card', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));
            const paused = computerReportOf(raw)!;
            expect(reportText(paused)).toContain('starts again by itself on 1 Dec');
            expect(computerTimeOf(paused)).toEqual({ title: 'Hotel form', renewsAt: raw.renewsAt, resumes: true });
            const ended = computerReportOf({ ...raw, kind: 'month' })!;
            expect(reportText(ended)).toContain('won\'t start again by itself');
            expect(computerTimeOf(ended)?.resumes).toBe(false);
            expect(computerTimeOf(computerReportOf({ ...raw, heldScreen: true })!)?.resumes).toBe(false);
            // A key pasted into a job's title does not ride in the card's own field
            // Built here, so no key-shaped text sits in the file
            const made = 'abcdefgh1234'.repeat(4);
            expect(computerTimeOf({ ...paused, title: `Use ${['sk', 'proj', made].join('-')}` })?.title).not.toContain(made);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the tap replies, renewal, warning and goal outcome in Arabic for an Arabic job', () => {
        const title = 'متابعة الرحلات';
        const choice = computerTimeChoiceOf({ title, renewsAt: raw.renewsAt, choice: 'wait', timeZone: 'Asia/Kuwait', resumes: false })!;
        expect(askedSaid(choice)).toContain('طلبت من فريق Universe');
        expect(waitSaid(choice)).toContain('لن تُستأنف');
        expect(reminderWords(choice)).toContain('اطلب مني');
        expect(renewedSaid({ ...choice, resumes: true })).toContain('تلقائيًا');
        expect(timeCardText(title)).toContain('نفد وقت الحاسوب');
        expect(jobLine({ title, renewsAt: choice.renewsAt, state: 'queued', queuedFor: 'allowance' })).toContain('في الانتظار');
        const warning = reportText(computerReportOf({ ...raw, title, kind: 'done', timeWarning: true, answer: 'وصلت الرحلة' })!);
        expect(warning).toContain(TIME_WARNING_AR);
        expect(warning).toContain('ما وجدته');
        expect(reportText(computerReportOf({ ...raw, title, kind: 'rule', goalStop: 'goals_time' })!)).toContain('استنفدت حصتها');
    });

    it('reminds them on the first morning on their own clock', () => {
        expect(reminderAt(raw.renewsAt, 'Asia/Kuwait')).toBe('2026-12-01T06:00:00.000Z');
        expect(reminderAt(raw.renewsAt, 'America/New_York')).toBe('2026-12-01T14:00:00.000Z');
    });

    it('answers the two taps with fixed words', () => {
        const choice = computerTimeChoiceOf({ title: 'Hotel form', renewsAt: raw.renewsAt, resumes: true, choice: 'wait', timeZone: 'Asia/Kuwait' })!;
        expect(COMPUTER_TIME_CHOICE_KEY).toBe('universe.computer_time_choice');
        expect(waitSaid(choice)).toBe('I\'ll remind you on the morning of 1 Dec. “Hotel form” starts again by itself, so there is nothing you need to do.');
        expect(reminderWords({ ...choice, resumes: false })).toContain('Ask me to carry on');
        expect(askedSaid({ ...choice, resumes: false })).toContain('ask me to carry on');
        expect(renewedSaid(choice)).toBe('Your computer time has already renewed. “Hotel form” starts again by itself.');
        expect(renewedSaid({ ...choice, resumes: false })).toContain('Ask me to carry on');
        expect(computerTimeChoiceOf({ title: 'x', renewsAt: 'soon', choice: 'wait' })).toBeNull();
        // East of the renewal the first morning on their clock is the next day, and the words name that day
        expect(waitSaid({ ...choice, timeZone: 'Australia/Sydney' })).toContain('the morning of 2 Dec');
    });

    it('adds the once-a-month line, with no number, to a finished job only', () => {
        const done = computerReportOf({ ...raw, kind: 'done', timeWarning: true })!;
        expect(reportText(done).endsWith(TIME_WARNING_TEXT)).toBe(true);
        expect(TIME_WARNING_TEXT).not.toMatch(/\d/);
        expect(computerReportOf({ ...raw, timeWarning: true })!.timeWarning).toBe(false);
    });
});

describe('a check waiting for its job', () => {
    it('gives its model slot to the other checks while it waits', async () => {
        let jobEnds: () => void = () => undefined;
        const job = new Promise<void>((resolve) => (jobEnds = resolve));
        const began: string[] = [];
        // Three checks at once is the most: each of these waits on a computer job
        const model: BrickTaskModel = {
            run: async (due, _permit, aside): Promise<TaskOutcome> => {
                began.push(due.runId);
                if (due.runId !== 'run-4') await aside!(() => job);
                return { kind: 'stopped' };
            },
        };
        const runs = ['run-1', 'run-2', 'run-3', 'run-4'].map((runId) => run({ runId }));
        const api = { claimDue: async () => ({ runs, held: [] }), checkRun: async () => ({ ok: true }) } as unknown as BrickRunnerApi;
        const runner = new BrickRunner(api, {} as BrickSpeaker, { warn: () => undefined }, model);
        await runner.tick();
        await vi.waitFor(() => expect(began).toContain('run-4'));
        jobEnds();
        await runner.idle();
    });
});

describe('what a finished or stopped job says for a goal', () => {
    const raw = { key: 'k', jobId: 'j', botId: 'b', title: 'Check prices', kind: 'done' };

    it('says what a job that outlasted its check found', () => {
        expect(reportText(computerReportOf({ ...raw, answer: 'KWD 96 on Pegasus.' })!)).toContain('What it found:\nKWD 96 on Pegasus.');
    });

    it('never calls its own rules a rule the person set', () => {
        for (const [goalStop, said] of [['goals_time', 'used their share'], ['not_agreed', 'no longer has your yes'], ['goal_stopped', 'paused, changed or ended']]) {
            const text = reportText(computerReportOf({ ...raw, kind: 'rule', goalStop })!);
            expect(text).toContain(said);
            expect(text).not.toContain('rule you set');
        }
        expect(reportText(computerReportOf({ ...raw, kind: 'rule', why: 'No computer on Fridays' })!)).toContain('rule you set');
    });
});
