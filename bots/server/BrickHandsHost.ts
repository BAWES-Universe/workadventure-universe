/**
 * Where the Brick's own work on its computer lives on the bot server: one loop (ai/hands/BrickHands) for each chat of each Brick,
 * which outlives the reply that started it. The computer's job is made only when the first step needs the computer. The host keeps
 * the job's lease, watches what the person presses in the bar, finishes the job once the work has rested, and after a restart takes
 * up the jobs that were left and answers in the chat each was asked in.
 */
import { BrickHands, STOPPED, WORDS, type Attachment, type BrickHandsOptions } from '../ai/hands/BrickHands';
import { OrbitComputer, OrbitRecord, readRecord, type HandsOrbit, type OrbitJob, type OrbitJobRef } from '../ai/hands/orbit';
import {
    MemoryRecord,
    StepRefused,
    type ComputerMark,
    type ComputerStep,
    type EndedWhy,
    type HandsChat,
    type HandsModel,
    type HandsRecord,
    type RecordEntry,
    type StepAction,
    type StepComputer,
    type Turn,
} from '../ai/hands/types';
import type { AdminApiService } from './AdminApiService';
import type { HandsJobRef } from '../ai/hands/books';
import type { ComputerWords, ComputerWordsKey } from '../ai/hands/computerLine';

export interface HandsWhere {
    botId: string;
    /** The person, and the direct chat the work is asked and answered in. */
    matrixUserId: string;
    room: string;
    /** The person's Universe id, as a message carries it. A job taken up after a restart already has its owner. */
    userId?: string;
    isGuest?: boolean;
}

/** The Brick as it is in one chat: its own model, instructions and way of speaking there. */
export interface HandsBrick {
    model: HandsModel;
    extra?: BrickHandsOptions['extra'];
    refresh?: BrickHandsOptions['refresh'];
    chat: HandsChat;
    instructions?: string;
    words?: BrickHandsOptions['words'];
    scripts?: BrickHandsOptions['scripts'];
    history?: readonly Turn[];
    refetch?: BrickHandsOptions['refetch'];
}

export interface HandsJobRow {
    jobId: string;
    botId: string;
    asked?: { matrixUserId: string | null; userId?: string | null; isGuest?: boolean; room: string | null; ownerEpoch: number };
}

