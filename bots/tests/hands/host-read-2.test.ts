/** The reviewer's read of the host (25 Dec): a person is never left without a word, no computer stays on, no chat holds up another. */
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHandsHost, type HandsJobRow, type HandsWhere, type HostOrbit } from '../../server/BrickHandsHost';
import { model, orbit, sleep, type FakeOrbit } from './orbitHarness';
import { StepRefused } from '../../ai/hands/types';

const where: HandsWhere = { botId: 'b', matrixUserId: '@sara:x', room: '!dm:x', userId: 'u1' };
const hosts: BrickHandsHost[] = [];
afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
});
function withJobs(fake: FakeOrbit) {
    const actions: string[] = [];
    let jobs = 0;
    const o: any = Object.assign(fake, {
        cancelHandsJob: (_w: unknown, job: string) => (actions.push(`cancel:${job.slice(-1)}`), Promise.resolve()),
        handsEndingTold: (job: string, kind: string) => (actions.push(`told:${kind}:${job.slice(-1)}`), Promise.resolve()),
        running: [] as HandsJobRow[],
        startHandsJob: () => Promise.resolve({ ok: true as const, jobId: `job-0000000${++jobs}` }),
        computerJobAction: (_b: string, job: string, body: Record<string, unknown>) => {
            actions.push(`${String(body.action)}:${job.slice(-1)}`);
            if (body.action === 'claim') {
                if (body.seen !== 0) fake.job.ownerEpoch++;
            }
            if (body.action === 'finish') fake.job.status = 'done';
            return Promise.resolve({ ok: true, epoch: fake.job.ownerEpoch });
        },
        handsRunningJobs: () => Promise.resolve(o.running),
    });
    return { o: o as FakeOrbit & HostOrbit & { running: HandsJobRow[] }, actions, jobs: () => jobs };
}
function host(o: HostOrbit, extra: any = {}, timing: any = {}) {
    const scripted = model();
    const sent: string[] = [];
    const warns: string[] = [];
    const made = new BrickHandsHost({
        orbit: o,
        run: 'r1',
        brick: () => Promise.resolve({ model: scripted, chat: { say: (t: string) => void sent.push(t) }, ...extra }),
        timing: { watchMs: 1e6, restMs: 0, beatMs: 1e6, retryMs: 10, ...timing },
        log: { warn: (...a: any[]) => void warns.push(a.join(' ')) },
    });
    hosts.push(made);
    return { host: made, model: scripted, sent, warns };
}
const until = async (check: () => boolean) => {
    for (let i = 0; i < 300 && !check(); i++) await sleep(20);
    expect(check()).toBe(true);
};

