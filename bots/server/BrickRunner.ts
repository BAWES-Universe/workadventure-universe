/**
 * Goals and tasks, the bot server's part (game #2002): Orbit is the only scheduler, and this is what runs what it hands out.
 *
 * Every minute or so Orbit is asked for the runs that fell due (one run for each due time, claimed in its database, so two bot
 * servers or a retry never share one). A reminder is fixed text with no model: it is said once in its owner's own chat with their
 * Brick, and then reported. Nothing here starts a run on its own, and no timer of any provider does.
 *
 * Said once, however often a run is handed out again:
 *  - the message goes with the run's own id as its Matrix transaction id, so a second try of the same run is the same message to
 *    Matrix (it answers with the event it already made);
 *  - the event id it got back is kept in Orbit right after the send; a run handed out again that carries one is not sent again.
 *  - before the send, Orbit is asked whether the run may still go on (paused, finished, deleted or changed means it may not).
 * Never claimed as exactly once outside Universe.
 *
 * Only reminders run here so far; the other kinds wait for the parts that run them (watches, briefings and goals use a model). The due
 * call asks only for the kinds run here (RUNNABLE_KINDS), so Orbit never hands out, and never burns tries of, a run nothing here will try.
 */

import type { GoalAsk, TaskResult } from './BrickTaskRun';
import type { QuietHolds } from './QuietHolds';
import type { StepsField } from '../ai/ToolSteps';
import { itemReminder } from './BrickCheckDecision';
import { hideSecrets } from './hideSecretsInChat';
import { createHash } from 'node:crypto';
import type { EarlierWords } from './ComputerReports';
import { checkpointOf, historyOf, refsOf, type CheckHistory, type CheckMessage, type CheckRecords, type Checkpoint, type RaisedRef } from './BrickCheckRecords';

/** A run Orbit handed out, as far as this part needs it (POST /api/bricks/items/due). */
export interface DueRun {
    runId: string;
    itemId: string;
    brickId: string;
    userId: string;
    /** The owner's Matrix user id (like @uuid:domain), the person Brick speaks to; null when they have none, and then nothing can be said. */
    matrixUserId: string | null;
    kind: 'reminder' | 'schedule' | 'watch' | 'goal';
    words: string;
    /** A watch: what it speaks for. A goal: the outcome the person named, its steps so far and its last status line. */
    condition: string | null;
    outcome: string | null;
    steps: { text: string; state: 'todo' | 'doing' | 'done' }[];
    statusLine: string | null;
    timeZone: string;
    dueAt: string;
    /** A run that came after an outage: it says when it was due. */
    late: boolean;
    /** A watch or goal that was away for a while: one fresh check now, never a catch-up. */
    fresh: boolean;
    attempt: number;
    deliveredEventId: string | null;
    /** With `deliveredEventId`, how the run was to be reported when its message went out, if Orbit kept that (an older Orbit does not). */
    deliveredReport: KeptReport | null;
    /** What this check already told its person and when it last looked completely; absent for a reminder and from an Orbit that keeps none. */
    checkpoint?: Checkpoint | null;
    history?: CheckHistory | null;
    /** A single extra occurrence for one or more personal reminders on this check. */
    itemReminder?: boolean;
}

export type RunCheck = { ok: true } | { ok: false; reason: string };

export interface RunReport {
    attempt: number;
    state: 'done' | 'failed';
    outcome?: 'quiet' | 'spoke' | 'waiting';
    result?: string;
    error?: string;
    /** A goal's progress after this run. */
    progress?: { statusLine?: string | null; steps?: { text: string; state: 'todo' | 'doing' | 'done' }[]; waitingFor?: string | null };
    /** A goal that cannot tell if it reached the outcome, or whose date passed: Orbit says whether its person is to be asked (once). */
    ask?: GoalAsk;
    /** The question is about something its person was never told of. */
    askAgain?: boolean;
    /** The things this run saw, by the source's own ids (never a subject, words or a link). */
    raised?: RaisedRef[];
    /** What it saw and left out because its person was already told that very state. */
    held?: RaisedRef[];
    /** The run looked at everything it meant to. */
    complete?: boolean;
    /** Not all of a watch's news fitted the message: it stays on for the rest, where speaking would end it. */
    more?: boolean;
}

/** How a run that said something was to be reported, kept with where its message went so a run handed out again after a restart reports that. */
export type KeptReport = Pick<RunReport, 'outcome' | 'result' | 'progress' | 'raised' | 'held' | 'complete' | 'more'> & {
    /** Saved by an earlier version, which sent a found outcome as completion: its person is asked instead. */
    reached?: boolean;
};

/** What a run says about the things it saw, as the report carries it (nothing when it said none). */
function recordsOfReport(records: CheckRecords | undefined): Pick<RunReport, 'raised' | 'held' | 'complete'> {
    if (!records) return {};
    return {
        ...(records.raised.length > 0 ? { raised: records.raised } : {}),
        ...(records.held.length > 0 ? { held: records.held } : {}),
        ...(records.complete ? { complete: true } : {}),
    };
}

/** What Orbit answered to a report: whether the person is to be told of a row of failures. */
export interface ReportAnswer {
    tellPerson: boolean;
    /** The question this run's report is to ask the person, once (Orbit says none when one is open or was answered "keep going"). */
    askPerson?: GoalAsk | null;
}

/** A goal or task that waits because its owner's usage for goals and tasks is used up: said once per wait. */
export interface HeldNotice {
    itemId: string;
    brickId: string;
    userId: string;
    matrixUserId: string | null;
    kind: DueRun['kind'];
    words: string;
    resumesAt: string;
    timeZone: string | null;
    waitId: string;
    /** The person has no Universe AI usage at all: there is no time it carries on, so none is said. */
    noUsage?: true;
}

