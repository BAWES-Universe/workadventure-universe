/**
 * What counts as use of a person's computer and what is one reply, also when something of ours goes wrong on the way: asked in,
 * restarted, our model down, news while it waits, a key of their own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrickHandsHost, type HandsWhere } from '../../server/BrickHandsHost';
import { AIService } from '../../ai/AIService';
import { HandsUse } from '../../ai/hands/use';
import { model, orbit, sleep, type FakeOrbit } from './orbitHarness';
const where: HandsWhere = { botId: 'b', matrixUserId: '@sara:x', room: '!dm:x', userId: 'u1' };
const hosts: BrickHandsHost[] = [];
afterEach(async () => { for (const h of hosts.splice(0)) await h.stop(); });
function withJobs(fake: FakeOrbit) {
    const actions: Record<string, unknown>[] = []; const told: string[] = [];
    const opt = { failWait: false }; let jobs = 0;
    const o: any = Object.assign(fake, {
        running: [] as any[],
        startHandsJob: () => Promise.resolve({ ok: true as const, jobId: `job-0000000${++jobs}` }),
        computerJobAction: (_b: string, _j: string, body: Record<string, unknown>) => {
            actions.push(body);
            if (body.action === 'wait' && opt.failWait) return Promise.reject(new Error('ECONNRESET'));
            if (body.action === 'claim') { if (body.seen !== 0 && body.seen !== fake.job.ownerEpoch) return Promise.resolve({ ok: false, reason: 'stale' }); if (body.seen !== 0) fake.job.ownerEpoch++; }
            if (body.action === 'finish') fake.job.status = 'done';
            if (body.action === 'handover') fake.job.status = 'waiting';
            if (body.action === 'wait' && body.waiting === false && fake.job.control === 'brick') fake.job.status = 'running';
            return Promise.resolve({ ok: true, epoch: fake.job.ownerEpoch });
        },
        handsRunningJobs: () => Promise.resolve(o.running), cancelHandsJob: () => Promise.resolve(),
        handsEndingTold: (_j: string, k: string) => (told.push(k), Promise.resolve()),
    });
    return { o, actions, told, opt };
}
function host(o: any, chat: any = {}, run = 'r1') {
    const scripted = model(); const sent: string[] = [];
    const made = new BrickHandsHost({ orbit: o, run, brick: () => Promise.resolve({ model: scripted, chat: { say: (t: string) => void sent.push(t), ...chat } }) as any, timing: { watchMs: 1e6, restMs: 0, beatMs: 1e6, retryMs: 10 } });
    hosts.push(made); return { host: made, model: scripted, sent };
}
const until = async (c: () => boolean, n = 200) => { for (let i = 0; i < n && !c(); i++) await sleep(20); return c(); };
const ask = () => ({ calls: [['ask_for_person', { for: 'signin', text: 'Please sign in.' }]] as any });
const asked = async () => { const j = withJobs(orbit()); const h = host(j.o); h.model.script.push(() => ({ calls: [['run', { command: 'touch looked' }]] as any }), ask); await h.host.say(where, 'order it'); expect(await until(() => j.o.job.status === 'waiting')).toBe(true); await sleep(100); return { ...j, h }; };
describe('asked in', () => {
    it('nobody came: the ending is said', async () => {
        const { o, told, h } = await asked();
        expect(told).toEqual([]);
        o.job.status = 'stopped'; o.job.endedBy = 'unanswered';
        await h.host.tick(); await sleep(200);
        expect(h.sent.join()).toMatch(/stopped waiting/);
    });
    it('Stop pressed while it waits: nothing is under way after it', async () => {
        const { o, h } = await asked();
        o.job.status = 'stopped'; o.job.endedBy = 'person';
        await h.host.tick(); await sleep(200);
        expect(h.host.underWay('b', '!dm:x')).toBe(false);
    });
    it('take over and hand back between two looks: it goes on', async () => {
        const { o, h } = await asked();
        await h.host.tick();
        o.job.status = 'running'; o.job.generation += 2;
        h.model.script.push(() => ({ content: 'Going on.' }));
        await h.host.tick(); await sleep(300); await h.host.tick(); await sleep(300);
        expect(h.sent).toContain('Going on.');
    });
    it('answered in words while Orbit is away for one request: it still goes on', async () => {
        const { o, h, opt } = await asked();
        opt.failWait = true;
        h.model.script.push(() => ({ calls: [['run', { command: 'touch other' }]] as any }), () => ({ calls: [['run', { command: 'touch other' }]] as any }), () => ({ content: 'Done another way.' }));
        const door = o.computerHands.bind(o); o.computerHands = (a: any, r: any, b: any) => { o.refuse = o.job.status === 'running' ? null : 'not_running'; return door(a, r, b); };
        const said = h.host.say(where, 'skip it'); await sleep(50); opt.failWait = false; await said;
        await h.host.tick(); await sleep(300); await h.host.tick(); await sleep(500);
        expect(h.sent).toContain('Done another way.');
    });
    it('a restart while the yes card is open: the wait is ended when the job is taken up', async () => {
        const j = withJobs(orbit()); j.o.running = [{ jobId: 'job-00000001', botId: 'b', asked: { matrixUserId: '@sara:x', room: '!dm:x', ownerEpoch: 1 } }];
        const h = host(j.o); await h.host.tick(); await until(() => h.host.holds('b', '!dm:x')); await sleep(100);
        expect(j.actions.some((a) => a.action === 'wait' && a.waiting === false)).toBe(true);
    });
});
describe('a yes card', () => {
    it('says the wait is theirs to end, and nothing else is said so', async () => {
        const j = withJobs(orbit());
        const h = host(j.o, { approve: () => Promise.resolve(true) });
        h.model.script.push(() => ({ calls: [['browser', { action: 'click', selector: '#pay', does: 'pays', doing: 'Paying' }]] as any }));
        await h.host.say(where, 'order it'); await until(() => j.actions.some((a) => a.action === 'wait' && a.waiting === true)); await sleep(100);
        const waits = j.actions.filter((a) => a.action === 'wait');
        expect(waits.filter((a) => a.asked === true).map((a) => a.waiting)).toEqual([true]);
        expect(h.model.script).toEqual([]);
    }, 20000);
});
describe('our model is down', () => {
    it('the clock does not run while nothing works because of us', async () => {
        const j = withJobs(orbit()); const h = host(j.o);
        const down = () => { throw new Error('503 down'); };
        h.model.script.push(() => ({ calls: [['run', { command: 'touch looked' }]] as any }), ...Array.from({ length: 12 }, () => down as any));
        await h.host.say(where, 'order it'); await sleep(2500); await h.host.tick(); await sleep(200);
        expect(j.actions.some((a) => a.action === 'wait' && a.waiting === true)).toBe(true);
        // Nobody waited for them: Usage never says these minutes as waiting for them
        expect(j.actions.some((a) => a.action === 'wait' && a.asked === true)).toBe(false);
    }, 20000);
});
describe('news while it waits for them', () => {
    it('the outcome of a card does not send it into the computer it handed over', async () => {
        const { o, h, actions } = await asked();
        o.refuse = 'not_running';
        h.model.script.push(() => ({ calls: [['run', { command: 'touch meanwhile' }]] as any }), () => ({ content: 'I looked.' }));
        await h.host.hear(where, 'Gmail was connected.', 'Gmail was connected.', true); await sleep(800); await h.host.tick(); await sleep(200);
        expect(h.host.holds('b', '!dm:x')).toBe(true);
    }, 20000);
});
describe('own key', () => {
    const use = () => { const u = new HandsUse(); u.route = { config: { providerId: 'p' } as any, source: 'own-key', ownKey: true, forOthers: false }; u.add({ tokensUsed: 9, promptTokens: 9 } as any); return u; };
    it('settles with whose key it is, also when Orbit was away for a moment', async () => {
        const call = vi.fn(async () => ({ status: 404, data: { ok: false, reason: 'unknown_call' } }));
        const self: any = { adminApiService: { computerRelayCall: call }, relayRoute: vi.fn().mockRejectedValueOnce(new Error('ECONNRESET')).mockResolvedValue({ keyOwnerId: 'k1' }) };
        await (AIService.prototype as any).settleHandsCall.call(self, { botId: 'b' }, { jobId: 'j', epoch: 1 }, 'c', use()).catch(() => undefined);
        expect(JSON.stringify(call.mock.calls)).toMatch(/payerPersonId/);
    });
    it('a settle that fails once is told again', async () => {
        const call = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValue({ status: 200, data: { ok: true } });
        const self: any = { adminApiService: { computerRelayCall: call }, relayRoute: vi.fn().mockResolvedValue({ keyOwnerId: 'k1' }) };
        await (AIService.prototype as any).settleHandsCall.call(self, { botId: 'b' }, { jobId: 'j', epoch: 1 }, 'c', use()).catch(() => undefined);
        await sleep(3000);
        expect(call.mock.calls.length).toBe(2);
    }, 10_000);
});

describe('one reply a message', () => {
    const counted = () => {
        const replies: string[] = [];
        return { replies, chat: { answered: (ref: string) => void replies.push(ref) } };
    };
    it('is counted as the Brick starts to answer, once however long the work goes on', async () => {
        const j = withJobs(orbit());
        const told: [string, string | undefined][] = [];
        const h = host(j.o, { answered: (ref: string, jobId?: string) => void told.push([ref, jobId]) });
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch looked' }]] as any }),
            () => ({ content: 'Done.' })
        );
        await h.host.say(where, 'order it', [], '$one');
        expect(await until(() => h.sent.includes('Done.'))).toBe(true);
        // Said as it is answered, and again once the work it started has a job, so Usage puts it on that work
        expect(told).toEqual([
            ['$one', undefined],
            ['$one', 'job-00000001'],
        ]);
        h.model.script.push(() => ({ content: 'Yes, the same one.' }));
        await h.host.say(where, 'the same?', [], '$two');
        expect(await until(() => told.length === 3)).toBe(true);
        expect(told[2]).toEqual(['$two', 'job-00000001']);
    });
    it('is none when the model could never be reached', async () => {
        const j = withJobs(orbit());
        const c = counted();
        const h = host(j.o, c.chat);
        const down = () => {
            throw new Error('503 down');
        };
        h.model.script.push(...Array.from({ length: 6 }, () => down as any));
        await h.host.say(where, 'order it', [], '$one');
        expect(await until(() => h.sent.length > 0)).toBe(true);
        expect(c.replies).toEqual([]);
    });
});

describe('the count stands still', () => {
    it('from the last words on, when nothing is running', async () => {
        const j = withJobs(orbit());
        const h = host(j.o);
        h.model.script.push(
            () => ({ calls: [['run', { command: 'touch looked' }]] as any }),
            () => ({ content: 'Which of the two?' })
        );
        await h.host.say(where, 'order it');
        expect(await until(() => h.sent.includes('Which of the two?'))).toBe(true);
        await sleep(100);
        await h.host.tick();
        expect(j.actions.filter((a) => a.action === 'wait').map((a) => a.waiting)).toEqual([true]);
    });
    it('a pause while it is asked in is no hand back', async () => {
        const { o, h } = await asked();
        await h.host.tick();
        o.job.status = 'queued';
        await h.host.tick();
        o.job.status = 'running';
        h.model.script.push(() => ({ content: 'Looking again.' }));
        await h.host.tick();
        expect(await until(() => h.sent.includes('Looking again.'))).toBe(true);
        const read = JSON.stringify(h.model.seen.at(-1));
        expect(read).toContain('nobody handed anything back');
        expect(read).not.toContain('They have handed the computer back');
    });
});
