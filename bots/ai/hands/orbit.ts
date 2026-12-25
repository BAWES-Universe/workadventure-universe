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
}

export interface OrbitAnswer {
    status: number;
    data: Record<string, unknown>;
}

/** What is needed of Orbit. Both calls throw when no whole answer came. */
export interface HandsOrbit {
    computerHands(jobId: string, route: 'step' | 'record', send: { body: Record<string, unknown> } | { epoch: number }): Promise<OrbitAnswer>;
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

    async step(stepId: string, action: StepAction): Promise<ComputerStep> {
        const { status, data } = await this.orbit.computerHands(this.job.jobId, 'step', {
            body: { epoch: this.job.epoch, generation: this.generation, stepId, action },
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
            ? value.slice(0, 10_000)
            : Array.isArray(value)
              ? value.slice(0, 100).map(small)
              : value && typeof value === 'object'
                ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, small(inner)]))
                : value;
    return {
        n,
        at: Date.parse(at),
        kind,
        data: Buffer.byteLength(JSON.stringify(data)) > ENTRY_BYTES ? (small(data) as Record<string, unknown>) : data,
    };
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

    constructor(
        private readonly orbit: HandsOrbit,
        private readonly job: OrbitJobRef,
        restored: RecordEntry[] = [],
        private readonly retryMs = 1_000,
    ) {
        this.entries = [...restored];
        this.next = restored.reduce((most, entry) => Math.max(most, entry.n), 0) + 1;
    }

    add(kind: string, data: Record<string, unknown>): number {
        const n = this.next++;
        const entry = { ...data, n, at: new Date().toISOString(), kind };
        this.entries.push(entry);
        const wire = toKeep(entry);
        if (wire) {
            this.waiting.push(wire);
            void this.flush();
        }
        return n;
    }

    /** Resolves when what was added before it is in Orbit, or Orbit cannot be reached for now. */
    flush(): Promise<void> {
        this.writing = this.writing.then(() => this.write());
        return this.writing;
    }

    private async write(): Promise<void> {
        let failed = 0;
        while (this.waiting.length > 0 && !this.closed) {
            const batch = this.waiting.slice(0, BATCH);
            try {
                const { status, data } = await this.orbit.computerHands(this.job.jobId, 'record', { body: { epoch: this.job.epoch, entries: batch } });
                if (status >= 500) throw new Error(`Orbit answered ${status}`);
                if (data.reason === 'superseded') this.lost = true;
                if (status === 409 || status === 404) this.closed = true;
                else this.waiting.splice(0, batch.length);
                if (status === 400) console.warn('[BrickHands] Orbit could not read a part of a record; it is left out');
                failed = 0;
            } catch (error) {
                if (++failed >= WRITE_TRIES) {
                    console.warn('[BrickHands] A record could not be written yet:', error instanceof Error ? error.message : error);
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, this.retryMs * failed));
            }
        }
    }
}

export interface TakenUp {
    entries: RecordEntry[];
    steps: { stepId: string; kind: string; state: string }[];
}

/** The record and the steps of a job this server took up; null when Orbit will not give it (it is not this server's to have). */
export async function readRecord(orbit: HandsOrbit, job: OrbitJobRef): Promise<TakenUp | null> {
    const { status, data } = await orbit.computerHands(job.jobId, 'record', { epoch: job.epoch });
    if (status === 409 || status === 404) return null;
    if (status !== 200 || data.ok !== true) throw new Error(`Orbit answered ${status} to the record`);
    const entries = data.entries as { n: number; at: number; kind: string; data: Record<string, unknown> }[];
    return {
        entries: entries.map((e) => ({ ...e.data, n: e.n, at: new Date(e.at).toISOString(), kind: e.kind })),
        steps: data.steps as TakenUp['steps'],
    };
}