/** A run Orbit gave up on without a report (a one-off reminder that failed every try): its person is told once, then Orbit is told they were. */
export interface FailedNotice {
    runId: string;
    itemId: string;
    brickId: string;
    userId: string;
    matrixUserId: string | null;
    kind: DueRun['kind'];
    words: string;
    timeZone: string | null;
    error: string;
}

/** What this part asks of Orbit. */
export interface BrickRunnerApi {
    quietHolds?: QuietHolds;
    /** The runs that fell due, and the goals and tasks that wait for usage; throws when Orbit cannot be asked (nothing is lost: they are handed out again). */
    claimDue(kinds: readonly DueRun['kind'][]): Promise<{ runs: DueRun[]; held: HeldNotice[]; failed?: FailedNotice[] }>;
    checkRun(runId: string, attempt: number, paidBy?: 'universe'): Promise<RunCheck>;
    /** Keeps the chat event the run's message got, and with it how the run is to be reported when it has said something that matters to that. Returns whether Orbit kept it. */
    keepDelivered(runId: string, eventId: string, report?: KeptReport): Promise<boolean>;
    /** Null when Orbit did not record it. */
    report(runId: string, report: RunReport): Promise<ReportAnswer | null>;
    /** The person was told about a row of failures (the report said so). Only after it went out. */
    keepTold(runId: string): Promise<boolean>;
    /** The person was asked the goal's question (the report said `askPerson`). Only after it went out. */
    keepAsked?(runId: string): Promise<boolean>;
    /** The person was told their goal or task waits for usage. Only after it went out. */
    keepHeldTold(itemId: string, waitId: string): Promise<boolean>;
}

/** Runs a watch, a briefing or a goal on a model (game #2002); see BrickTaskModel in the bot server. */
export interface BrickTaskModel {
    run(run: DueRun, permit: (paidBy?: 'universe') => Promise<boolean>): Promise<TaskOutcome>;
}

/** How a run on a model ended. `stopped` and `unsure` leave it unreported: it was changed meanwhile, or a blip says nothing (the lease hands it out again). */
/** What a run ends with once decided here: a found outcome is a question by then, never completion. */
export type DecidedResult = Exclude<TaskResult, { kind: 'reached' }>;

export type TaskOutcome = { kind: 'result'; result: DecidedResult } | { kind: 'stopped' } | { kind: 'unsure' } | { kind: 'failed'; error: string };

/**
 * What came of saying it. `no_chat` and `not_allowed` are certain answers that will not fix themselves; `unsure` is "could not tell"
 * (a lookup or Orbit's access check failed, the send threw), which a later try may settle, so it is never reported as a failure.
 */
export type SpokeAnswer = { ok: true; eventId: string; earlier?: EarlierWords } | { ok: false; reason: 'no_chat' | 'not_allowed' | 'unsure' };

/** Says something in a person's own chat with a Brick. */
export interface BrickSpeaker {
    say(brickId: string, matrixUserId: string, text: string, transactionId: string, extra?: { check?: CheckMessage; steps?: { field: StepsField; text: string }; again?: boolean }): Promise<SpokeAnswer>;
}

/** The kinds of run this server can run, asked of Orbit's due list so it never hands out (and burns) what nothing here will try. Without a model, only reminders. */
export const RUNNABLE_KINDS: readonly DueRun['kind'][] = ['reminder'];
export const MODEL_KINDS: readonly DueRun['kind'][] = ['reminder', 'schedule', 'watch', 'goal'];

/** One run of Orbit's answer, kept only when it has what a run needs. */
export function dueRunOf(raw: unknown): DueRun | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const run = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    const kinds = ['reminder', 'schedule', 'watch', 'goal'];
    if (!text(run.runId) || !text(run.itemId) || !text(run.brickId) || !text(run.userId) || !text(run.words) || !text(run.timeZone) || !text(run.dueAt)) return null;
    if (typeof run.kind !== 'string' || !kinds.includes(run.kind) || typeof run.attempt !== 'number') return null;
    const steps: DueRun['steps'] = [];
    if (Array.isArray(run.steps)) {
        for (const one of run.steps) {
            const step = one as { text?: unknown; state?: unknown } | null;
            if (typeof step?.text === 'string' && step.text && (step.state === 'todo' || step.state === 'doing' || step.state === 'done')) steps.push({ text: step.text, state: step.state });
        }
    }
    const checkpoint = checkpointOf(run.checkpoint);
    const history = historyOf(run.history);
    return {
        runId: run.runId,
        itemId: run.itemId,
        brickId: run.brickId,
        userId: run.userId,
        matrixUserId: typeof run.matrixUserId === 'string' && run.matrixUserId ? run.matrixUserId : null,
        kind: run.kind as DueRun['kind'],
        words: run.words,
        condition: typeof run.condition === 'string' && run.condition ? run.condition : null,
        outcome: typeof run.outcome === 'string' && run.outcome ? run.outcome : null,
        steps,
        statusLine: typeof run.statusLine === 'string' && run.statusLine ? run.statusLine : null,
        timeZone: run.timeZone,
        dueAt: run.dueAt,
        late: run.late === true,
        fresh: run.fresh === true,
        attempt: run.attempt,
        deliveredEventId: typeof run.deliveredEventId === 'string' && run.deliveredEventId ? run.deliveredEventId : null,
        deliveredReport: keptReportOf(run.deliveredReport),
        ...(checkpoint ? { checkpoint } : {}),
        ...(history ? { history } : {}),
        ...(run.itemReminder === true ? { itemReminder: true } : {}),
    };
}

