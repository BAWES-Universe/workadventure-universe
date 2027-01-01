/**
 * A goal or task that uses its owner's computer (only one its owner said yes to). One job per run: it starts it, waits for it while the
 * run is still held, and hands the model what the job answered. A job that is still going, in line or waiting for the person goes on
 * after the check: it reports itself in chat, as every computer job does, so the check ends quietly and nothing is said twice.
 */
import type { DueRun } from './BrickRunner';

export interface CheckJobStarted {
    ok: boolean;
    /** Orbit's word for why not (`goals_time`, `not_agreed`, ...). */
    reason?: string;
    job?: { id: string; status: string; queuedFor: string | null };
}

export interface CheckJobLook {
    status: string;
    /** Set once the job is over and everything it does is finished. */
    over: boolean;
    endedBy: string | null;
    answer: string | null;
}

export interface TaskComputer {
    start(run: DueRun, ask: { title: string; brief: string; writes: boolean }): Promise<CheckJobStarted>;
    look(run: DueRun, jobId: string): Promise<CheckJobLook | null>;
    /** How long between two looks at a job (a test makes it short). */
    wait?: (ms: number) => Promise<void>;
}

/** How often a check looks at its job. */
export const CHECK_JOB_LOOK_MS = 10_000;
/** The check ends this long before its hold on the run runs out, so there is time to say what it has. */
const LEASE_MARGIN_MS = 60_000;
/** A run from an Orbit that does not say how long it is held: the shortest longest-run it can be set to is one minute, the usual is ten. */
const DEFAULT_HOLD_MS = 10 * 60_000;

/** Why a job that did not finish was stopped, when Orbit's own rules did it. */
const STOPPED_BY: Record<string, string> = {
    rule: ': a spending limit your owner set stopped it',
    allowance: ": this month's computer time ran out",
    goals_time: ": goals and tasks have used their share of this month's computer time",
    not_agreed: ': your owner no longer lets this one use your computer',
    goal_stopped: ': the goal or task it was for was paused, changed or ended',
};

/** Runs a wait that needs no model, so whoever holds a model slot can give it to another run meanwhile. */
export type Aside = <T>(work: () => Promise<T>) => Promise<T>;

/** `work`, but no longer than `ms`: what has not answered by then counts as unanswered. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('No answer in time')), Math.max(0, ms));
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const GOES_ON = 'It goes on by itself and tells your owner what it found when it is done. Do not say it for them now: end the check with finish_check, nothing_new, and waiting_for saying what you wait for.';

const askOf = (args: Record<string, unknown>): { title: string; brief: string } => ({
    title: typeof args.title === 'string' ? args.title.trim().slice(0, 120) : '',
    brief: typeof args.brief === 'string' ? args.brief.trim().slice(0, 4000) : '',
});

/** What a call that cannot start a job yet is told, so it can be made again; null when it has what a job needs. */
export function computerAskProblem(args: Record<string, unknown>): string | null {
    const { title, brief } = askOf(args);
    return title && brief ? null : JSON.stringify({ error: 'use_computer needs a title and a brief.' });
}

/** `pending` is told when what the model is given leaves work on the computer still to be done. */
export async function useComputer(computer: TaskComputer, run: DueRun, args: Record<string, unknown>, permit: () => Promise<boolean>, now: () => Date, aside: Aside = (work) => work(), pending: () => void = () => undefined): Promise<string> {
    const { title, brief } = askOf(args);
    const incomplete = computerAskProblem(args);
    if (incomplete) return incomplete;
    const sleep = computer.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const deadline = (run.leaseUntil ? new Date(run.leaseUntil).getTime() : now().getTime() + DEFAULT_HOLD_MS) - LEASE_MARGIN_MS;
    if (!(await permit())) return JSON.stringify({ error: 'This check may not go on.' });
    // Each wait on Orbit ends with the check's time, and even at its very end is given one look's length to answer
    const answering = () => Math.max(CHECK_JOB_LOOK_MS, deadline - now().getTime());
    // Starting can make a machine and the job may take minutes, neither needing a model: the other checks go on meanwhile
    return aside(async () => {
        let started: CheckJobStarted;
        try {
            started = await within(answering(), computer.start(run, { title, brief, writes: args.reads_only !== true }));
        } catch (error) {
            // Only Orbit's own "no" (a 4xx) says no job was made: a lost, late or unreadable answer may come after one was
            const code = (error as { response?: { status?: number } }).response?.status;
            if (code !== undefined && code >= 400 && code < 500) return JSON.stringify({ error: refusedWords(undefined) });
            pending();
            return JSON.stringify({ error: 'No answer came back, so a job may or may not have started. If it did, it tells your owner what it found by itself. Do not say it started or that it did not.' });
        }
        if (!started.ok || !started.job) return JSON.stringify({ error: refusedWords(started.reason) });
        const { id, status, queuedFor } = started.job;
        if (status === 'queued' && queuedFor === 'paused') {
            pending();
            return JSON.stringify({ computer: 'The job is paused and waits until your owner resumes it.', note: 'It does not go on by itself. End the check with finish_check, nothing_new, and waiting_for saying that the job is paused.' });
        }
        if (status === 'queued') {
            pending();
            return JSON.stringify({ computer: queuedFor === 'allowance' ? "This month's computer time is used up, so the job is in line and starts when it renews." : 'The job is in line behind other work.', note: GOES_ON });
        }
        return follow(computer, run, id, permit, now, sleep, deadline, answering, pending);
    });
}

async function follow(computer: TaskComputer, run: DueRun, id: string, permit: () => Promise<boolean>, now: () => Date, sleep: (ms: number) => Promise<void>, deadline: number, answering: () => number, pending: () => void): Promise<string> {
    const goesOn = (words: string): string => {
        pending();
        return JSON.stringify({ computer: words, note: GOES_ON });
    };
    for (;;) {
        let look: CheckJobLook | null = null;
        try {
            look = await within(answering(), computer.look(run, id));
        } catch {
            look = null;
        }
        if (look?.over) {
            if (look.status === 'done' && look.answer) return JSON.stringify({ computer_found: look.answer });
            // The check has not read what it did
            if (look.status === 'done') return goesOn('The job finished and tells your owner itself what it did.');
            const stopped = `The job did not finish${STOPPED_BY[look.endedBy ?? ''] ?? ''}. Your owner is told about it by itself.`;
            // With nothing found, it is not something the check read
            return JSON.stringify(look.answer ? { computer: stopped, so_far: look.answer } : { error: stopped });
        }
        if (look?.status === 'waiting') return goesOn('The job is waiting for your owner, and asks them itself.');
        if (look?.status === 'queued') return goesOn('The job went back in line.');
        if (now().getTime() + CHECK_JOB_LOOK_MS >= deadline) return goesOn('The job is still working.');
        await sleep(CHECK_JOB_LOOK_MS);
        if (!(await permit())) return goesOn('The job is still working.');
    }
}

/** Orbit's refusal in words the model can act on. */
function refusedWords(reason: string | undefined): string {
    if (reason === 'goals_time') return 'Goals and tasks have used their share of this month\'s computer time, so this job did not start. Say so if the check needs it (result cannot).';
    if (reason === 'not_agreed') return 'Your owner has not said this one may use your computer. They can turn on "May use the computer" on your page under Goals and tasks.';
    if (reason === 'goal_stopped') return 'The goal or task this check is for was paused, changed or ended, so this job did not start.';
    if (reason === 'off') return 'Your computer is off, so this job did not start.';
    return 'The computer could not take this job just now, so nothing was started.';
}