export interface HostOrbit extends HandsOrbit {
    startHandsJob(where: HandsWhere, title: string): Promise<{ ok: true; jobId: string } | { ok: false; reason: string }>;
    /** A job that never got its turn is taken out of the line. */
    cancelHandsJob(where: HandsWhere, jobId: string): Promise<void>;
    /** The person was told how a job ended: Orbit does not tell them again. */
    handsEndingTold(jobId: string, kind: ToldEnding): Promise<void>;
    computerJobAction(botId: string, jobId: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
    handsRunningJobs(): Promise<HandsJobRow[]>;
}

/** The host's Orbit, from the bot server's client of it. */
export function handsOrbitFor(
    admin: Pick<
        AdminApiService,
        'computerHands' | 'getComputerJob' | 'computerJobAction' | 'computerRunningJobs' | 'startComputerJob' | 'controlComputerJobs' | 'keepComputerReportTold'
    >,
): HostOrbit {
    return {
        computerHands: (jobId, route, send) => admin.computerHands(jobId, route, send),
        getComputerJob: (botId, jobId) => admin.getComputerJob(botId, jobId),
        computerJobAction: (botId, jobId, body) => admin.computerJobAction(botId, jobId, body),
        handsRunningJobs: () => admin.computerRunningJobs(true),
        startHandsJob: async ({ botId, userId, isGuest, room }, title) => {
            if (!userId) return { ok: false, reason: 'no_person' };
            const started = await admin.startComputerJob(botId, userId, {
                title,
                origin: { kind: 'dm', ref: room },
                ...(typeof isGuest === 'boolean' ? { isGuest } : {}),
            });
            return started.ok ? { ok: true, jobId: started.job.id } : { ok: false, reason: (started as { reason: string }).reason };
        },
        cancelHandsJob: async ({ botId, userId }, jobId) => {
            if (userId) await admin.controlComputerJobs(botId, userId, { action: 'cancel', jobId });
        },
        handsEndingTold: async (jobId, kind) => void (await admin.keepComputerReportTold({ jobId, kind, seq: null })),
    };
}

export interface HostDeps {
    orbit: HostOrbit;
    /** Null: this Brick, person or chat cannot be served here (any more). */
    brick(where: HandsWhere, job: () => HandsJobRef | undefined): Promise<HandsBrick | null>;
    /** This server's name on the jobs it claims. */
    run: string;
    timing?: { watchMs?: number; beatMs?: number; restMs?: number; idleMs?: number; retryMs?: number };
    log?: Pick<Console, 'warn'>;
}

const TITLE_MOST = 120;

/** How a job that ended without the person's own Stop is said, in the words the product has for each cause; null says nothing, as today. */
export const ENDINGS = {
    allowance: {
        said: "My computer time for this month ran out partway through this. What I'd done is saved. To go on, tap Ask for more in Usage, then ask me to carry on.",
        told: 'Their month of computer time ran out, so Universe ended the work on your computer. They did not press Stop.',
    },
    rule: {
        said: 'I stopped because of a spending limit you set. My computer kept what I had ready.',
        told: 'A spending limit they set ended the work on your computer. They did not press Stop.',
    },
    unanswered: {
        said: "I stopped waiting for you. I waited at a step that needed you and nobody came, so my computer went to rest. Everything is saved: tell me when you're ready and I'll pick it up from there.",
        told: 'Nobody came to a step that needed them in time, so your computer went to rest. They did not press Stop.',
    },
    failed: {
        said: "I couldn't finish this. My computer kept what I had ready. Want me to try again?",
        told: 'The work on your computer was ended by a fault of the computer or of Universe, not by them.',
    },
    closed: {
        said: "That computer job was closed before I finished. What I'd done is saved.",
        told: 'The computer job was closed from outside before you finished. They did not press Stop.',
    },
    off: { said: null, told: 'The computer was turned off for this Brick, so the work on it ended. They did not press Stop.' },
    deleted: { said: null, told: 'The computer was deleted, so the work on it ended. They did not press Stop.' },
} satisfies Record<string, EndedWhy>;

type Cause = 'person' | keyof typeof ENDINGS;

/** The sentences the loop and this server say by themselves, by their English, so each goes out with its name for the game to word. */
const FIXED = new Map<string, ComputerWordsKey>([
    [WORDS.stopped, 'stopped'],
    [WORDS.modelFailed, 'modelFailed'],
    [WORDS.stepLimit, 'stepLimit'],
    [WORDS.recordFull, 'recordFull'],
    [WORDS.broke, 'broke'],
    [ENDINGS.allowance.said, 'endedAllowance'],
    [ENDINGS.rule.said, 'endedRule'],
    [ENDINGS.unanswered.said, 'endedUnanswered'],
    [ENDINGS.failed.said, 'endedFailed'],
    [ENDINGS.closed.said, 'endedClosed'],
]);

/** What a message of the loop's is, when it is one of those sentences; `notMeasured` ends words the model wrote. */
export function fixedWords(text: string): ComputerWords | undefined {
    const words = FIXED.get(text) ?? (text.endsWith(WORDS.notMeasured) ? 'notMeasured' : undefined);
    return words && { words };
}

/** The endings Orbit would otherwise tell them itself, by the name it has for each. */
const TOLD_AS = { allowance: 'month', rule: 'rule', unanswered: 'unanswered', failed: 'failed' } as const;
export type ToldEnding = (typeof TOLD_AS)[keyof typeof TOLD_AS];

/** A pause the person did not press. Orbit's own message tells them; the model is told the true cause. */
const PAUSES: Record<string, EndedWhy> = {
    allowance: { said: null, told: 'Their month of computer time is used up, so Universe paused the work. They did not press Pause.' },
    rule: { said: null, told: 'The work reached a spending limit they set, so Universe paused it. They did not press Pause.' },
};

/** Why there is no computer, for the model to pass on. */
const NO_JOB: Record<string, string> = {
    no_person: 'it is not known who is asking, so there is no computer for them',
    not_owner: 'only the owner of this Brick can have it work on a computer',
    off: 'the computer is turned off for this Brick',
    not_open: 'computers are not taking new work just now',
    broken_start: 'the computer could not be started',
    paused: 'they paused the computer work',
    not_set: 'no computer allowance is set up for them',
    allowance: 'their month of computer time (the allowance) is used up',
    rule: 'a spending limit they set does not allow it',
};

/** A job waiting its turn, by why. */
const WAITING: Record<string, string> = {
    turn: 'your computer is finishing other work first, so this has not started and will not start by itself: tell them to ask again a little later',
    busy: 'every computer is busy just now, so this has not started and will not start by itself: tell them to ask again a little later',
    pool: 'every computer is busy just now, so this has not started and will not start by itself: tell them to ask again a little later',
};

const GONE = ['over', 'superseded', 'not_running', 'not_found'];
const ended = (status: string): boolean => status === 'done' || status === 'failed' || status === 'stopped';

function causeOf(job: OrbitJob): Cause {
    const by = job.endedBy;
    if (by === 'allowance' || by === 'rule' || by === 'unanswered' || by === 'off' || by === 'deleted') return by;
    if (by === 'error' || by === 'pool' || job.status === 'failed') return 'failed';
    return job.status === 'done' ? 'closed' : 'person';
}

/**
 * The record before there is a job, and Orbit's once there is one: the loop writes to it either way, and reads everything it wrote.
 * A new job gets only what is still open (since the last rest), so one job's record never carries a whole day.
 */
class LaterRecord implements HandsRecord {
    private inner: MemoryRecord | OrbitRecord;
    readonly entries: RecordEntry[];