/** What Orbit kept of how a run was to be reported, only when it has what a report needs. */
function keptReportOf(raw: unknown): KeptReport | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const kept = raw as Record<string, unknown>;
    if ((kept.outcome !== 'spoke' && kept.outcome !== 'waiting') || typeof kept.result !== 'string' || kept.result.length === 0) return null;
    const progress = typeof kept.progress === 'object' && kept.progress !== null ? (kept.progress as NonNullable<KeptReport['progress']>) : undefined;
    const raised = refsOf(kept.raised);
    const held = refsOf(kept.held);
    return { outcome: kept.outcome, result: hideSecrets(kept.result).slice(0, RESULT_MAX), ...(progress ? { progress } : {}), ...(kept.reached === true ? { reached: true } : {}), ...(raised.length > 0 ? { raised } : {}), ...(held.length > 0 ? { held } : {}), ...(kept.complete === true ? { complete: true } : {}), ...(kept.more === true ? { more: true } : {}) };
}

/** One held notice of Orbit's answer, kept only when it has what saying it needs. */
export function heldNoticeOf(raw: unknown): HeldNotice | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const one = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    if (!text(one.itemId) || !text(one.brickId) || !text(one.userId) || !text(one.words) || !text(one.resumesAt) || !text(one.waitId)) return null;
    if (one.kind !== 'reminder' && one.kind !== 'schedule' && one.kind !== 'watch' && one.kind !== 'goal') return null;
    return {
        itemId: one.itemId,
        brickId: one.brickId,
        userId: one.userId,
        matrixUserId: typeof one.matrixUserId === 'string' && one.matrixUserId ? one.matrixUserId : null,
        kind: one.kind,
        words: one.words,
        resumesAt: one.resumesAt,
        timeZone: typeof one.timeZone === 'string' && one.timeZone ? one.timeZone : null,
        waitId: one.waitId,
        ...(one.noUsage === true ? { noUsage: true as const } : {}),
    };
}

/** One failed notice of Orbit's answer, kept only when it has what saying it needs. */
export function failedNoticeOf(raw: unknown): FailedNotice | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const one = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    if (!text(one.runId) || !text(one.itemId) || !text(one.brickId) || !text(one.userId) || !text(one.words)) return null;
    if (one.kind !== 'reminder' && one.kind !== 'schedule' && one.kind !== 'watch' && one.kind !== 'goal') return null;
    return {
        runId: one.runId,
        itemId: one.itemId,
        brickId: one.brickId,
        userId: one.userId,
        matrixUserId: typeof one.matrixUserId === 'string' && one.matrixUserId ? one.matrixUserId : null,
        kind: one.kind,
        words: one.words,
        timeZone: typeof one.timeZone === 'string' && one.timeZone ? one.timeZone : null,
        error: typeof one.error === 'string' && one.error.trim() ? one.error.slice(0, ERROR_MAX) : 'it did not work',
    };
}

/** The words of a reminder: its fixed text, and when it was due if it came late. Never a model's words. */
export function reminderText(run: Pick<DueRun, 'words' | 'late' | 'dueAt' | 'timeZone'>): string {
    const words = run.words.trim();
    if (!run.late) return `Reminder: ${words}`;
    return `Late (due ${clockTime(run.dueAt, run.timeZone)}): ${words}`;
}

function clockTime(iso: string, timeZone: string): string {
    const at = new Date(iso);
    try {
        return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(at);
    } catch {
        // A zone this server does not know: still said, in UTC, rather than not said
        return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(at) + ' UTC';
    }
}

/** The Matrix transaction id of a run's message: the same on every try of the run. */
export const transactionIdOfRun = (runId: string) => `brick-run:${runId}`;
/** A goal's question has its own: news an earlier try sent under the run's id must never stand in for it. */
export const transactionIdOfAsk = (runId: string) => `brick-ask:${runId}`;

/**
 * A report of a try when other words of an earlier one are in the chat. The result is what is really there. Unless that message told the
 * very same things, nothing these carried was told: the next run looks from where the last one did, and a watch stays on for it.
 */
function inChatReport<T extends { raised?: unknown; held?: unknown; complete?: boolean; result?: string; more?: boolean }>(report: T, earlier: EarlierWords, kind: DueRun['kind']): T {
    const result = (earlier.words ?? 'Said in chat').slice(0, RESULT_MAX);
    if (earlier.sameThings) return { ...report, result };
    const { raised: _raised, held: _held, complete: _complete, ...rest } = report;
    return { ...rest, result, ...(kind === 'watch' ? { more: true } : {}) } as T;
}

const RESULT_MAX = 1000;

/** Index i here is index i in the delivery. Only the chat field gets the name. */
function checkMessage(run: DueRun, raised?: RaisedRef[], names?: (string | null)[]): CheckMessage | undefined {
    if (!raised?.length) return undefined;
    const items = raised.map((_, index) => ({ name: names?.[index] ? hideSecrets(names[index]) : null }));
    const told = createHash('sha256').update(JSON.stringify(raised.map((one) => [one.source, one.ref, one.state ?? null]).map((one) => JSON.stringify(one)).sort())).digest('hex').slice(0, 16);
    return { v: 1, runId: run.runId, itemId: run.itemId, items, told };
}

const ERROR_MAX = 300;
/** Runs on a model at once on this server (a model call takes a while, and a reminder never waits behind them). Infrastructure, not a product limit. */
export const MODEL_RUNS_AT_ONCE = 3;
/** How many said-but-unreported results are kept in memory to be reported whole when the run is handed out again. */
const UNREPORTED_MAX = 200;
/** The receipts a round offers to Orbit again: a slow Orbit holds up this many calls, never every one waiting. */
const RECEIPTS_PER_TICK = 10;
/** A receipt Orbit never took is let go after this long (technical, from when it was first kept): never retried for ever. */
const RECEIPT_HOURS = 24;

