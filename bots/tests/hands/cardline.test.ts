/**
 * What the chat and the computer's card say of the work: "done" only when the Brick called it done, and words on the card for every
 * step, also when the model gave none.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHandsHost, type HandsWhere } from '../../server/BrickHandsHost';
import { model, orbit, sleep } from './orbitHarness';

const where: HandsWhere = { botId: 'b', matrixUserId: '@sara:x', room: '!dm:x', userId: 'u1' };
const hosts: BrickHandsHost[] = [];
afterEach(async () => {
    for (const h of hosts.splice(0)) await h.stop();
});

const run = (command: string, doing?: string) => () => ({ calls: [['run', { command, ...(doing ? { doing } : {}) }]] as any });
const send = (text: string, done: boolean) => () => ({ calls: [['send', { text, last: true, done }]] as any });

async function after(...script: any[]) {
    const actions: Record<string, unknown>[] = [];
    const marks: [string, number | undefined][] = [];
    const sent: string[] = [];
    const scripted = model();
    const o: any = Object.assign(orbit(), {
        startHandsJob: () => Promise.resolve({ ok: true as const, jobId: 'job-00000001' }),
        computerJobAction: (_b: string, _j: string, body: Record<string, unknown>) => {
            actions.push(body);
            return Promise.resolve({ ok: true, epoch: o.job.ownerEpoch });
        },
        handsRunningJobs: () => Promise.resolve([]),
        cancelHandsJob: () => Promise.resolve(),
        handsEndingTold: () => Promise.resolve(),
    });
    const host = new BrickHandsHost({
        orbit: o,
        run: 'r1',
        brick: () =>
            Promise.resolve({
                model: scripted,
                chat: {
                    say: (text: string) => void sent.push(text),
                    mark: async (what: string, _job: string, _id: string, steps?: number) => void marks.push([what, steps]),
                },
            }) as any,
        timing: { watchMs: 1e6, restMs: 60_000, beatMs: 1e6, retryMs: 10 },
    });
    hosts.push(host);
    scripted.script.push(...script);
    await host.say(where, 'make it');
    for (let i = 0; i < 100 && sent.length === 0; i++) await sleep(20);
    await sleep(200);
    await host.tick();
    await sleep(100);
    const labels = actions.filter((a) => a.action === 'progress').map((a) => String(a.label));
    return { marks, labels, sent };
}

describe('the line about the computer', () => {
    it('says done only when the Brick called it done', async () => {
        const { marks } = await after(run('touch a', 'Making the page'), send('Here it is.', true));
        expect(marks).toEqual([['done', 1]]);
    });

    it.each([
        ['a failure said in words', () => ({ content: 'I could not open the page, so nothing is made.' })],
        ['a question', () => ({ content: 'Should it be red or blue?' })],
        ['a last send not marked done', send('I could not open it.', false)],
    ])('stays quiet for %s', async (_name, ending) => {
        const { marks } = await after(run('touch a', 'Opening the page'), ending);
        expect(marks).toEqual([['ran', 1]]);
    });
});

describe('the words on the card', () => {
    it('are there for every step that works, and short enough to be kept', async () => {
        const { labels } = await after(run('touch a', 'Listening for the tempo'), run('touch b'), run('touch c', 'x'.repeat(300)), () => ({ content: 'ok.' }));
        expect(labels).toEqual(['Listening for the tempo', 'Running a command', 'x'.repeat(200)]);
    });
});