    constructor(restored?: OrbitRecord) {
        this.inner = restored ?? new MemoryRecord();
        this.entries = [...this.inner.entries];
    }

    add(kind: string, data: Record<string, unknown>): number {
        const n = this.inner.add(kind, data);
        this.entries.push(this.inner.entries.at(-1)!);
        return n;
    }

    private get used(): number {
        return this.entries.at(-1)?.n ?? 0;
    }

    /** The job is over or given back: what comes next is written here, for the loop and for the job that comes next. */
    detach(): void {
        if (this.inner instanceof OrbitRecord) this.inner = new MemoryRecord(this.used);
    }

    /** What is still open goes to the new job, under the same numbers. */
    adopt(record: OrbitRecord): void {
        const rested = this.entries.map((entry) => entry.kind).lastIndexOf('rest');
        const read = Number(this.entries[rested]?.upTo ?? 0);
        // And a message that was waiting when the work came to rest, which nobody has read
        const open = this.entries.filter((entry, at) => at > rested || (entry.kind === 'message' && entry.n > read));
        record.carry(open, this.used);
        this.inner = record;
    }

    flush(): Promise<void> {
        return this.inner instanceof OrbitRecord ? this.inner.flush() : Promise.resolve();
    }

    get behind(): boolean {
        return this.inner instanceof OrbitRecord && this.inner.behind;
    }

    get lost(): boolean {
        return this.inner instanceof OrbitRecord && this.inner.lost;
    }

    unwritten(n: number): boolean {
        return this.inner instanceof OrbitRecord && this.inner.unwritten(n);
    }

    get full(): boolean {
        return this.inner instanceof OrbitRecord && this.inner.full;
    }
}

interface Session {
    readonly key: string;
    readonly where: HandsWhere;
    readonly brick: BrickHands;
    readonly record: LaterRecord;
    readonly chat: HandsChat;
    /** The job asked for, claimed or not yet. */
    jobId?: string;
    job?: OrbitJobRef;
    computer?: OrbitComputer;
    claiming?: Promise<OrbitComputer>;
    /** The job is being closed: a step waits for that, and then makes a new one. */
    closing?: Promise<unknown>;
    /** What the job in Orbit was last seen as, so a press is passed on once. */
    pressed: 'go' | 'paused' | 'taken over';
    beat: number;
    title: string;
    idleSince: number;
    answerMs?: number;
    looking?: boolean;
    /** What the Brick last said it is doing, and what of that the job was told. */
    doing?: string;
    doingSent?: string;
    doingSteps?: number;
    /** The last "done" line shown. */
    doneId?: string;
    /** Whether the job's clock should stand still (a question, a wait that is ours), and what Universe was last told. */
    still: boolean;
    stillSaid: boolean;
    /** The wait standing now is the person's to end (a yes card). */
    asked?: boolean;
    /** The control generation the computer was handed to them at, while they are asked in. */
    handedAt?: number;
}

export class BrickHandsHost {
    private readonly sessions = new Map<string, Session>();
    private readonly opening = new Map<string, Promise<unknown>>();
    /** Jobs being taken up now, and jobs whose Brick cannot be served here, since when. */
    private readonly taking = new Set<string>();
    private readonly unserved = new Map<string, number>();
    /** Job endings Orbit has not taken yet: sent again until it does, and such a job is not taken up. */
    private readonly owed = new Map<string, () => Promise<unknown>>();
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly deps: HostDeps) {}

    private get log() {
        return this.deps.log ?? console;
    }

    private get timing() {
        const { restMs = 60_000, idleMs = 30 * 60_000, beatMs = 30_000 } = this.deps.timing ?? {};
        return { restMs, idleMs, beatMs };
    }

    private warn(what: string, error: unknown): void {
        this.log.warn(`[BrickHands] ${what}:`, error instanceof Error ? error.message : error);
    }

    /** The chat's work is a job in Universe. */
    hasJob(botId: string, room: string): boolean {
        return !!this.sessions.get(`${botId}:${room}`)?.job;
    }

    /** Resolves once what a chat's work has written down is in Universe, or Universe cannot be reached for now. */
    written(botId: string, room: string): Promise<void> {
        return this.sessions.get(`${botId}:${room}`)?.record.flush() ?? Promise.resolve();
    }

    /** A message in a chat. Messages of one chat are taken in the order they came. */
    say(where: HandsWhere, text: string, files: Attachment[] = [], ref?: string): Promise<boolean> {
        return this.inOrder(`${where.botId}:${where.room}`, async (key) => {
            const session = await this.live(key, where);
            if (!session) return false;
            session.title = text.trim().slice(0, TITLE_MOST) || session.title;
            session.idleSince = Date.now();
            session.brick.say(text, files, ref);
            return true;
        });
    }