/** A message that went out with things Orbit could not be told it carried: the event and what it carried wait here until Orbit has them. */
type PendingReceipt = { eventId: string; kept: KeptReport; report?: RunReport; asked?: boolean; receiptKept?: boolean; since?: number };

const FAILED_WORDS: Record<'no_chat' | 'not_allowed', string> = {
    no_chat: 'Brick could not find its chat with the person to say it in',
    not_allowed: 'The person may not message this Brick now',
};

/** A goal or task that waits for usage, said once: the check waits, nothing is lost, and when it carries on. */
export function heldText(notice: Pick<HeldNotice, 'words' | 'resumesAt' | 'timeZone' | 'noUsage'>): string {
    if (notice.noUsage) {
        return `"${notice.words.trim()}" can't run: your account has no Universe AI usage right now. Nothing is lost. To run it, switch me to your own AI key.`;
    }
    return `"${notice.words.trim()}" has to wait: goals and tasks have used their part of your usage for now. Nothing is lost, and it carries on at ${clockTime(notice.resumesAt, notice.timeZone ?? 'UTC')}. You can still chat with me as usual.`;
}

/**
 * A run that did not work, said once to the person (Orbit says when): what it was, and why. A reminder happens once and Orbit has
 * given up on it by now, so it is not promised another try; a schedule or a watch has a next time.
 */
export function failedText(run: Pick<DueRun, 'words'> & { kind?: DueRun['kind'] }, error: string): string {
    const why = `I couldn't do "${run.words.trim()}": ${error.trim().replace(/[.!?]+$/, '')}.`;
    return run.kind === 'reminder' ? `${why} I won't try it again on my own. Ask me and I'll try again.` : `${why} I'll try again at the next time, or ask me any time.`;
}

/** The goal's one question, as the person reads it: what the goal found, and the three answers. */
export function askedText(message: string): string {
    return `${message.trim()}\n\nYou can tell me: close it, keep going, or change it.`;
}

export const transactionIdOfTold = (runId: string) => `brick-told:${runId}`;
export const transactionIdOfHeld = (itemId: string, waitId: string) => `brick-held:${itemId}:${waitId}`;

export class BrickRunner {
    private running = false;
    private timer: NodeJS.Timeout | undefined;
    private stopped = false;
    /** Runs on a model that this server has in hand (Orbit may hand one out again while it is still being worked on: it is then left to the first). */
    /** The runs at work, by run id: a run handed out again while its first try is at work is the same run, now on a newer try. */
    private readonly inFlight = new Map<string, DueRun>();
    /** What a run said and then could not report (Orbit did not take the report): reported whole, not as a plain "Said", when it is handed out again. */
    private readonly unreported = new Map<string, RunReport>();
    /**
     * A message that went out with things Orbit could not be told it carried (the receipt did not take). It is never said again and never
     * thought again: the same event and the same report are offered to Orbit until it keeps them (at most UNREPORTED_MAX, the oldest dropped first).
     */
    private readonly receipts = new Map<string, PendingReceipt>();
    private readonly modelRuns = new Set<Promise<void>>();
    // Summary lines being settled in the shared store (see `settle`)
    private readonly settling = new Set<Promise<void>>();
    private activeModelRuns = 0;
    private readonly waitingForSlot: Array<() => void> = [];

    constructor(
        private readonly api: BrickRunnerApi,
        private readonly speaker: BrickSpeaker,
        private readonly log: Pick<Console, 'warn'> = console,
        /** Runs watches, briefings and goals. Without it this server runs reminders only, and asks Orbit for nothing else. */
        private readonly model?: BrickTaskModel
    ) {}

    /** Asks Orbit every `everyMs` (nothing depends on exactly when). One after another: a slow try never overlaps the next. */
    start(everyMs: number): void {
        this.stopped = false;
        const next = () => {
            if (this.stopped) return;
            this.timer = setTimeout(async () => {
                await this.tick();
                next();
            }, everyMs);
            this.timer.unref?.();
        };
        next();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
    }

    /** Resolves when every run on a model that was started has ended (for a shutdown, and for tests). */
    async idle(): Promise<void> {
        while (this.modelRuns.size > 0) await Promise.allSettled([...this.modelRuns]);
    }

    /**
     * One round: claim what is due, run the reminders now, say what waits for usage, and set the runs on a model going (they do not hold the
     * round: a reminder in the next round never waits behind a model). Safe to call twice at once: the second does nothing.
     */
    async tick(): Promise<number> {
        if (this.running) return 0;
        this.running = true;
        try {
            let work: { runs: DueRun[]; held: HeldNotice[]; failed?: FailedNotice[] };
            try {
                work = await this.api.claimDue(this.model ? MODEL_KINDS : RUNNABLE_KINDS);
            } catch (error) {
                this.log.warn('[BrickRunner] Could not ask Orbit what is due:', error instanceof Error ? error.message : error);
                return 0;
            }
            let handled = 0;
            // Reminders first: fixed text, no model, and the one thing that is on time to the minute
            const ordered = [...work.runs].sort((a, b) => Number(b.kind === 'reminder') - Number(a.kind === 'reminder'));
            for (const run of ordered) {
                if (this.stopped) break;
                if (run.kind !== 'reminder') {
                    if (this.model) this.startModelRun(run);
                    // Without a model they are never asked for; one that arrives anyway is left alone, never reported as failed
                    continue;
                }
                try {
                    if (await this.runOne(run)) handled += 1;
                } catch (error) {
                    // One run that breaks never stops the ones behind it; Orbit hands it out again when its lease is over
                    this.log.warn(`[BrickRunner] A run (${run.runId}) did not finish:`, error instanceof Error ? error.message : error);
                }
            }
            await this.retryReceipts();
            for (const notice of work.held) {
                if (this.stopped) break;
                try {
                    if (notice.matrixUserId && this.api.quietHolds) {
                        const action = await this.api.quietHolds.before(notice);
                        if (action === 'retry') continue;
                        if (action === 'quiet') {
                            await this.api.keepHeldTold(notice.itemId, notice.waitId);
                            continue;
                        }
                    }
                    await this.sayHeld(notice);
                } catch (error) {
                    this.log.warn(`[BrickRunner] Could not say that ${notice.itemId} waits:`, error instanceof Error ? error.message : error);
                }
            }
            for (const notice of work.failed ?? []) {
                if (this.stopped) break;
                try {
                    await this.sayFailed(notice);
                } catch (error) {
                    this.log.warn(`[BrickRunner] Could not say that run ${notice.runId} failed:`, error instanceof Error ? error.message : error);
                }
            }
            return handled;
        } finally {
            await this.settled();
            this.running = false;
        }
    }

