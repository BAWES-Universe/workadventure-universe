/**
 * The Brick's computer and its record as Orbit holds them: the step door and the job's record. Everything here speaks for one job
 * under one ownership epoch; a server that takes the job up later has a newer one, and this one's requests are then refused.
 */
import { StepRefused, type ComputerStep, type HandsRecord, type RecordEntry, type StepAction, type StepComputer, type StepRefusal } from './types';

export interface OrbitJob {
    status: string;
    control: string;
    generation?: number;
    ownerEpoch?: number;
    /** The step words the job has had. */
    stepDone?: number | null;
    /** How long the person has to answer a question (Orbit's rule for a job nobody answers). */
    answerMinutes?: number;
    /** Who or what ended a job that is over, and why a paused one is paused or a waiting one waits. */
    endedBy?: string;
    pausedWhy?: string;
    queuedFor?: string;
}

export interface OrbitAnswer {
    status: number;
    data: Record<string, unknown>;
}

/** What is needed of Orbit. Both calls throw when no whole answer came. */
export interface HandsOrbit {
    computerHands(jobId: string, route: 'step' | 'record', send: { body: Record<string, unknown> } | { epoch: number; after: number }): Promise<OrbitAnswer>;
    getComputerJob(botId: string, jobId: string): Promise<OrbitJob | null>;
}

export interface OrbitJobRef {
    botId: string;
    jobId: string;
    /** The ownership epoch this server won by claiming the job. */
    epoch: number;
    /** The control generation the job was on when it was claimed. */
    generation: number;
}

const REFUSALS: StepRefusal[] = [
    'superseded',
    'control_changed',
    'person_has_it',
    'not_running',
    'finish_pending',
    'starting',
    'reused',
    'no_machine',
    'not_found',
    'failed',
];

export class OrbitComputer implements StepComputer {
    private generation: number;

    constructor(
        private readonly orbit: HandsOrbit,
        private readonly job: OrbitJobRef,
    ) {
        this.generation = job.generation;
    }

    async step(stepId: string, action: StepAction, purpose?: string): Promise<ComputerStep> {
        const { status, data } = await this.orbit.computerHands(this.job.jobId, 'step', {
            body: { epoch: this.job.epoch, generation: this.generation, stepId, action, ...(purpose ? { purpose } : {}) },
        });
        if (status === 200 && data.ok === true && data.step) return data.step as ComputerStep;
        const reason = REFUSALS.find((known) => known === data.reason);
        // Anything but Orbit's own no is a lost answer: the loop asks again under the same id
        if (!reason) throw new Error(`Orbit answered ${status} to a step`);
        throw new StepRefused(reason === 'control_changed' || reason === 'not_running' ? await this.why(reason) : reason);
    }

    /** "Changed hands" and "not running" cover several things the loop treats differently: the job says which. */
    private async why(reason: StepRefusal): Promise<StepRefusal> {
        const job = await this.orbit.getComputerJob(this.job.botId, this.job.jobId);
        if (!job) return 'not_running';
        if (job.ownerEpoch !== undefined && job.ownerEpoch !== this.job.epoch) return 'superseded';
        if (job.generation !== undefined) this.generation = job.generation;
        if (job.status === 'waiting' && job.control === 'person') return 'person_has_it';
        if (job.status === 'queued') return 'paused';
        return reason;
    }

    /** The job was read again (after Hand back or the end of a pause). */
    follow(job: OrbitJob): void {
        if (job.generation !== undefined) this.generation = job.generation;
    }
}

/** The most entries one write carries, and the most bytes one entry keeps (Orbit's limits). */
const BATCH = 100;
const ENTRY_BYTES = 60_000;
/** Work is wrapped up here, well before Orbit takes no more entries (5,000), so the end of it is still kept. */
const NEARLY_FULL = 4_800;
const SHORTENED = ' [shortened]';

/** Orbit's own word that this job's record is no longer this server's to add to. A bare 404 is a proxy during a deploy. */
const isOver = ({ status, data }: OrbitAnswer): boolean =>
    (status === 409 && ['superseded', 'not_running', 'full'].includes(String(data.reason))) || (status === 404 && data.reason === 'not_found');
const WRITE_TRIES = 5;

/** A command, its output and a file's content are never kept in Orbit; nor is an error text, which can quote them. */
function toKeep(entry: RecordEntry): { n: number; at: number; kind: string; data: Record<string, unknown> } | null {
    const { n, at, kind, ...data } = entry;
    if (kind === 'result') return null;
    delete data.error;
    delete data.problem;
    if (Array.isArray(data.problems)) data.problems = data.problems.length;
    const small = (value: unknown): unknown =>
        typeof value === 'string'
            ? value.length > 10_000
                ? `${value.slice(0, 10_000)}${SHORTENED}`
                : value
            : Array.isArray(value)
              ? value.slice(0, 100).map(small)
              : value && typeof value === 'object'
                ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, small(inner)]))
                : value;
    const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= ENTRY_BYTES;
    let kept: Record<string, unknown> = data;
    if (!fits(kept)) kept = small(kept) as Record<string, unknown>;
    if (!fits(kept)) kept = { id: data.id, shortened: 'too long to keep' };
    return { n, at: Date.parse(at), kind, data: kept };
}