    /** A line the Brick said to this person outside a chat's loop (a report): a loop already open reads it with what comes next. */
    told(botId: string, matrixUserId: string, words: string): void {
        const line = `[You told them: ${JSON.stringify(words)}]`;
        for (const session of this.sessions.values()) {
            if (session.where.botId !== botId || session.where.matrixUserId !== matrixUserId) continue;
            void this.hear(session.where, line, line, false);
        }
    }

    /** Word from the system for a chat's loop. `wake` false: only a loop that is there hears it, with what comes next. */
    hear(where: HandsWhere, text: string, kept: string, wake: boolean): Promise<boolean> {
        return this.inOrder(`${where.botId}:${where.room}`, async (key) => {
            const session = wake ? await this.live(key, where) : this.sessions.get(key);
            if (!session || session.brick.over) return false;
            session.idleSince = Date.now();
            session.brick.hear(text, kept, wake);
            return true;
        });
    }

    /** The chat's loop, or a new one for one that is over. Null when this Brick cannot be served here. */
    private async live(key: string, where: HandsWhere): Promise<Session | null> {
        const old = this.sessions.get(key);
        if (old && !old.brick.over) return old;
        const brick = await this.deps.brick(where, () => this.sessions.get(key)?.job);
        if (!brick) return null;
        // Taken only now that there is somewhere for them to go
        const unread = !old ? [] : old.brick.filled ? await this.retire(old) : old.brick.unread();
        const session = this.open(key, where, brick);
        for (const one of unread) session.brick.say(one.text, one.files);
        return session;
    }

    /** A record with no room left ends its job. What waits to be read is returned, for a loop with a new job. */
    private async retire(session: Session): Promise<{ text: string; files: Attachment[] }[]> {
        const job = session.job;
        if (job) {
            await session.record.flush().catch(() => undefined);
            await this.settle(job.jobId, () =>
                this.deps.orbit.computerJobAction(job.botId, job.jobId, { action: 'finish', epoch: job.epoch, outcome: 'done' }),
            );
        }
        const unread = session.brick.unread();
        this.drop(session);
        return unread;
    }

    private async settle(jobId: string, send: () => Promise<unknown>): Promise<void> {
        this.owed.set(jobId, send);
        try {
            const answer = (await send()) as { ok?: unknown; reason?: unknown; run?: unknown; job?: OrbitJob } | undefined;
            // Only Orbit's yes closes it, or its word that the job is over or another server's
            const gone = answer?.run === 'superseded' || GONE.includes(String(answer?.reason)) || (!!answer?.job && ended(answer.job.status));
            if (answer?.ok === false && !gone) return;
            this.owed.delete(jobId);
        } catch (error) {
            this.warn('Orbit did not take the end of a job yet', error);
        }
    }

    /** The chat's work going on now, and when it next comes to a stop. */
    working(botId: string, room: string): Promise<void> | null {
        const brick = this.sessions.get(`${botId}:${room}`)?.brick;
        return brick?.working ? brick.idle() : null;
    }

    /** Whether this chat has work under way (not only a job still held after its work came to rest). */
    underWay(botId: string, room: string): boolean {
        return !!this.sessions.get(`${botId}:${room}`)?.brick.underWay;
    }

    /** Whether this chat's messages are this host's: a loop is going, or has a computer job. */
    holds(botId: string, room: string): boolean {
        const session = this.sessions.get(`${botId}:${room}`);
        return !!session && !session.brick.over && (session.brick.working || !!session.jobId || !session.brick.resting);
    }

    start(everyMs = this.deps.timing?.watchMs ?? 3_000): void {
        if (this.timer) return;
        this.timer = setInterval(() => void this.tick(), everyMs);
        this.timer.unref?.();
    }

    /** A clean stop: each job is given back at once, unfinished, for the server that comes next. */
    async stop(): Promise<void> {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        await Promise.all(
            [...this.sessions.values()].map(async (session) => {
                session.brick.close();
                await session.record.flush().catch(() => undefined);
                if (session.job) await this.act(session.job, { action: 'release', epoch: session.job.epoch });
            }),
        );
        this.sessions.clear();
    }

    /** Looks at every job held here, each by itself, and takes up the ones nobody holds. Never throws. */
    async tick(): Promise<void> {
        const looks = [...this.sessions.values()].map(async (session) => {
            if (session.looking || session.closing) return;
            session.looking = true;
            try {
                await this.watch(session);
            } catch (error) {
                this.warn('Could not look at a job', error);
            } finally {
                session.looking = false;
            }
        });
        const again = [...this.owed].map(([jobId, send]) => this.settle(jobId, send));
        await Promise.all([...looks, ...again, this.takeUpLeft().catch((error: unknown) => this.warn('Could not look for jobs left behind', error))]);
    }

    private inOrder<T>(key: string, work: (key: string) => Promise<T>): Promise<T> {
        const next = (this.opening.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => work(key));
        this.opening.set(key, next);
        void next.finally(() => this.opening.get(key) === next && this.opening.delete(key)).catch(() => undefined);
        return next;
    }