    // --- a reminder: fixed text ---------------------------------------------------------------------------------------------------------

    /** Returns whether the run was dealt with here (said and reported, or reported as failed). */
    private async runOne(run: DueRun): Promise<boolean> {
        const text = reminderText(run);
        let eventId = run.deliveredEventId;
        if (!eventId) {
            // The run may have been paused, finished, deleted or changed since it was claimed, or its Brick switched off or deleted
            const said = await this.say(run, text, transactionIdOfRun(run.runId), async () => (await this.api.checkRun(run.runId, run.attempt)).ok);
            if (said === 'left') return false;
            if (said === 'failed') return true;
            eventId = said;
        }
        await this.api.report(run.runId, { attempt: run.attempt, state: 'done', outcome: 'spoke', result: text.slice(0, RESULT_MAX) });
        return true;
    }

    /**
     * Says it in the owner's own chat under the run's own transaction id and keeps where it went, if `may` still allows the run. 'left' when
     * it does not, or when it could not be told whether it could be said (nothing is reported: the lease hands the run out again, and the same
     * transaction id keeps it one message), 'failed' when it never can be (reported failed), else the event id. When an earlier try's words
     * are what is in the chat, `chat.earlier` says so, and neither the delivery nor the report says more than that message did (see
     * `inChatReport`).
     */
    private async say(run: DueRun, text: string, transactionId: string, may: () => Promise<boolean>, keep = true, report?: KeptReport, names?: (string | null)[], chat: { earlier?: EarlierWords } = {}): Promise<string> {
        const ready = await this.prepareLine(run, transactionId, may);
        if (!ready) return 'left';
        if (!run.matrixUserId) return this.fail(run, 'no_chat').then(() => 'failed');
        const { fold } = ready;
        if (fold) text = fold.line + text;
        const check = checkMessage(run, report?.raised, names);
        // A try handed out again whose earlier one kept no delivery: it may have sent other words under this transaction id
        const again = run.attempt > 1 && ((report?.raised?.length ?? 0) > 0 || (report?.held?.length ?? 0) > 0 || report?.complete === true);
        const extra = { ...(check ? { check } : {}), ...(again ? { again: true } : {}) };
        let spoke: SpokeAnswer;
        try {
            spoke = Object.keys(extra).length > 0
                ? await this.speaker.say(run.brickId, run.matrixUserId, text, transactionId, extra)
                : await this.speaker.say(run.brickId, run.matrixUserId, text, transactionId);
        } catch (error) {
            // Given back when the send threw: a summary line left leased is out of reach for a minute
            await fold?.finish(false);
            throw error;
        }
        // Settled in the shared store while Orbit is told what happened: the receipt and the report never wait for it. An earlier try's
        // words in the chat are not this text, so a summary line taken for this one is given back
        this.settle(fold, 'eventId' in spoke && !spoke.earlier);
        if ('eventId' in spoke) {
            this.settleLater(this.api.quietHolds?.completed(run));
            chat.earlier = spoke.earlier;
            const carried = report && spoke.earlier ? inChatReport(report, spoke.earlier, run.kind) : report;
            // Right after the send and before the report; a crash between the two leaves the same transaction id to say it again as one message
            const tracked = keep && (carried?.raised?.length ?? 0) > 0;
            if (keep && !(await (carried ? this.api.keepDelivered(run.runId, spoke.eventId, carried) : this.api.keepDelivered(run.runId, spoke.eventId)))) {
                // Never finish a tracked occurrence without the receipt, and never word it again: the event and what it carried are kept here, and
                // the next time the run is handed out only they are offered to Orbit again (no model run, no second message)
                if (tracked) {
                    this.keepReceipt(run.runId, { eventId: spoke.eventId, kept: carried! });
                    return 'left';
                }
                this.log.warn(`[BrickRunner] Orbit did not keep where run ${run.runId} spoke; it is reported all the same`);
            }
            return spoke.eventId;
        }
        if (spoke.reason === 'unsure') {
            this.log.warn(`[BrickRunner] Could not tell whether run ${run.runId} could be said just now; it is tried again when its lease is over`);
            return 'left';
        }
        await this.fail(run, spoke.reason);
        return 'failed';
    }

    /**
     * The overnight line for a run's message is got ready FIRST, and only then is the run's permission asked: the wait for the shared store
     * never stands between that permission and the message, so a run paused, finished, deleted or changed during it says nothing. Nothing
     * comes back when the run may no longer speak (a line taken is given back). Under the message's own transaction id: a retry gets the
     * first message back whatever its words, so a line is never added to one that was tried before.
     */
    private async prepareLine(run: DueRun, transactionId: string, may: () => Promise<boolean>) {
        const fold = run.matrixUserId ? await this.api.quietHolds?.take(run, transactionId) : undefined;
        let allowed = false;
        try {
            allowed = await may();
        } finally {
            if (!allowed) this.settle(fold, false);
        }
        return allowed ? { fold } : undefined;
    }

