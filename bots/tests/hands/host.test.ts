/** The host on the bot server: the job made at first need, what the bar's buttons do, finishing, and a restart. */
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHandsHost, type HandsJobRow, type HandsWhere, type HostOrbit } from '../../server/BrickHandsHost';
import { model, orbit, sleep, type FakeOrbit } from './orbitHarness';

const where: HandsWhere = { botId: 'b', matrixUserId: '@sara:x', room: '!dm:x', userId: 'u1' };
const hosts: BrickHandsHost[] = [];
afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
});

/** The fake Orbit of the loop's tests, with the job routes the host uses. */
function withJobs(fake: FakeOrbit) {
    const actions: string[] = [];
    const labels: string[] = [];
    let jobs = 0;
    const o = Object.assign(fake, {
        running: [] as HandsJobRow[],
        startHandsJob: () => Promise.resolve({ ok: true as const, jobId: `job-0000000${++jobs}` }),
        computerJobAction: (_bot: string, _job: string, body: Record<string, unknown>) => {
            actions.push(String(body.action));
            if (body.action === 'progress') labels.push(String(body.label));
            if (body.action === 'claim') {
                if (body.seen !== 0 && body.seen !== fake.job.ownerEpoch) return Promise.resolve({ ok: false, reason: 'stale' });
                if (body.seen !== 0) fake.job.ownerEpoch++;
            }
            if (body.action === 'finish') fake.job.status = 'done';
            // Orbit's handover, and its end when the person answers in words
            if (body.action === 'handover') fake.job.status = 'waiting';
            if (body.action === 'wait' && body.waiting === false && fake.job.control === 'brick') fake.job.status = 'running';
            return Promise.resolve({ ok: true, epoch: fake.job.ownerEpoch });
        },
        handsRunningJobs: () => Promise.resolve(o.running),
        cancelHandsJob: () => Promise.resolve(),
        handsEndingTold: () => Promise.resolve(),
    }) satisfies HostOrbit;
    return { o, actions, labels, jobs: () => jobs };
}

function host(o: HostOrbit, run = 'r1') {
    const scripted = model();
    const sent: string[] = [];
    const marks: string[] = [];
    const made = new BrickHandsHost({
        orbit: o,
        run,
        brick: () => Promise.resolve({ model: scripted, chat: { say: (text) => void sent.push(text), mark: (what) => Promise.resolve(void marks.push(what)) } }),
        timing: { watchMs: 1_000_000, restMs: 0, beatMs: 1_000_000, retryMs: 10 },
    });
    hosts.push(made);
    return { host: made, model: scripted, sent, marks };
}

const until = async (check: () => boolean) => {
    for (let i = 0; i < 300 && !check(); i++) await sleep(20);
    expect(check()).toBe(true);
};