    private open(key: string, where: HandsWhere, brick: HandsBrick, taken?: { job: OrbitJobRef; record: OrbitRecord; earlier: RecordEntry[] }): Session {
        const record = new LaterRecord(taken?.record);
        const computer: StepComputer = { step: (id, action, purpose) => this.step(session, id, action, purpose) };
        // While a person is asked for their yes the computer waits for them, and that time is not counted
        const approve = brick.chat.approve?.bind(brick.chat);
        const chat: HandsChat = {
            say: (text, files, id) => brick.chat.say(text, files, id),
            ...(brick.chat.answered ? { answered: (ref) => brick.chat.answered?.(ref, session.job?.jobId) } : {}),
            still: () => void this.clock(session, true),
            ...(brick.chat.mark ? { mark: brick.chat.mark.bind(brick.chat) } : {}),
            ...(approve
                ? {
                      approve: async (ask, signal) => {
                          // Theirs to end: the wait is said to them in Usage, which other rests of the computer are not
                          await this.clock(session, true, true);
                          try {
                              return await approve(ask, signal);
                          } finally {
                              // Not taken: it is told again at each look until Universe has it
                              await this.clock(session, false);
                          }
                      },
                  }
                : {}),
            // A step only the person can do: the job waits for them in Orbit, which shows that they are needed and counts none of it
            handOver: async (ask) => {
                const job = session.job;
                if (!job) return false;
                const answer = await this.act(job, {
                    action: 'handover',
                    waitingFor: ask.waitingFor,
                    ...(ask.what && ask.where ? { ready: { what: ask.what, where: ask.where } } : {}),
                    epoch: job.epoch,
                    generation: job.generation,
                });
                const handed = answer !== null && answer.ok !== false;
                if (handed) session.handedAt = job.generation;
                return handed;
            },
            takeBack: async () => {
                const job = session.job;
                if (!job) return true;
                const answer = await this.act(job, { action: 'wait', epoch: job.epoch, waiting: false });
                const taken = answer !== null && answer.ok !== false;
                if (taken) session.still = session.stillSaid = false;
                return taken;
            },
            doing: (words) => {
                session.doing = words;
            },
        };
        const hands = new BrickHands({
            ...brick,
            chat,
            record,
            computer,
            earlier: taken?.earlier,
            answerWithin: () => session.answerMs ?? 30 * 60_000,
            ...(taken ? { stepPrefix: `e${taken.job.epoch}-` } : {}),
            ...(this.deps.timing?.retryMs ? { timing: { retryMs: this.deps.timing.retryMs } } : {}),
        });
        const session: Session = {
            key,
            where,
            record,
            chat: brick.chat,
            brick: hands,
            pressed: 'go',
            still: false,
            stillSaid: false,
            beat: Date.now(),
            title: 'Working on your computer',
            idleSince: Date.now(),
            ...(taken ? { jobId: taken.job.jobId, job: taken.job, computer: new OrbitComputer(this.deps.orbit, taken.job) } : {}),
        };
        this.sessions.set(key, session);
        return session;
    }

    private async step(session: Session, id: string, action: StepAction, purpose?: string): Promise<ComputerStep> {
        await session.closing;
        // Nothing to end or look at on a computer the work does not have: no job is made for that
        if (!session.computer && !session.claiming && (action.kind === 'end' || action.kind === 'check')) throw new StepRefused('not_running');
        const computer = session.computer ?? (await (session.claiming ??= this.claimNew(session).finally(() => (session.claiming = undefined))));
        const job = session.job;
        // A step is use of the computer again
        if (job && (session.still || session.stillSaid) && action.kind !== 'end') await this.clock(session, false);
        if (job) this.sayDoing(session, job);
        try {
            return await computer.step(id, action, purpose);
        } catch (error) {
            // The job may have been ended by a button or by Universe before the next look: that is read now, so it is said
            if (error instanceof StepRefused && job && job === session.job && ['not_running', 'not_found', 'finish_pending'].includes(error.reason)) {
                const seen = await this.deps.orbit.getComputerJob(job.botId, job.jobId).catch(() => null);
                if (seen && job === session.job && ended(seen.status) && (seen.ownerEpoch ?? job.epoch) === job.epoch) this.over(session, seen);
            }
            throw error;
        }
    }

    /** Stops or starts the count of the job's time. What Universe did not take is told again at the next look. */
    private async clock(session: Session, still: boolean, asked = false): Promise<void> {
        // Kept with the wait, so a wait Universe did not take is told again as it was
        if (!still || asked) session.asked = asked;
        session.still = still;
        const job = session.job;
        if (!job || (session.stillSaid === still && !asked)) return;
        const answer = await this.act(job, { action: 'wait', epoch: job.epoch, waiting: still, ...(still && session.asked ? { asked: true } : {}) });
        if (answer !== null && answer.ok !== false && session.job === job) session.stillSaid = still;
    }