    private async fail(run: DueRun, reason: 'no_chat' | 'not_allowed'): Promise<boolean> {
        // A run that fails tells its person (Orbit says when); when the chat itself is what failed there is no way to tell them here, so
        // Orbit is not told it was told (it asks again at the next failure) and "Everything Brick did" shows it at once
        await this.api.report(run.runId, { attempt: run.attempt, state: 'failed', error: FAILED_WORDS[reason].slice(0, ERROR_MAX) });
        return true;
    }

    // --- a watch, a briefing or a goal: on a model ---------------------------------------------------------------------------------------

    private startModelRun(run: DueRun): void {
        // Handed out again while the first try is still at work: that one goes on, and this one is left alone
        const running = this.inFlight.get(run.runId);
        if (running) {
            // Its lease ran out and Orbit handed it out again as a newer try, which makes the older one stale at the next check: the one at work
            // goes on as the newer try (its checks and its report ask for the try it holds now), so it is neither dropped nor stopped
            if (run.attempt > running.attempt) running.attempt = run.attempt;
            return;
        }
        this.inFlight.set(run.runId, run);
        const work = (async () => {
            await this.waitForSlot();
            try {
                if (!this.stopped) await this.runWithModel(run);
            } catch (error) {
                this.log.warn(`[BrickRunner] A run (${run.runId}) did not finish:`, error instanceof Error ? error.message : error);
            } finally {
                await this.settled();
                this.releaseSlot();
                this.inFlight.delete(run.runId);
            }
        })();
        this.modelRuns.add(work);
        void work.finally(() => this.modelRuns.delete(work));
    }

    private async waitForSlot(): Promise<void> {
        if (this.activeModelRuns < MODEL_RUNS_AT_ONCE) {
            this.activeModelRuns += 1;
            return;
        }
        await new Promise<void>((resolve) => this.waitingForSlot.push(resolve));
    }

    private releaseSlot(): void {
        const next = this.waitingForSlot.shift();
        // The slot goes straight to the next one waiting
        if (next) next();
        else this.activeModelRuns -= 1;
    }

    private async runWithModel(run: DueRun): Promise<void> {
        if (!this.model) return;
        // Said before and handed out again: it is not said (or run) a second time
        if (run.deliveredEventId) {
            this.settleLater(this.api.quietHolds?.completed(run));
            this.receipts.delete(run.runId);
        }
        if (run.deliveredEventId) {
            // Reported as it was meant to be: from this server's memory, else from what Orbit kept with the delivery, else as plain "said"
            const kept = this.unreported.get(run.runId);
            const saved = run.deliveredReport;
            // Only a goal's owner closes it: a found outcome saved with the delivery is asked about now, under its own message
            if (!kept && saved?.reached && saved.result) {
                await this.askPerson(run, { kind: 'ask', ask: 'unsure', askAgain: true, message: saved.result, progress: saved.progress ?? {} }, () => Promise.resolve(true));
                return;
            }
            const stored: RunReport | undefined = run.deliveredReport ? { ...run.deliveredReport, attempt: run.attempt, state: 'done' } : undefined;
            const answer = await this.api.report(run.runId, kept ? { ...kept, attempt: run.attempt } : stored ?? { attempt: run.attempt, state: 'done', outcome: 'spoke', result: 'Said in chat' });
            if (answer !== null) this.unreported.delete(run.runId);
            return;
        }
        // Said already, and Orbit did not keep what it carried: only that is offered again. No model, no second message.
        const waiting = this.receipts.get(run.runId);
        if (waiting && !waiting.asked) {
            if (!(await this.api.keepDelivered(run.runId, waiting.eventId, waiting.kept))) return;
            this.receipts.delete(run.runId);
            if (waiting.report) {
                const report = { ...waiting.report, attempt: run.attempt };
                if ((await this.api.report(run.runId, report)) === null) this.keepUnreported(run.runId, report);
            }
            return;
        }
        // Whether the run may still go on: asked before the model starts, before each of its calls and tools, and before it speaks. A blip
        // in the asking says nothing, so it is treated as "not now" and the run is left unreported for its lease to hand out again.
        const permit = async (paidBy?: 'universe'): Promise<boolean> => {
            try {
                return (await this.api.checkRun(run.runId, run.attempt, paidBy)).ok;
            } catch {
                return false;
            }
        };
        if (!(await permit())) return;
        const reminder = run.itemReminder ? itemReminder(run) : null;
        // A missing checkpoint is retried, never mistaken for an ordinary model run.
        if (run.itemReminder && !reminder) return;
        const outcome: TaskOutcome = reminder ? { kind: 'result', result: reminder } : await this.model.run(run, permit);
        if (outcome.kind === 'stopped' || outcome.kind === 'unsure') return;
        if (outcome.kind === 'failed') {
            await this.reportFailure(run, outcome.error);
            return;
        }
        const result = outcome.result;
        if (result.kind === 'cannot') {
            await this.reportFailure(run, result.reason);
            return;
        }
        if (result.kind === 'nothing_new') {
            const recorded = await this.api.report(run.runId, { attempt: run.attempt, state: 'done', outcome: 'quiet', result: (result.progress.statusLine ?? 'Nothing new').slice(0, RESULT_MAX), ...(Object.keys(result.progress).length > 0 ? { progress: result.progress } : {}), ...recordsOfReport(result.records) });
            if (recorded) await this.api.quietHolds?.completed(run);
            return;
        }
        // Something to say: nothing goes out for a run that was changed while the model worked (`permit`, asked in `prepareLine`)
        if (result.kind === 'ask') {
            await this.askPerson(run, result, permit);
            return;
        }
        const report: RunReport = {
            attempt: run.attempt,
            state: 'done',
            outcome: result.needsYou ? 'waiting' : 'spoke',
            result: result.message.slice(0, RESULT_MAX),
            ...(result.more ? { more: true } : {}),
            ...(Object.keys(result.progress).length > 0 ? { progress: result.progress } : {}),
            ...recordsOfReport(result.records),
        };
        // Kept with where the message went, so a run handed out again after a restart is reported as this, not as a plain "said". What the message carried
        // (its things, by id) is TOLD from the moment it was delivered: Orbit keeps that with the delivery, whatever the run does afterwards
        const chat: { earlier?: EarlierWords } = {};
        const said = await this.say(run, result.message, transactionIdOfRun(run.runId), permit, true, { outcome: report.outcome, result: report.result, progress: report.progress, ...(report.raised?.length ? { raised: report.raised } : {}), ...(report.held?.length ? { held: report.held } : {}), ...(report.complete ? { complete: true } : {}), ...(report.more ? { more: true } : {}) }, result.names, chat);
        const whole = chat.earlier ? inChatReport(report, chat.earlier, run.kind) : report;
        if (said === 'left') {
            // What the run meant to report goes with the receipt: it is reported when Orbit has the delivery
            const pending = this.receipts.get(run.runId);
            if (pending) pending.report = whole;
            return;
        }
        if (said === 'failed') return;
        // It is already said: when Orbit did not take the report, it is kept to be reported whole when the run is handed out again
        if ((await this.api.report(run.runId, whole)) === null) this.keepUnreported(run.runId, whole);
    }