describe('second host read', () => {
    const full = (o: any, extra: any[] = []) => {
        const at = Date.now();
        for (let n = 1; n <= 4799; n++) o.record.set(n, { n, at, kind: 'step', data: {} });
        extra.forEach((e, i) => o.record.set(4800 + i, { n: 4800 + i, at, ...e }));
    };
    const row = (epoch: number) =>
        [{ jobId: 'job-00000009', botId: 'b', asked: { matrixUserId: '@sara:x', userId: 'u1', isGuest: false, room: '!dm:x', ownerEpoch: epoch } }] as any;
    it('J1 a full record: said once, its job ended, the message kept', async () => {
        const { o, actions } = withJobs(orbit());
        full(o, [
            { kind: 'message', data: { id: 'm1', text: 'BUILD-IT', files: [] } },
            { kind: 'work', data: {} },
        ]);
        const h = host(o);
        for (let i = 0; i < 4; i++) {
            o.running = o.job.status === 'running' ? row(o.job.ownerEpoch) : [];
            await h.host.tick();
            await sleep(150);
            await h.host.tick();
            await sleep(150);
        }
        expect(h.sent.filter((t) => /very long/.test(t)).length).toBe(1);
        expect(actions.join()).toMatch(/finish/);
    }, 30_000);
    it('J2 a message that waits as the record fills is not lost', async () => {
        const { o } = withJobs(orbit());
        full(o);
        o.running = row(1);
        const h = host(o);
        await h.host.tick();
        await sleep(150);
        await h.host.say(where, 'BUILD-IT');
        await sleep(200);
        o.running = [];
        await h.host.tick();
        await sleep(200);
        await h.host.say(where, 'hello?');
        await sleep(400);
        expect(JSON.stringify(h.model.seen)).toMatch(/BUILD-IT/);
    }, 30_000);
    it('J3 after a restart and a second job, rest names a message by its number in that record', async () => {
        const { o, jobs } = withJobs(orbit());
        const at = Date.now();
        const e = (n: number, kind: string, data: any) => o.record.set(n, { n, at, kind, data });
        e(1, 'message', { id: 'm1', text: 'first', files: [] });
        e(2, 'work', {});
        e(40, 'sent', { id: 'o1', text: 'ok', files: [] });
        e(41, 'rest', { upTo: 1 });
        o.running = row(1);
        const h = host(o);
        await h.host.tick();
        await sleep(150);
        h.model.script.push(() => ({ content: 'Hi.' }));
        await h.host.say(where, 'second');
        await until(() => h.sent.includes('Hi.'));
        await sleep(50);
        o.running = [];
        await h.host.tick();
        await sleep(100); // finishes the first job
        o.job.status = 'running';
        o.record.clear();
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch z' }]] }),
            () => ({ content: 'Third done.' }),
        );
        await h.host.say(where, 'third');
        await until(() => h.sent.includes('Third done.'));
        await sleep(100);
        const kept = [...o.record.values()].sort((a, b) => a.n - b.n);
        const last = kept.filter((x) => x.kind === 'message').at(-1)!;
        const rest = kept.filter((x) => x.kind === 'rest').at(-1)!;
        expect(rest.data.upTo).toBe(last.n);
    }, 30_000);
    it('J4 work given back because the model stayed down is not told a second time by Orbit', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o, {}, { restMs: 50, idleMs: 100, beatMs: 1e6 });
        let n = 0;
        const real = h.model.stream;
        h.model.stream = async function* (...a: any[]) {
            if (n++ >= 1) throw new Error('fetch failed');
            yield* (real as any)(...a);
        } as any;
        h.model.script.push(() => ({ calls: [['run', { command: 'touch a' }]] }));
        await h.host.say(where, 'go');
        await sleep(8500);
        await h.host.tick();
        await sleep(200);
        await h.host.tick();
        await sleep(100);
        expect(actions.join()).toMatch(/told:failed/);
    }, 30_000);
    it('J5 a cancel Orbit did not take is tried again', async () => {
        const { o, actions } = withJobs(orbit());
        let fails = 1;
        (o as any).cancelHandsJob = (_: any, j: string) => (actions.push('try'), fails-- > 0 ? Promise.reject(new Error('500')) : Promise.resolve());
        const real = o.computerJobAction.bind(o);
        o.computerJobAction = ((b: string, j: string, body: any) =>
            body.action === 'claim' ? Promise.resolve({ ok: false, reason: 'not_running', ownerEpoch: 0 }) : real(b, j, body)) as any;
        const h = host(o);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'ls' }]] }),
            () => ({ content: 'No computer now.' }),
        );
        await h.host.say(where, 'go');
        await sleep(200);
        await h.host.say(where, 'never mind');
        await until(() => h.sent.length > 0);
        await sleep(100);
        for (let i = 0; i < 3; i++) await h.host.tick();
        expect(actions.filter((a) => a === 'try').length).toBe(2);
    }, 30_000);
    it('J6 the record of a long day does not carry every earlier job into the next one', async () => {
        const { o } = withJobs(orbit());
        const h = host(o);
        const sizes: number[] = [];
        for (let i = 0; i < 4; i++) {
            o.record.clear();
            o.job.status = 'running';
            h.model.script.push(
                () => ({ calls: [['run', { command: 'true' }]] }),
                () => ({ content: `r${i}` }),
            );
            await h.host.say(where, `q${i}`);
            await until(() => h.sent.includes(`r${i}`));
            await sleep(60);
            sizes.push(o.record.size);
            await h.host.tick();
            await sleep(60);
        }
        expect(sizes.at(-1)!).toBeLessThan(sizes[0] * 2);
    }, 30_000);
});