    /** The computer's card names what is being done: told once, when it changes. Never waited for. */
    private sayDoing(session: Session, job: OrbitJobRef): void {
        const label = session.doing;
        if (!label || label === session.doingSent) return;
        session.doingSent = label;
        session.doingSteps = (session.doingSteps ?? 0) + 1;
        void this.act(job, { action: 'progress', stepDone: session.doingSteps, label, epoch: job.epoch, generation: job.generation });
    }

    /** One line in the chat about the computer. A chat that would not take it loses the line, never the work. */
    private mark(session: Session, what: ComputerMark, jobId: string, id: string, steps?: number): void {
        void session.chat.mark?.(what, jobId, id, steps)?.catch((error: unknown) => this.warn('Could not show a line about the computer', error));
    }

    /** The job is made at the first step that needs the computer, and claimed. Waiting its turn reads as still starting. */
    private async claimNew(session: Session): Promise<OrbitComputer> {
        const { orbit } = this.deps;
        const { botId } = session.where;
        if (!session.jobId) {
            const started = await orbit.startHandsJob(session.where, session.title);
            if ('reason' in started) throw new StepRefused('no_machine', NO_JOB[started.reason] ?? `a computer job could not be made (${started.reason})`);
            session.jobId = started.jobId;
        }
        const jobId = session.jobId;
        const epoch = await this.claim(botId, jobId, 0);
        const seen = await orbit.getComputerJob(botId, jobId);
        if (epoch === null) {
            if (seen?.queuedFor === 'allowance') throw new StepRefused('no_machine', NO_JOB.allowance);
            throw new StepRefused('starting', WAITING[seen?.queuedFor ?? '']);
        }
        if (!seen) throw new StepRefused('not_found');
        if (seen.answerMinutes) session.answerMs = seen.answerMinutes * 60_000;
        const job: OrbitJobRef = { botId, jobId, epoch, generation: seen.generation ?? 0 };
        session.record.adopt(new OrbitRecord(orbit, job, [], this.deps.timing?.retryMs));
        session.job = job;
        session.doingSteps = seen.stepDone ?? session.doingSteps;
        // What started this work was counted before there was a job to put it on
        for (const ref of session.brick.answering) session.chat.answered?.(ref, job.jobId);
        // From here a restart takes the work up again, once the record with what was asked is in Universe
        void session.record.flush().then(() => (session.record.behind ? undefined : session.chat.kept?.(job.jobId)));
        session.beat = Date.now();
        session.computer = new OrbitComputer(orbit, job);
        return session.computer;
    }

    /** The epoch of the claim; null while somebody else holds the job or it waits its turn. */
    private async claim(botId: string, jobId: string, seen: number): Promise<number | null> {
        for (let at = seen, tries = 0; tries < 3; tries++) {
            const answer = await this.deps.orbit.computerJobAction(botId, jobId, { action: 'claim', run: this.deps.run, seen: at });
            if (answer.ok === true && typeof answer.epoch === 'number') return answer.epoch;
            if (typeof answer.ownerEpoch !== 'number' || answer.ownerEpoch === at) return null;
            at = answer.ownerEpoch;
        }
        return null;
    }

    private async act(job: OrbitJobRef, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
        try {
            return await this.deps.orbit.computerJobAction(job.botId, job.jobId, body);
        } catch (error) {
            this.warn(`Orbit did not take "${String(body.action)}"`, error);
            return null;
        }
    }

    private drop(session: Session): void {
        session.brick.close();
        if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    }

    /** The work goes on without its job: the loop and what it knows stay, and its next step on a computer makes a new one. */
    private detach(session: Session): void {
        session.record.detach();
        session.brick.renew();
        session.jobId = undefined;
        session.job = undefined;
        session.computer = undefined;
        session.answerMs = undefined;
        session.doingSent = undefined;
        session.doingSteps = undefined;
        session.still = session.stillSaid = false;
        session.handedAt = undefined;
        session.pressed = 'go';
    }

    /** Orbit says the job is over, and this server did not end it: it is said, with the true cause. */
    private over(session: Session, seen: OrbitJob): void {
        const { brick } = session;
        const jobId = session.job!.jobId;
        const cause = causeOf(seen);
        const why = cause === 'person' ? undefined : ENDINGS[cause];
        const gone = brick.over;
        const last = session.record.entries.at(-1)?.kind;
        const busy = gone ? last !== 'rest' && last !== 'stopped' : !brick.resting;
        this.detach(session);
        if (!busy) return;
        if (cause === 'person') this.mark(session, 'stopped', jobId, `hands-mark:${jobId}:stopped`);
        if (!gone) brick.stop('stopped', why);
        else if (why?.said !== null) void Promise.resolve(session.chat.say(why?.said ?? STOPPED, [], `end-${jobId}`)).catch(() => undefined);
        const told = TOLD_AS[cause as keyof typeof TOLD_AS];
        if (told) void this.deps.orbit.handsEndingTold(jobId, told).catch((error: unknown) => this.warn('Could not keep that an ending was told', error));
    }