    /**
     * A goal that cannot tell if it reached its outcome, or whose date passed. Reported first: Orbit says whether this run is the one that
     * asks (one question is open at a time, and after "keep going" only a found outcome asks again), and only then is it said, so a goal never asks twice.
     * Confirmed to Orbit only after it went out; one that did not is asked for again by the next run that asks the same thing.
     */
    private async askPerson(run: DueRun, result: Extract<TaskResult, { kind: 'ask' }>, may: () => Promise<boolean>): Promise<void> {
        // The summary line is taken BEFORE Orbit is asked: once Orbit has granted the question nothing waits on the shared store between that grant
        // and the send (a worker stopped in that wait would leave a granted question unsent). Taken for a question that is not granted, it is given
        // back at once; its transaction id still counts as tried, so a later ask of this run goes out without a line (the safe side).
        const ready = await this.prepareLine(run, transactionIdOfAsk(run.runId), may);
        if (!ready) return;
        const { fold } = ready;
        let answer: Awaited<ReturnType<typeof this.api.report>>;
        try {
            answer = await this.api.report(run.runId, {
                attempt: run.attempt,
                state: 'done',
                outcome: 'waiting',
                result: result.message.slice(0, RESULT_MAX),
                ask: result.ask,
                ...(result.askAgain ? { askAgain: true } : {}),
                ...(Object.keys(result.progress).length > 0 ? { progress: result.progress } : {}),
                ...recordsOfReport(result.records),
            });
        } catch (error) {
            await fold?.finish(false);
            throw error;
        }
        // Orbit did not take it (the run is handed out again), or it says this run does not ask: nothing is said
        if (!answer?.askPerson || !run.matrixUserId) {
            this.settle(fold, false);
            if (answer) await this.api.quietHolds?.completed(run);
            return;
        }
        // Said straight, not through say(): the run is already reported, and a question nobody could be asked is not a failure of the run
        const question = (fold?.line ?? '') + askedText(result.message);
        const check = checkMessage(run, result.records?.raised, result.names);
        let spoke: SpokeAnswer;
        try {
            spoke = check
                ? await this.speaker.say(run.brickId, run.matrixUserId, question, transactionIdOfAsk(run.runId), { check })
                : await this.speaker.say(run.brickId, run.matrixUserId, question, transactionIdOfAsk(run.runId));
        } catch (error) {
            this.settleLater(this.api.quietHolds?.completed(run));
            await fold?.finish(false);
            throw error;
        }
        this.settle(fold, 'eventId' in spoke && !spoke.earlier);
        // Reported and (when it went out) sent: only now is the item's own notice cleared, off the path between Orbit's grant and the send
        this.settleLater(this.api.quietHolds?.completed(run));
        if (!('eventId' in spoke)) {
            this.log.warn(`[BrickRunner] Could not ask the person of run ${run.runId} just now (${spoke.reason}); the next check that asks will ask`);
            return;
        }
        if (check) {
            const kept: KeptReport = { outcome: 'waiting', result: result.message.slice(0, RESULT_MAX), ...recordsOfReport(result.records) };
            // Written down before Orbit is asked: the question is out and the run is reported, so only the receipt is left to settle
            this.keepReceipt(run.runId, { eventId: spoke.eventId, kept, asked: true });
            if (!(await this.api.keepDelivered(run.runId, spoke.eventId, kept))) {
                // It is offered again each round, without asking a second time, and it counts as asked only once Orbit has the event
                this.log.warn(`[BrickRunner] Orbit did not keep where the goal question of run ${run.runId} went; it is offered again`);
                return;
            }
            this.receipts.delete(run.runId);
        }
        if (!(await this.api.keepAsked?.(run.runId))) this.log.warn(`[BrickRunner] Orbit did not keep that the goal of run ${run.runId} asked; it is asked again by the next check that asks`);
    }

    /**
     * Settles a summary line in the shared store without holding up what Orbit is told after the message went out: the settlement is started now and waited for
     * at the end of the round (`settled`). It never throws; a change the store does not take is kept by it and made with its next update of the chat.
     */
    private settle(fold: { finish(sent: boolean): Promise<unknown> } | undefined, sent: boolean): void {
        this.settleLater(fold?.finish(sent));
    }