describe('the host of the Brick’s own work', () => {
    it('makes no job for talk, one at the first step that needs the computer, and finishes it once the work rests', async () => {
        const { o, actions, labels, jobs } = withJobs(orbit());
        const h = host(o);
        h.model.script.push(() => ({ content: 'Hello.' }));
        await h.host.say(where, 'hi');
        await until(() => h.sent.length === 1);
        expect(jobs()).toBe(0);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch built', doing: 'Building it' }]] }),
            () => ({ calls: [['run', { command: 'ls built' }]] }),
            () => ({ calls: [['send', { text: 'Built.', last: true, done: true }]] }),
        );
        await h.host.say(where, 'build it');
        await until(() => h.sent.includes('Built.'));
        expect(jobs()).toBe(1);
        expect(existsSync(o.computer.path('built'))).toBe(true);
        await sleep(50);
        // What started the job is in its record; talk that was already answered is the chat's history, not this job's
        expect([...o.record.values()].filter((e) => e.kind === 'message').map((e) => e.data.text)).toEqual(['build it']);
        await h.host.tick();
        expect(actions).toContain('finish');
        expect(h.host.holds('b', '!dm:x')).toBe(false);
        // The card named the step, and the chat got one line saying the work is done
        // A step with no words of its own says what kind it is, never the step before
        expect(labels).toEqual(['Building it', 'Running a command']);
        expect(h.marks).toEqual(['done']);
    }, 30_000);

    it('passes on a take over and a hand back pressed in the bar, once each', async () => {
        const { o } = withJobs(orbit());
        const h = host(o);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'sleep 1; touch one' }]] }),
            () => ({ calls: [['run', { command: 'touch two' }]] }),
            () => ({ content: 'Both done.' }),
        );
        await h.host.say(where, 'do both');
        await sleep(300);
        o.job.control = 'person';
        o.job.generation++;
        await h.host.tick();
        await h.host.tick();
        await sleep(1200);
        expect(existsSync(o.computer.path('two'))).toBe(false);
        expect(h.marks).toEqual(['took over']);
        o.job.control = 'brick';
        o.job.generation++;
        await h.host.tick();
        h.model.script.unshift(() => ({ calls: [['run', { command: 'touch two' }]] }));
        await until(() => existsSync(o.computer.path('two')));
        expect(h.marks.slice(0, 2)).toEqual(['took over', 'handed back']);
    }, 30_000);

    it('waits for the person it asked in without taking that for a take over, and goes on at their hand back or their words', async () => {
        const { o, actions } = withJobs(orbit());
        const h = host(o);
        const ask = () => ({ calls: [['ask_for_person', { for: 'signin', text: 'Please sign in.' }]] as [string, Record<string, unknown>][] });
        h.model.script.push(() => ({ calls: [['run', { command: 'touch looked' }]] }), ask);
        await h.host.say(where, 'order it');
        await until(() => o.job.status === 'waiting');
        await sleep(100);
        await h.host.tick();
        await h.host.tick();
        // Nothing was stopped, and the job is not finished as done while they are away
        expect(actions).not.toContain('finish');
        expect(h.host.underWay('b', '!dm:x')).toBe(true);
        expect(h.model.seen.length).toBe(2);

        // They take the computer, and hand it back
        o.job.control = 'person';
        o.job.generation++;
        await h.host.tick();
        o.job.status = 'running';
        o.job.control = 'brick';
        o.job.generation++;
        // The first step learns that the computer changed hands, so it is looked at and done again
        const goOn = () => ({ calls: [['run', { command: 'touch after-hand-back' }]] as [string, Record<string, unknown>][] });
        h.model.script.push(goOn, goOn, ask);
        await h.host.tick();
        await until(() => existsSync(o.computer.path('after-hand-back')) && o.job.status === 'waiting');
        expect(JSON.stringify(h.model.seen[2])).toMatch(/handed the computer back after you asked/);
        expect(actions).not.toContain('wait');

        // This time they answer in words: the computer is taken back before the next step
        h.model.script.push(() => ({ calls: [['run', { command: 'touch other-way' }]] }), () => ({ content: 'Done another way.' }));
        await h.host.say(where, 'skip signing in');
        await until(() => h.sent.includes('Done another way.'));
        expect(actions).toContain('wait');
        expect(existsSync(o.computer.path('other-way'))).toBe(true);
    }, 30_000);

    it('says it stopped when Stop ends the job, and makes a new job for what comes next', async () => {
        const { o, jobs } = withJobs(orbit());
        const h = host(o);
        h.model.script.push(() => ({ calls: [['run', { command: 'sleep 2; touch late' }]] }));
        await h.host.say(where, 'go');
        await sleep(300);
        o.job.status = 'stopped';
        await h.host.tick();
        await until(() => /Stopped/.test(h.sent.join()));
        expect(h.host.holds('b', '!dm:x')).toBe(false);
        expect(h.marks).toEqual(['stopped']);
        o.job.status = 'running';
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch next' }]] }),
            () => ({ calls: [['send', { text: 'Done.', last: true, done: true }]] }),
        );
        await h.host.say(where, 'another thing');
        await until(() => h.sent.includes('Done.'));
        expect(jobs()).toBe(2);
        // The new work that finished says so; the stopped one never does
        await sleep(50);
        await h.host.tick();
        expect(h.marks).toEqual(['stopped', 'done']);
    }, 30_000);

    it('takes up a job another server left, and answers in the chat it was asked in', async () => {
        const fake = orbit();
        const first = withJobs(fake);
        const a = host(first.o);
        a.model.script.push(
            () => ({ calls: [['run', { command: 'sleep 0.5; touch built', background: true }]] }),
            () => ({ content: 'On it.' }),
        );
        await a.host.say(where, 'build it');
        await until(() => a.sent.includes('On it.'));
        await a.host.stop();
        expect(first.actions.at(-1)).toBe('release');
        const b = host(first.o, 'r2');
        first.o.running = [{ jobId: 'job-00000001', botId: 'b', asked: { matrixUserId: '@sara:x', room: '!dm:x', ownerEpoch: fake.job.ownerEpoch } }];
        b.model.script.push(() => ({ content: 'Picking up.' }));
        await b.host.tick();
        await until(() => b.host.holds('b', '!dm:x'));
        await b.host.say(where, 'how is it going?');
        await until(() => b.sent.length > 0);
        expect(JSON.stringify(b.model.seen[0])).toMatch(/build it/);
    }, 30_000);
});

describe('a job’s end Orbit did not take', () => {
    it('is owed until Orbit says yes, or that the job is over or another’s', async () => {
        const { host: made } = host({} as HostOrbit);
        const inner = made as unknown as { settle(job: string, send: () => Promise<unknown>): Promise<void>; owed: Map<string, unknown> };
        await inner.settle('a', () => Promise.resolve({ ok: false, reason: 'stale' }));
        await inner.settle('b', () => Promise.resolve({ ok: false, reason: 'stale', run: 'superseded' }));
        await inner.settle('c', () => Promise.resolve({ ok: false, reason: 'stale', job: { status: 'done' } }));
        await inner.settle('d', () => Promise.resolve({ job: { status: 'done' } }));
        expect([...inner.owed.keys()]).toEqual(['a']);
    });
});