    /**
     * Work on the computer has come to rest, and its words are in the chat: said once for each stretch of work, as done only when
     * the Brick itself called it done. Never after a Stop.
     */
    private markDone(session: Session, job: OrbitJobRef): void {
        const entries = session.record.entries;
        const at = (match: (entry: RecordEntry) => boolean) => {
            for (let i = entries.length - 1; i >= 0; i--) if (match(entries[i])) return entries[i].n;
            return -1;
        };
        const worked = at((e) => e.kind === 'step');
        if (worked < 0 || at((e) => e.kind === 'stopped' || (e.kind === 'control' && e.how === 'stopped')) > worked) return;
        const id = `hands-mark:${job.jobId}:done:${worked}`;
        if (session.doneId === id) return;
        session.doneId = id;
        const finished = at((e) => e.kind === 'finished') > Math.max(worked, at((e) => e.kind === 'step_limit'));
        // Work that goes on after this line says its words afresh, so the card comes back
        session.doing = session.doingSent = undefined;
        this.mark(session, finished ? 'done' : 'ran', job.jobId, id, session.doingSteps ?? 0);
    }

    /** The computer is given back. The job stays held if Orbit will not take that, and it is tried again. */
    private close(session: Session, job: OrbitJobRef, body: Record<string, unknown>): Promise<boolean> {
        const closing = (async () => {
            await session.record.flush().catch(() => undefined);
            const answer = await this.act(job, { action: 'finish', epoch: job.epoch, ...body });
            if (!answer || answer.ok === false) return false;
            if (session.job === job) this.detach(session);
            return true;
        })().finally(() => (session.closing = undefined));
        session.closing = closing;
        return closing;
    }

    private async watch(session: Session): Promise<void> {
        const { brick, job } = session;
        const now = Date.now();
        const { restMs, idleMs, beatMs } = this.timing;
        if (brick.working) session.idleSince = now;
        if (brick.over && brick.filled)
            return this.inOrder(session.key, async (key) => {
                if (this.sessions.get(key) !== session) return;
                const unread = await this.retire(session);
                const next = unread.length > 0 ? await this.live(key, session.where) : null;
                for (const one of unread) next?.brick.say(one.text, one.files);
            });
        if (!job) {
            if (brick.over) return this.drop(session);
            if (brick.working || session.claiming) return;
            // A job that never got its turn and that nobody waits on any more
            if (session.jobId && (brick.resting || brick.stalled) && now - session.idleSince >= restMs) {
                const jobId = session.jobId;
                session.jobId = undefined;
                await this.settle(jobId, () => this.deps.orbit.cancelHandsJob(session.where, jobId));
            } else if (!session.jobId && brick.resting && now - session.idleSince >= idleMs) this.drop(session);
            return;
        }
        const seen: OrbitJob | null = await this.deps.orbit.getComputerJob(job.botId, job.jobId);
        if (session.job !== job) return;
        // Another server has it now
        if (!seen || (seen.ownerEpoch ?? job.epoch) !== job.epoch) return this.drop(session);
        if (ended(seen.status)) {
            const gone = brick.over;
            this.over(session, seen);
            if (gone) this.drop(session);
            return;
        }
        if (brick.over) return this.drop(session);
        // Waiting because the Brick asked them in is not a press of theirs: nothing is stopped until they take the screen
        const asked = seen.status === 'waiting' && seen.control === 'brick' && (brick.waitingForThem || brick.stillTheirs);
        const pressed = seen.control === 'person' || (seen.status === 'waiting' && !asked) ? 'taken over' : seen.status === 'queued' ? 'paused' : 'go';
        // Asked in, they took the screen and handed it back between two looks: only the control generation tells
        const missed = brick.waitingForThem && session.pressed === 'go' && seen.status === 'running' && seen.control === 'brick';
        if (missed && session.handedAt !== undefined && (seen.generation ?? 0) > session.handedAt) {
            session.handedAt = undefined;
            job.generation = seen.generation ?? job.generation;
            const change = `hands-mark:${job.jobId}:${job.generation}`;
            this.mark(session, 'took over', job.jobId, `${change}:took`);
            this.mark(session, 'handed back', job.jobId, `${change}:back`);
            brick.handedBack();
        }
        if (pressed !== session.pressed) {
            const was = session.pressed;
            session.pressed = pressed;
            // Their take over starts a stretch of its own, which is counted
            session.still = session.stillSaid = false;
            session.handedAt = undefined;
            job.generation = seen.generation ?? job.generation;
            const change = `hands-mark:${job.jobId}:${job.generation}`;
            if (pressed === 'taken over') this.mark(session, 'took over', job.jobId, `${change}:took`);
            else if (was === 'taken over' && pressed === 'go') this.mark(session, 'handed back', job.jobId, `${change}:back`);
            if (pressed === 'go') brick.carryOn();
            else brick.stop(pressed, pressed === 'paused' ? PAUSES[seen.pausedWhy ?? ''] : undefined);
        }
        if (now - session.beat >= beatMs) {
            session.beat = now;
            const answer = await this.act(job, { action: 'beat', epoch: job.epoch });
            if (answer?.ok === false) return this.drop(session);
        }
        if (pressed !== 'go') return;
        // What Universe did not take about the count is told again
        if (seen.status === 'running' && session.still !== session.stillSaid) await this.clock(session, session.still);
        if (brick.working) return;
        // Nothing is being done: from the last words on, the time is not use of the computer
        if (seen.status === 'running' && (brick.resting || brick.stalled) && !brick.commandRunning) await this.clock(session, true);
        if (brick.resting) this.markDone(session, job);
        // Finished work ends its job, so the computer is backed up and can rest
        if (brick.resting && now - session.idleSince >= restMs) return void (await this.close(session, job, { outcome: 'done' }));
        // Work that nothing is doing keeps no computer: after as long as a job nobody answers, it is given back, and the loop remembers what is left
        if (brick.stalled && now - session.idleSince >= (session.answerMs ?? idleMs)) {
            // The loop has said what is wrong, unless the chat would not take it: then Universe's own word about the job is wanted
            const heard = !brick.unheard;
            if ((await this.close(session, job, { outcome: 'failed', why: 'The Brick could not go on with it.' })) && heard)
                await this.settle(job.jobId, () => this.deps.orbit.handsEndingTold(job.jobId, 'failed'));
        }
    }

