/** A scripted model and Orbit as far as the loop knows it, shared by the tests of the loop on Orbit. */
import { afterEach } from 'vitest';
import { BrickHands } from '../../ai/hands/BrickHands';
import { OrbitComputer, OrbitRecord, readRecord, type HandsOrbit, type OrbitJob, type OrbitJobRef } from '../../ai/hands/orbit';
import { StepRefused, type HandsFile, type HandsModel, type StepAction, type Turn } from '../../ai/hands/types';
import { FakeComputer } from './FakeComputer';

type Reply = { content?: string; calls?: [string, Record<string, unknown>][] };

export function model() {
    const script: ((turns: Turn[]) => Reply)[] = [];
    const seen: Turn[][] = [];
    const stream: HandsModel['stream'] = async function* (_system, turns) {
        seen.push(JSON.parse(JSON.stringify(turns)) as Turn[]);
        const reply: Reply = script.shift()?.(turns) ?? { content: 'done' };
        await Promise.resolve();
        if (reply.content) yield { content: reply.content, done: false };
        if (reply.calls)
            yield {
                content: '',
                done: false,
                toolCalls: reply.calls.map(([name, args], i) => ({ id: `c${seen.length}_${i}`, name, arguments: JSON.stringify(args) })),
            };
        yield { content: '', done: true };
    };
    return { script, seen, stream };
}

/** Orbit as far as the loop knows it: one job, its owner epoch, its record, and a step door in front of the computer. */
export class FakeOrbit implements HandsOrbit {
    job: Pick<OrbitJob, 'status' | 'control'> & Required<Pick<OrbitJob, 'generation' | 'ownerEpoch'>> & OrbitJob = {
        status: 'running',
        control: 'brick',
        generation: 1,
        ownerEpoch: 1,
    };
    readonly record = new Map<number, { n: number; at: number; kind: string; data: Record<string, unknown> }>();
    refuse: string | null = null;
    down = false;

    constructor(readonly computer: FakeComputer) {}

    /** How many entries one page of the record carries. */
    page = 500;
    earlier: { n: number; at: number; kind: string; data: Record<string, unknown> }[] = [];

    async computerHands(_jobId: string, route: 'step' | 'record', send: { body: Record<string, unknown> } | { epoch: number; after: number }) {
        if (this.down) throw new Error('ECONNREFUSED');
        const no = (reason: string) => ({ status: 409, data: { ok: false, reason } });
        if ('epoch' in send) {
            if (send.epoch !== this.job.ownerEpoch) return no('superseded');
            const after = [...this.record.values()].sort((a, b) => a.n - b.n).filter((e) => e.n > send.after);
            const entries = after.slice(0, this.page);
            const steps = this.computer.steps.filter((s) => s.action.kind === 'run').map((s) => ({ stepId: s.id, kind: 'run', state: 'running' }));
            const next = after.length > entries.length ? entries.at(-1)!.n : null;
            const data = { ok: true, entries, next, steps: send.after ? [] : steps, earlier: send.after ? [] : this.earlier };
            return { status: 200, data: JSON.parse(JSON.stringify(data)) as Record<string, unknown> };
        }
        const body = send.body as { epoch: number; generation: number; stepId: string; action: StepAction; entries: never[] };
        if (body.epoch !== this.job.ownerEpoch) return no('superseded');
        if (route === 'record') {
            for (const entry of body.entries as { n: number; at: number; kind: string; data: Record<string, unknown> }[]) this.record.set(entry.n, entry);
            return { status: 200, data: { ok: true } };
        }
        if (this.refuse) return no(this.refuse);
        if (body.generation !== this.job.generation) return no('control_changed');
        try {
            return { status: 200, data: { ok: true, step: await this.computer.step(body.stepId, body.action) } };
        } catch (error) {
            if (error instanceof StepRefused) return no(error.reason);
            throw error;
        }
    }

    getComputerJob() {
        return Promise.resolve({ ...this.job });
    }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const computers: FakeComputer[] = [];
afterEach(async () => {
    for (const computer of computers.splice(0)) await computer.close();
});

export async function server(orbit: FakeOrbit, extra: { refetch?: (name: string) => Promise<Buffer | null> } = {}) {
    const job: OrbitJobRef = { botId: 'b', jobId: 'job-12345678', epoch: orbit.job.ownerEpoch, generation: orbit.job.generation };
    const taken = await readRecord(orbit, job);
    const record = new OrbitRecord(orbit, job, taken?.entries, 10);
    const scripted = model();
    const sent: { text: string; files: HandsFile[]; id: string }[] = [];
    const brick = new BrickHands({
        model: scripted,
        earlier: taken?.earlier,
        computer: new OrbitComputer(orbit, job),
        record,
        chat: { say: (text, files, id) => void sent.push({ text, files, id }) },
        stepPrefix: `e${job.epoch}-`,
        timing: { retryMs: 10 },
        ...extra,
    });
    return { brick, record, model: scripted, sent, steps: taken?.steps ?? [] };
}

export function orbit() {
    const computer = new FakeComputer();
    computers.push(computer);
    return new FakeOrbit(computer);
}
