/**
 * Where the Brick's own work on its computer lives on the bot server: one loop (ai/hands/BrickHands) for each chat of each Brick,
 * which outlives the reply that started it. The computer's job is made only when the first step needs the computer. The host keeps
 * the job's lease, watches what the person presses in the bar, finishes the job once the work has rested, and after a restart takes
 * up the jobs that were left and answers in the chat each was asked in.
 */
import { BrickHands, type Attachment, type BrickHandsOptions } from '../ai/hands/BrickHands';
import { OrbitComputer, OrbitRecord, readRecord, type HandsOrbit, type OrbitJob, type OrbitJobRef } from '../ai/hands/orbit';
import {
    MemoryRecord,
    StepRefused,
    type ComputerStep,
    type HandsChat,
    type HandsModel,
    type HandsRecord,
    type RecordEntry,
    type StepAction,
    type StepComputer,
    type Turn,
} from '../ai/hands/types';
import type { AdminApiService } from './AdminApiService';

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
    asked?: { matrixUserId: string | null; room: string | null; ownerEpoch: number };
}

export interface HostOrbit extends HandsOrbit {
    startHandsJob(where: HandsWhere, title: string): Promise<{ ok: true; jobId: string } | { ok: false; reason: string }>;
    computerJobAction(botId: string, jobId: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
    handsRunningJobs(): Promise<HandsJobRow[]>;
}

/** The host's Orbit, from the bot server's client of it. */
export function handsOrbitFor(
    admin: Pick<AdminApiService, 'computerHands' | 'getComputerJob' | 'computerJobAction' | 'computerRunningJobs' | 'startComputerJob'>,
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
                hands: true,
                origin: { kind: 'dm', ref: room },
                ...(typeof isGuest === 'boolean' ? { isGuest } : {}),
            });
            return started.ok ? { ok: true, jobId: started.job.id } : { ok: false, reason: started.reason };
        },
    };
}

export interface HostDeps {
    orbit: HostOrbit;
    /** Null: this Brick, person or chat cannot be served here (any more). */
    brick(where: HandsWhere): Promise<HandsBrick | null>;
    /** This server's name on the jobs it claims. */
    run: string;
    timing?: { watchMs?: number; beatMs?: number; restMs?: number; idleMs?: number; retryMs?: number };
    log?: Pick<Console, 'warn'>;
}

const TITLE_MOST = 120;

/** The record before there is a job, and Orbit's once there is one: the loop writes to it either way. */
class LaterRecord implements HandsRecord {
    private inner: MemoryRecord | OrbitRecord = new MemoryRecord();

    constructor(restored?: OrbitRecord) {
        if (restored) this.inner = restored;
    }

    get entries(): readonly RecordEntry[] {
        return this.inner.entries;
    }

    add(kind: string, data: Record<string, unknown>): number {
        return this.inner.add(kind, data);
    }

    /** What was written before the job existed goes to it, under the same numbers. */
    adopt(record: OrbitRecord): void {
        for (const { n: _n, at: _at, kind, ...data } of this.inner.entries) record.add(kind, data);
        this.inner = record;
    }

    flush(): Promise<void> {
        return this.inner instanceof OrbitRecord ? this.inner.flush() : Promise.resolve();
    }

    get lost(): boolean {
        return this.inner instanceof OrbitRecord && this.inner.lost;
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
    /** The job asked for, claimed or not yet. */
    jobId?: string;
    job?: OrbitJobRef;
    computer?: OrbitComputer;
    claiming?: Promise<OrbitComputer>;
    /** What the job in Orbit was last seen as, so a press is passed on once. */
    pressed: 'go' | 'paused' | 'taken over' | 'stopped';
    beat: number;
    title: string;
    idleSince: number;
    answerMs?: number;
    ending?: boolean;
}

export class BrickHandsHost {
    private readonly sessions = new Map<string, Session>();
    private readonly opening = new Map<string, Promise<unknown>>();
    private timer: ReturnType<typeof setInterval> | undefined;
    private watching = false;

    constructor(private readonly deps: HostDeps) {}

    private get log() {
        return this.deps.log ?? console;
    }

    /** A message in a chat. Messages of one chat are taken in the order they came. */
    say(where: HandsWhere, text: string, files: Attachment[] = []): Promise<boolean> {
        return this.inOrder(`${where.botId}:${where.room}`, async (key) => {
            let session = this.sessions.get(key);
            const unread = session?.brick.over || session?.ending ? session.brick.unread() : [];
            if (!session || session.brick.over || session.ending) {
                const brick = await this.deps.brick(where);
                if (!brick) return false;
                session = this.open(key, where, brick);
            }
            session.title = text.trim().slice(0, TITLE_MOST) || session.title;
            session.idleSince = Date.now();
            for (const one of unread) session.brick.say(one.text, one.files);
            session.brick.say(text, files);
            return true;
        });
    }