    /** Waited for at the end of the round with the rest of the settlements; never throws. */
    private settleLater(pending: Promise<unknown> | undefined): void {
        if (!pending) return;
        const tracked = pending.then(
            () => undefined,
            () => undefined
        );
        this.settling.add(tracked);
        void tracked.then(() => this.settling.delete(tracked));
    }

    /** Waits for the summary lines that are being settled. */
    private async settled(): Promise<void> {
        while (this.settling.size > 0) await Promise.all([...this.settling]);
    }

    private keepReceipt(runId: string, receipt: PendingReceipt): void {
        // Kept again (a retry, a report added): it keeps the time it was first kept, so the 24 hours never start over
        receipt.since ??= this.receipts.get(runId)?.since ?? Date.now();
        this.receipts.delete(runId);
        this.receipts.set(runId, receipt);
        if (this.receipts.size > UNREPORTED_MAX) this.receipts.delete(this.receipts.keys().next().value!);
    }

    /**
     * The receipts of goal questions that were asked and reported already: nothing hands those runs out again, so each round offers a few of them
     * (RECEIPTS_PER_TICK, the ones that waited longest first). Without the receipt the question never counts as asked.
     */
    private async retryReceipts(): Promise<void> {
        const due = [...this.receipts].filter(([, receipt]) => receipt.asked).slice(0, RECEIPTS_PER_TICK);
        for (const [runId, receipt] of due) {
            if (this.stopped) break;
            if (Date.now() - (receipt.since ?? 0) > RECEIPT_HOURS * 3_600_000) {
                this.log.warn(`[BrickRunner] Orbit never kept where the goal question of run ${runId} went in ${RECEIPT_HOURS} hours; it is let go`);
                this.receipts.delete(runId);
                continue;
            }
            try {
                if (!receipt.receiptKept) receipt.receiptKept = await this.api.keepDelivered(runId, receipt.eventId, receipt.kept);
                if (!receipt.receiptKept) {
                    // Still not kept: to the back of the line, so the ones behind it get their turn
                    this.keepReceipt(runId, receipt);
                    continue;
                }
                if (!(await this.api.keepAsked?.(runId))) this.log.warn(`[BrickRunner] Orbit did not keep that the goal of run ${runId} asked; it is asked again by the next check that asks`);
                this.receipts.delete(runId);
            } catch (error) {
                this.log.warn(`[BrickRunner] Could not keep where the goal question of run ${runId} went:`, error instanceof Error ? error.message : error);
            }
        }
    }

    private keepUnreported(runId: string, report: RunReport): void {
        this.unreported.delete(runId);
        this.unreported.set(runId, report);
        if (this.unreported.size > UNREPORTED_MAX) this.unreported.delete(this.unreported.keys().next().value!);
    }

    /** A run that did not work: reported at once, and told to the person once when Orbit says so (it keeps the count). */
    private async reportFailure(run: DueRun, error: string): Promise<void> {
        const answer = await this.api.report(run.runId, { attempt: run.attempt, state: 'failed', error: error.slice(0, ERROR_MAX) });
        if (!answer?.tellPerson || !run.matrixUserId) return;
        const spoke = await this.speaker.say(run.brickId, run.matrixUserId, failedText(run, error), transactionIdOfTold(run.runId));
        // Kept as told only after it went out: a tell that did not is asked for again with the next failure
        if ('eventId' in spoke) await this.api.keepTold(run.runId);
    }

    /**
     * A run Orbit gave up on with no report: said once to its person, in the same words and with the same transaction id as a failure
     * the report asked to tell, and confirmed to Orbit only after it went out (Orbit hands it out again after its retry time until then).
     * One that can never be said (no chat, or the chat refuses) is confirmed with a line in the log; one that only could not be said just now is left.
     */
    private async sayFailed(notice: FailedNotice): Promise<void> {
        if (!notice.matrixUserId) {
            this.log.warn(`[BrickRunner] Run ${notice.runId} failed but its person has no chat to be told in; kept as told`);
            await this.api.keepTold(notice.runId);
            return;
        }
        const spoke = await this.speaker.say(notice.brickId, notice.matrixUserId, failedText(notice, notice.error), transactionIdOfTold(notice.runId));
        if ('eventId' in spoke) {
            await this.api.keepTold(notice.runId);
        } else if (spoke.reason !== 'unsure') {
            this.log.warn(`[BrickRunner] Run ${notice.runId} failed and its person cannot be told in chat (${spoke.reason}); kept as told`);
            await this.api.keepTold(notice.runId);
        }
    }

    // --- what waits for usage ---------------------------------------------------------------------------------------------------------------

    /**
     * Said once for each wait; confirmed to Orbit only after it went out, so a lost answer is handed out again and a confirmed one never is.
     * One that can never be said (no chat to say it in, or the chat refuses) is confirmed as told with a line in the log, so it does not come
     * back for the whole wait; one that only could not be said just now (`unsure`) is left to be handed out again.
     */
    private async sayHeld(notice: HeldNotice): Promise<void> {
        if (!notice.matrixUserId) {
            this.log.warn(`[BrickRunner] ${notice.itemId} waits for usage but its person has no chat to be told in; kept as told`);
            await this.api.keepHeldTold(notice.itemId, notice.waitId);
            return;
        }
        const spoke = await this.speaker.say(notice.brickId, notice.matrixUserId, heldText(notice), transactionIdOfHeld(notice.itemId, notice.waitId));
        if ('eventId' in spoke) {
            await this.api.keepHeldTold(notice.itemId, notice.waitId);
        } else if (spoke.reason !== 'unsure') {
            this.log.warn(`[BrickRunner] ${notice.itemId} waits for usage and cannot be told in chat (${spoke.reason}); kept as told`);
            await this.api.keepHeldTold(notice.itemId, notice.waitId);
        }
    }
}