    private async takeUpLeft(): Promise<void> {
        const held = new Set([...this.sessions.values()].map((session) => session.jobId));
        for (const row of await this.deps.orbit.handsRunningJobs()) {
            if (held.has(row.jobId) || this.taking.has(row.jobId) || this.owed.has(row.jobId)) continue;
            // On its own: a computer that is slow to wake holds up nobody else
            this.taking.add(row.jobId);
            void this.takeUp(row)
                .catch((error: unknown) => this.warn('Could not take up a job', error))
                .finally(() => this.taking.delete(row.jobId));
        }
    }

    private async takeUp(row: HandsJobRow): Promise<void> {
        const { matrixUserId, room, ownerEpoch } = row.asked ?? { matrixUserId: null, room: null, ownerEpoch: 0 };
        if (!matrixUserId || !room) return;
        const { userId, isGuest } = row.asked!;
        const where: HandsWhere = { botId: row.botId, matrixUserId, room, ...(userId ? { userId, isGuest: isGuest === true } : {}) };
        const opened = await this.inOrder(`${row.botId}:${room}`, async (key) => {
            if (this.sessions.has(key)) return null;
            const brick = await this.deps.brick(where, () => this.sessions.get(key)?.job);
            if (!brick) return this.giveUpOn(row, ownerEpoch);
            this.unserved.delete(row.jobId);
            const epoch = await this.claim(row.botId, row.jobId, ownerEpoch);
            if (epoch === null) return null;
            const seen = await this.deps.orbit.getComputerJob(row.botId, row.jobId);
            if (!seen) return null;
            const job: OrbitJobRef = { botId: row.botId, jobId: row.jobId, epoch, generation: seen.generation ?? 0 };
            const taken = await readRecord(this.deps.orbit, job);
            if (!taken) return null;
            const record = new OrbitRecord(this.deps.orbit, job, taken.entries, this.deps.timing?.retryMs);
            const session = this.open(key, where, brick, { job, record, earlier: taken.earlier });
            if (seen.answerMinutes) session.answerMs = seen.answerMinutes * 60_000;
            session.doingSteps = seen.stepDone ?? undefined;
            const now = seen.control !== 'brick' ? ('taken over' as const) : seen.status === 'waiting' ? ('asked' as const) : ('go' as const);
            if (now === 'asked') session.handedAt = job.generation;
            // A question the last server had open went with it: the count goes on from here
            session.stillSaid = now === 'go';
            if (now === 'go') await this.clock(session, false);
            return { session, steps: taken.steps, now };
        });
        if (opened) await opened.session.brick.takeUp(opened.steps, opened.now);
    }

    /** A job whose Brick cannot be served here (deleted, moved) is ended once that has lasted: its computer is not left on. */
    private async giveUpOn(row: HandsJobRow, ownerEpoch: number): Promise<null> {
        const since = this.unserved.get(row.jobId) ?? Date.now();
        this.unserved.set(row.jobId, since);
        if (Date.now() - since < this.timing.idleMs) return null;
        const epoch = await this.claim(row.botId, row.jobId, ownerEpoch);
        if (epoch !== null) await this.act({ botId: row.botId, jobId: row.jobId, epoch, generation: 0 }, { action: 'finish', epoch, outcome: 'failed' });
        this.unserved.delete(row.jobId);
        return null;
    }
}