    /** Whether this chat's messages are this host's: a loop is going, or has a computer job. */
    holds(botId: string, room: string): boolean {
        const session = this.sessions.get(`${botId}:${room}`);
        return !!session && !session.brick.over;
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
                if (session.job) await this.act(session, { action: 'release', epoch: session.job.epoch });
            }),
        );
        this.sessions.clear();
    }

    /** Looks at every job held here, and takes up the ones nobody holds. Never throws. */
    async tick(): Promise<void> {
        if (this.watching) return;
        this.watching = true;
        try {
            for (const session of [...this.sessions.values()]) await this.watch(session);
            await this.takeUpLeft();
        } catch (error) {
            this.log.warn('[BrickHands] Could not look at the jobs:', error instanceof Error ? error.message : error);
        } finally {
            this.watching = false;
        }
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
        const hands = new BrickHands({
            ...brick,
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
            brick: hands,
            pressed: 'go',
            beat: Date.now(),
            title: 'Working on your computer',
            idleSince: Date.now(),
            ...(taken ? { jobId: taken.job.jobId, job: taken.job, computer: new OrbitComputer(this.deps.orbit, taken.job) } : {}),
        };
        this.sessions.set(key, session);
        return session;
    }

    private async step(session: Session, id: string, action: StepAction, purpose?: string): Promise<ComputerStep> {
        session.claiming ??= session.computer ? Promise.resolve(session.computer) : this.claimNew(session).finally(() => (session.claiming = undefined));
        const computer = session.computer ?? (await session.claiming);
        return computer.step(id, action, purpose);
    }

    /** The job is made at the first step that needs the computer, and claimed. Waiting its turn reads as still starting. */
    private async claimNew(session: Session): Promise<OrbitComputer> {
        const { orbit } = this.deps;
        const { botId } = session.where;
        if (!session.jobId) {
            const started = await orbit.startHandsJob(session.where, session.title);
            if (!started.ok) throw new StepRefused('no_machine');
            session.jobId = started.jobId;
        }
        const jobId = session.jobId;
        const epoch = await this.claim(botId, jobId, 0);
        if (epoch === null) throw new StepRefused('starting');
        const seen = await orbit.getComputerJob(botId, jobId);
        if (!seen) throw new StepRefused('not_found');
        if (seen.answerMinutes) session.answerMs = seen.answerMinutes * 60_000;
        const job: OrbitJobRef = { botId, jobId, epoch, generation: seen.generation ?? 0 };
        session.record.adopt(new OrbitRecord(orbit, job, [], this.deps.timing?.retryMs));
        session.job = job;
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

    private async act(session: Session, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
        const job = session.job!;
        try {
            return await this.deps.orbit.computerJobAction(job.botId, job.jobId, body);
        } catch (error) {
            this.log.warn(`[BrickHands] Orbit did not take "${String(body.action)}":`, error instanceof Error ? error.message : error);
            return null;
        }
    }

    private drop(session: Session): void {
        session.brick.close();
        if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    }

    private async watch(session: Session): Promise<void> {
        const { brick, job } = session;
        const now = Date.now();
        const { restMs = 60_000, idleMs = 30 * 60_000, beatMs = 30_000 } = this.deps.timing ?? {};
        if (brick.working) session.idleSince = now;
        if (brick.over) return this.drop(session);
        if (!job) {
            // Talk only: kept a while for what follows, then let go
            if (!brick.working && !session.jobId && now - session.idleSince >= idleMs) this.drop(session);
            return;
        }
        const seen: OrbitJob | null = await this.deps.orbit.getComputerJob(job.botId, job.jobId);
        if (!seen || seen.status === 'done' || seen.status === 'failed' || (seen.ownerEpoch ?? job.epoch) !== job.epoch) return this.drop(session);
        const pressed =
            seen.status === 'stopped'
                ? 'stopped'
                : seen.control === 'person' || seen.status === 'waiting'
                  ? 'taken over'
                  : seen.status === 'queued'
                    ? 'paused'
                    : 'go';
        if (pressed !== session.pressed) {
            session.pressed = pressed;
            job.generation = seen.generation ?? job.generation;
            if (pressed === 'go') brick.carryOn();
            else brick.stop(pressed);
        }
        if (pressed === 'stopped') {
            // The job is over in Orbit. The loop says so, and what comes next is a new job
            session.ending = true;
            await brick.idle();
            return this.drop(session);
        }
        if (now - session.beat >= beatMs) {
            session.beat = now;
            const answer = await this.act(session, { action: 'beat', epoch: job.epoch });
            if (answer?.ok === false) return this.drop(session);
        }
        // Finished work ends its job, so the computer is backed up and can rest
        const rested = !brick.working && session.record.entries.at(-1)?.kind === 'rest';
        if (rested && pressed === 'go' && now - session.idleSince >= restMs) {
            session.ending = true;
            const answer = await this.act(session, { action: 'finish', epoch: job.epoch, outcome: 'done' });
            if (answer && answer.ok !== false) this.drop(session);
            else session.ending = false;
        }
    }

    private async takeUpLeft(): Promise<void> {
        const held = new Set([...this.sessions.values()].map((session) => session.jobId));
        for (const row of await this.deps.orbit.handsRunningJobs()) {
            const { matrixUserId, room, ownerEpoch } = row.asked ?? { matrixUserId: null, room: null, ownerEpoch: 0 };
            if (held.has(row.jobId) || !matrixUserId || !room) continue;
            const where: HandsWhere = { botId: row.botId, matrixUserId, room };
            await this.inOrder(`${row.botId}:${room}`, async (key) => {
                if (this.sessions.has(key)) return;
                const brick = await this.deps.brick(where);
                if (!brick) return;
                const epoch = await this.claim(row.botId, row.jobId, ownerEpoch);
                if (epoch === null) return;
                const seen = await this.deps.orbit.getComputerJob(row.botId, row.jobId);
                if (!seen) return;
                const job: OrbitJobRef = { botId: row.botId, jobId: row.jobId, epoch, generation: seen.generation ?? 0 };
                const taken = await readRecord(this.deps.orbit, job);
                if (!taken) return;
                const record = new OrbitRecord(this.deps.orbit, job, taken.entries, this.deps.timing?.retryMs);
                const session = this.open(key, where, brick, { job, record, earlier: taken.earlier });
                if (seen.answerMinutes) session.answerMs = seen.answerMinutes * 60_000;
                await session.brick.takeUp(taken.steps, seen.control === 'brick' ? 'go' : 'taken over');
            });
        }
    }
}
