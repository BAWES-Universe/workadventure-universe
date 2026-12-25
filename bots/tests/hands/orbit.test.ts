/** The loop on Orbit's step door and record: what is kept there, what each refusal means, and a restart in the middle of work. */
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHands } from '../../ai/hands/BrickHands';
import { OrbitComputer, OrbitRecord, readRecord, type HandsOrbit, type OrbitJob, type OrbitJobRef } from '../../ai/hands/orbit';
import { StepRefused, type HandsFile, type HandsModel, type StepAction, type Turn } from '../../ai/hands/types';
import { FakeComputer } from './FakeComputer';

type Reply = { content?: string; calls?: [string, Record<string, unknown>][] };

function model() {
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
class FakeOrbit implements HandsOrbit {
    job: Required<OrbitJob> = { status: 'running', control: 'brick', generation: 1, ownerEpoch: 1 };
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const computers: FakeComputer[] = [];
afterEach(async () => {
    for (const computer of computers.splice(0)) await computer.close();
});

async function server(orbit: FakeOrbit, extra: { refetch?: (name: string) => Promise<Buffer | null> } = {}) {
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

function orbit() {
    const computer = new FakeComputer();
    computers.push(computer);
    return new FakeOrbit(computer);
}

describe('the loop on Orbit', () => {
    it('keeps what was said and done in Orbit, never a command, its output or an error', async () => {
        const o = orbit();
        const s = await server(o);
        s.model.script.push(
            () => ({ calls: [['run', { command: 'echo a-secret-line' }]] }),
            () => ({ content: 'Done.' }),
        );
        s.brick.say('go');
        await s.brick.idle();
        await s.record.flush();
        const kept = [...o.record.values()];
        expect(kept.map((e) => e.kind)).toEqual(expect.arrayContaining(['work', 'message', 'step', 'model_call', 'sending', 'sent', 'rest']));
        expect(kept.some((e) => e.kind === 'result')).toBe(false);
        expect(JSON.stringify(kept)).not.toMatch(/a-secret-line/);
    }, 20_000);

    it('takes up unfinished work after a restart, with the command that was left running', async () => {
        const o = orbit();
        const first = await server(o);
        first.model.script.push(
            () => ({ calls: [['run', { command: 'sleep 1.5; echo built > built', background: true }]] }),
            () => ({ content: 'On it.' }),
        );
        first.brick.say('build the site');
        await sleep(600);
        await first.record.flush();
        // Another server claims the job: the first one's next step is refused and it goes quiet
        o.job.ownerEpoch = 2;
        const second = await server(o);
        second.model.script.push(
            (turns) => ({ calls: [['check', { job: /may still be running: (\S+?);/.exec(JSON.stringify(turns))![1] }]] }),
            () => ({ content: 'Still building.' }),
        );
        await second.brick.takeUp(second.steps);
        await second.brick.idle();
        const read = JSON.stringify(second.model.seen[0]);
        expect(read).toMatch(/restarted while you were working/);
        expect(read).toMatch(/not finished yet: “build the site”/);
        expect(second.model.seen.length).toBeGreaterThanOrEqual(3);
        expect(existsSync(o.computer.path('built'))).toBe(true);
        expect(second.sent.map((s) => s.text)).toContain('Still building.');
        await first.brick.idle();
        expect(first.sent.map((s) => s.text)).toEqual(['On it.']);
    }, 20_000);

    it('after a restart at rest, says nothing of itself and knows what was said', async () => {
        const o = orbit();
        const first = await server(o);
        first.model.script.push(() => ({ content: 'Hello.' }));
        first.brick.say('hi');
        await first.brick.idle();
        await first.record.flush();
        o.job.ownerEpoch = 2;
        const second = await server(o);
        await second.brick.takeUp(second.steps);
        await second.brick.idle();
        expect(second.model.seen.length).toBe(0);
        second.brick.say('what did I say?');
        await second.brick.idle();
        expect(JSON.stringify(second.model.seen[0])).toMatch(/the person: hi/);
    }, 20_000);

    it('sends words that may not have arrived again under the same id, and fetches a file that never got across', async () => {
        const o = orbit();
        const at = Date.now();
        const sum = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
        o.record.set(1, { n: 1, at, kind: 'work', data: {} });
        o.record.set(2, { n: 2, at, kind: 'message', data: { id: 'm1', text: 'use this', files: [{ name: 'a.txt', sha256: sum, bytes: 5 }] } });
        o.record.set(3, { n: 3, at, kind: 'sending', data: { id: 'o1', text: 'Starting.', files: [] } });
        const s = await server(o, { refetch: () => Promise.resolve(Buffer.from('hello')) });
        await s.brick.takeUp(s.steps);
        await s.brick.idle();
        expect(s.sent[0]).toMatchObject({ id: 'o1', text: 'Starting.' });
        expect(existsSync(o.computer.path('inbox/m1/a.txt'))).toBe(true);
    }, 20_000);

    it('reads "not running" of a paused job as a pause, and carries on when it is over', async () => {
        const o = orbit();
        const s = await server(o);
        o.job.status = 'queued';
        o.refuse = 'not_running';
        s.model.script.push(
            () => ({ calls: [['run', { command: 'touch ran' }]] }),
            () => ({ content: 'Done.' }),
        );
        s.brick.say('go');
        await sleep(300);
        expect(s.brick.working).toBe(true);
        expect(s.model.seen.length).toBe(1);
        o.job.status = 'running';
        o.refuse = null;
        s.brick.carryOn();
        await s.brick.idle();
        expect(JSON.stringify(s.model.seen.at(-1))).toMatch(/now let you go on/);
    }, 20_000);

    it('reads the job again when the computer changed hands, so the next step is taken', async () => {
        const o = orbit();
        const s = await server(o);
        o.job.generation = 3;
        s.model.script.push(
            () => ({ calls: [['run', { command: 'touch first' }]] }),
            () => ({ calls: [['run', { command: 'touch second' }]] }),
        );
        s.brick.say('go');
        await s.brick.idle();
        expect(existsSync(o.computer.path('second'))).toBe(true);
    }, 20_000);

    it('reads a long record page by page, and knows the files of earlier jobs', async () => {
        const o = orbit();
        o.page = 2;
        const at = Date.now();
        for (let n = 1; n <= 5; n++) o.record.set(n, { n, at, kind: 'message', data: { id: `m${n}`, text: `message ${n}`, files: [] } });
        o.earlier = [{ n: 9, at, kind: 'file', data: { path: 'inbox/m0/old.mp3', sha256: 'f'.repeat(64), from: 'message m0' } }];
        const s = await server(o);
        await s.brick.takeUp(s.steps);
        s.brick.say('what is on your computer?');
        await s.brick.idle();
        const read = JSON.stringify(s.model.seen[0]);
        expect(read).toMatch(/message 1.*message 5/);
        expect(read).toMatch(/inbox\/m0\/old\.mp3.*from message m0/);
    }, 20_000);

    it('wraps up before the record is full, and says so', async () => {
        const o = orbit();
        const at = Date.now();
        for (let n = 1; n <= 4798; n++) o.record.set(n, { n, at, kind: 'step', data: {} });
        const s = await server(o);
        s.brick.say('go on');
        await s.brick.idle();
        await sleep(50);
        expect(s.sent.map((x) => x.text)).toEqual([expect.stringMatching(/run very long/)]);
        expect(s.model.seen.length).toBe(0);
        // The message is not lost: the next job gets it
        expect(s.brick.over).toBe(true);
        expect(s.brick.unread()).toEqual([{ text: 'go on', files: [] }]);
    }, 20_000);

    it('asks again when Orbit does not answer, and writes the record when it is back', async () => {
        const o = orbit();
        const s = await server(o);
        o.down = true;
        s.model.script.push(
            () => ({ calls: [['run', { command: 'touch ran' }]] }),
            () => ({ content: 'Done.' }),
        );
        s.brick.say('go');
        await sleep(15);
        o.down = false;
        await s.brick.idle();
        await s.record.flush();
        expect(existsSync(o.computer.path('ran'))).toBe(true);
        expect([...o.record.values()].some((e) => e.kind === 'message')).toBe(true);
    }, 20_000);
});