/** The record kept here whole, and written to Orbit in order behind the loop. */
export class OrbitRecord implements HandsRecord {
    readonly entries: RecordEntry[];
    private next: number;
    private readonly waiting: NonNullable<ReturnType<typeof toKeep>>[] = [];
    private writing: Promise<void> = Promise.resolve();
    /** Orbit takes no more: the job is another server's, it is over, or its record is full. */
    private closed = false;
    lost = false;
    private again: ReturnType<typeof setTimeout> | undefined;
    private pause = 0;
    /** How many entries Orbit holds or is about to. */
    private held: number;

    constructor(
        private readonly orbit: HandsOrbit,
        private readonly job: OrbitJobRef,
        restored: RecordEntry[] = [],
        private readonly retryMs = 1_000,
    ) {
        this.entries = [...restored];
        this.held = restored.length;
        this.next = restored.reduce((most, entry) => Math.max(most, entry.n), 0) + 1;
    }

    add(kind: string, data: Record<string, unknown>): number {
        const n = this.next++;
        const entry = { ...data, n, at: new Date().toISOString(), kind };
        this.entries.push(entry);
        const wire = toKeep(entry);
        if (wire) {
            this.held++;
            this.waiting.push(wire);
            void this.flush();
        }
        return n;
    }

    get full(): boolean {
        return this.held >= NEARLY_FULL;
    }

    /**
     * What was written before this job existed and is still open: kept under its own numbers, so what names an entry by its number
     * (the last rest, a message) still does. `used`: the highest number already given.
     */
    carry(entries: readonly RecordEntry[], used: number): void {
        for (const entry of entries) {
            this.entries.push(entry);
            const wire = toKeep(entry);
            if (!wire) continue;
            this.held++;
            this.waiting.push(wire);
        }
        this.next = Math.max(this.next, used + 1);
        void this.flush();
    }

    /** Something added is not in Orbit (yet, or ever). */
    get behind(): boolean {
        return this.waiting.length > 0;
    }

    unwritten(n: number): boolean {
        return !this.closed && this.waiting.some((entry) => entry.n === n);
    }

    /** Resolves when what was added before it is in Orbit, or Orbit cannot be reached for now. */
    flush(): Promise<void> {
        this.writing = this.writing.then(() => this.write());
        return this.writing;
    }

    private async write(): Promise<void> {
        let failed = 0;
        let size = BATCH;
        while (this.waiting.length > 0 && !this.closed) {
            const batch = this.waiting.slice(0, size);
            try {
                const answer = await this.orbit.computerHands(this.job.jobId, 'record', { body: { epoch: this.job.epoch, entries: batch } });
                if (isOver(answer)) {
                    if (answer.data.reason === 'superseded') this.lost = true;
                    this.closed = true;
                } else if (answer.status === 400 || answer.status === 413) {
                    // One entry Orbit cannot read: the batch is halved until it is alone, and only it is left out
                    if (batch.length > 1) size = Math.ceil(batch.length / 2);
                    else {
                        console.warn('[BrickHands] Orbit could not read an entry of a record; it is left out');
                        this.waiting.shift();
                        size = BATCH;
                    }
                } else {
                    // Only Orbit's yes means kept
                    if (answer.status !== 200 || answer.data.ok !== true) throw new Error(`Orbit answered ${answer.status}`);
                    this.waiting.splice(0, batch.length);
                    failed = 0;
                    this.pause = 0;
                }
            } catch (error) {
                if (++failed >= WRITE_TRIES) {
                    console.warn('[BrickHands] A record could not be written yet:', error instanceof Error ? error.message : error);
                    this.later();
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, this.retryMs * failed));
            }
        }
    }

    /** Orbit is away: what waits is tried again at longer pauses, so the end of the work is written although nothing new is. */
    private later(): void {
        if (this.again) return;
        this.pause = Math.min(this.pause * 2 || this.retryMs * 5, this.retryMs * 60);
        this.again = setTimeout(() => {
            this.again = undefined;
            void this.flush();
        }, this.pause);
        this.again.unref?.();
    }
}

export interface TakenUp {
    entries: RecordEntry[];
    steps: { stepId: string; kind: string; state: string }[];
    /** The file facts of the Brick's earlier jobs for this person. */
    earlier: RecordEntry[];
}

type Wire = { n: number; at: number; kind: string; data: Record<string, unknown> };
const entryOf = (e: Wire): RecordEntry => ({ ...e.data, n: e.n, at: new Date(e.at).toISOString(), kind: e.kind });

/** The record of a job this server took up; null when Orbit will not give it (it is not this server's to have). */
export async function readRecord(orbit: HandsOrbit, job: OrbitJobRef): Promise<TakenUp | null> {
    const taken: TakenUp = { entries: [], steps: [], earlier: [] };
    for (let after: number | null = 0; after !== null;) {
        const answer: OrbitAnswer = await orbit.computerHands(job.jobId, 'record', { epoch: job.epoch, after });
        if (isOver(answer)) return null;
        const { status, data } = answer;
        if (status !== 200 || data.ok !== true) throw new Error(`Orbit answered ${status} to the record`);
        taken.entries.push(...(data.entries as Wire[]).map(entryOf));
        if (after === 0) {
            taken.steps = data.steps as TakenUp['steps'];
            taken.earlier = (data.earlier as Wire[]).map(entryOf);
        }
        // A page that does not move on ends the reading
        after = typeof data.next === 'number' && data.next > after ? data.next : null;
    }
    return taken;
}
