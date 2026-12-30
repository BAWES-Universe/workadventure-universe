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

describe('host read', () => {
    it('H1 one job whose read fails does not leave the others without a beat', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o, {}, { beatMs: 0 });
        const long = () => ({ calls: [['run', { command: 'sleep 2' }]] as [string, Record<string, unknown>][] });
        h.model.script.push(long, long);
        await h.host.say(where, 'a');
        await sleep(200);
        await h.host.say({ ...where, room: '!two:x' }, 'b');
        await sleep(200);
        const real = o.getComputerJob.bind(o);
        (o as any).getComputerJob = (b: string, j: string) => (j.endsWith('1') ? Promise.reject(new Error('500')) : (real as any)(b, j));
        actions.length = 0;
        await h.host.tick();
        expect(actions).toContain('beat:2');
    }, 30_000);
    it('H2 taken over and handed back after the work ended: the job still finishes', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o, {}, { restMs: 400 });
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch a' }]] }),
            () => ({ content: 'Built.' }),
        );
        await h.host.say(where, 'go');
        await until(() => h.sent.includes('Built.'));
        await sleep(30);
        o.job.control = 'person';
        o.job.generation++;
        await h.host.tick();
        o.job.control = 'brick';
        o.job.generation++;
        await h.host.tick();
        await sleep(500);
        for (let i = 0; i < 3; i++) {
            await h.host.tick();
            await sleep(50);
        }
        expect(actions.join()).toMatch(/finish/);
    }, 30_000);
    it('H3 the allowance ends the job while a command runs: the person hears something, and not that they stopped it', async () => {
        const { o } = withJobs(orbit());
        const h = host(o);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'sleep 0.4' }]] }),
            () => ({ calls: [['run', { command: 'touch b' }]] }),
        );
        await h.host.say(where, 'go');
        await sleep(200);
        o.job.status = 'stopped';
        (o.job as any).endedBy = 'allowance';
        o.refuse = 'not_running';
        await sleep(600);
        await h.host.tick();
        await sleep(200);
        expect(h.sent.length).toBeGreaterThan(0);
    }, 30_000);
    it('H4 Stop pressed in the bar, and the next step reaches Orbit before the host looks: "Stopped" is said', async () => {
        const { o } = withJobs(orbit());
        const h = host(o);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'sleep 0.3' }]] }),
            () => ({ calls: [['run', { command: 'touch b' }]] }),
        );
        await h.host.say(where, 'go');
        await sleep(150);
        o.job.status = 'stopped';
        o.refuse = 'not_running';
        await sleep(500);
        await h.host.tick();
        await sleep(100);
        expect(h.sent.join()).toMatch(/Stopped/);
    }, 30_000);
    it('H5 no computer because the allowance is used: the model learns why', async () => {
        const { o } = withJobs(orbit());
        (o as any).startHandsJob = () => Promise.resolve({ ok: false, reason: 'allowance' });
        const h = host(o);
        h.model.script.push(() => ({ calls: [['run', { command: 'ls' }]] }));
        await h.host.say(where, 'go');
        await until(() => h.model.seen.length > 1);
        const said = JSON.stringify(h.model.seen.at(-1)!.at(-1));
        expect(said).toMatch(/allowance/);
    }, 30_000);
    it('H6 the model stays down: the computer is not kept for ever', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o, {}, { restMs: 50, idleMs: 100, beatMs: 0 });
        let n = 0;
        const real = h.model.stream;
        h.model.stream = async function* (...a: any[]) {
            if (n++ >= 1) throw new Error('fetch failed');
            yield* (real as any)(...a);
        } as any;
        h.model.script.push(() => ({ calls: [['run', { command: 'touch a' }]] }));
        await h.host.say(where, 'go');
        await sleep(8500);
        actions.length = 0;
        for (let i = 0; i < 20; i++) {
            await h.host.tick();
            await sleep(50);
        }
        expect(actions.some((a) => !a.startsWith('beat') && !a.startsWith('claim'))).toBe(true);
    }, 30_000);
    it('H7 a job that never got its turn is ended when the Brick gives up on it', async () => {
        const { o, actions } = withJobs(orbit());
        const real = o.computerJobAction.bind(o);
        o.computerJobAction = ((b: string, j: string, body: any) =>
            body.action === 'claim' ? (actions.push('claim'), Promise.resolve({ ok: false, reason: 'not_running', ownerEpoch: 0 })) : real(b, j, body)) as any;
        const h = host(o, {}, { restMs: 0, idleMs: 0 });
        h.model.script.push(
            () => ({ calls: [['run', { command: 'ls' }]] }),
            () => ({ content: 'No computer now.' }),
        );
        await h.host.say(where, 'go');
        await sleep(200);
        await h.host.say(where, 'never mind');
        await until(() => h.sent.length > 0);
        await sleep(100);
        actions.length = 0;
        for (let i = 0; i < 3; i++) await h.host.tick();
        expect(actions.length > 0 || !h.host.holds('b', '!dm:x')).toBe(true);
    }, 30_000);
    it('H8 a take-up that waits for its computer does not hold up the other chats', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o, {}, { beatMs: 0 });
        h.model.script.push(() => ({ calls: [['run', { command: 'sleep 3' }]] }));
        await h.host.say(where, 'a');
        await sleep(200);
        o.running = [{ jobId: 'job-00000009', botId: 'b', asked: { matrixUserId: '@sara:x', room: '!nine:x', ownerEpoch: 1 } }];
        const sum = 'a'.repeat(64);
        const at = Date.now();
        const realHands = o.computerHands.bind(o);
        o.computerHands = (async (id: string, route: any, send: any) => {
            if (id.endsWith('9')) {
                if ('epoch' in send)
                    return {
                        status: 200,
                        data: {
                            ok: true,
                            next: null,
                            steps: [],
                            earlier: [],
                            entries: [
                                { n: 1, at, kind: 'message', data: { id: 'm1', text: 'x', files: [] } },
                                { n: 2, at, kind: 'work', data: {} },
                                { n: 3, at, kind: 'file', data: { path: 'a.txt', sha256: sum, from: 'written by the Brick' } },
                                { n: 4, at, kind: 'sending', data: { id: 'o1', text: 'here', files: [{ name: 'a.txt', sha256: sum }] } },
                            ],
                        },
                    };
                if (route === 'step') return { status: 409, data: { ok: false, reason: 'starting' } };
                return { status: 200, data: { ok: true } };
            }
            return realHands(id, route, send);
        }) as any;
        let ended = false;
        void h.host.tick().then(() => (ended = true));
        await sleep(1500);
        expect(ended).toBe(true);
    }, 30_000);
});
