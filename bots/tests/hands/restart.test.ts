/** A restart, or Orbit or the chat away, in the middle of work: nothing said is lost, and finished work is not done again. */
import { describe, expect, it } from 'vitest';
import { BrickHands } from '../../ai/hands/BrickHands';
import { backedOnly } from '../../ai/hands/facts';
import { OrbitComputer, OrbitRecord } from '../../ai/hands/orbit';
import { model, orbit, server, sleep, type FakeOrbit } from './orbitHarness';

const at0 = Date.now();
const put = (o: FakeOrbit, list: [string, Record<string, unknown>][]) =>
    list.forEach(([kind, data], i) => o.record.set(i + 1, { n: i + 1, at: at0 + i, kind, data }));
const msg = (id: string, text: string, files: unknown[] = []): [string, Record<string, unknown>] => ['message', { id, text, files }];
const song = (sha: string, bpm: number, path: string) => ({
    sha256: sha,
    seconds: 100,
    path,
    sections: [{ from: 0, to: 100, tempo: { bpm, sure: true }, level_db: { low: 1, middle: 1, high: 1 }, hits: { low: 1, middle: 1, high: 1 } }],
    tempo_changes: [],
    key: { key: 'C major', sure: true },
});

describe('the loop after a restart or an outage', () => {
    it('R1 a message that came as the last work ended is still asked after a restart', async () => {
        const o = orbit();
        put(o, [msg('m1', 'first'), ['work', {}], msg('m2', 'BUILD-IT'), ['rest', {}], ['work', {}]]);
        const s = await server(o);
        await s.brick.takeUp(s.steps);
        await s.brick.idle();
        expect(JSON.stringify(s.model.seen[0])).toMatch(/not finished yet: [^.]*BUILD-IT/);
    }, 20_000);
    it('R2 Stop pressed while nothing ran, then new work, then a restart: the new work goes on', async () => {
        const o = orbit();
        const first = await server(o);
        first.model.script.push(
            () => ({ content: 'Hello.' }),
            () => ({ calls: [['run', { command: 'sleep 3' }]] }),
        );
        first.brick.say('hi');
        await first.brick.idle();
        first.brick.stop();
        first.brick.say('BUILD-IT');
        await sleep(400);
        await first.record.flush();
        o.job.ownerEpoch = 2;
        const s = await server(o);
        await s.brick.takeUp(s.steps);
        await s.brick.idle();
        console.log(
            'R2 sent',
            s.sent.map((x) => x.text),
            'models',
            s.model.seen.length,
        );
        expect(s.sent.map((x) => x.text).join()).not.toMatch(/Stopped/);
        expect(JSON.stringify(s.model.seen[0] ?? '')).toMatch(/not finished yet: [^.]*BUILD-IT/);
        await first.brick.idle();
    }, 20_000);
    it('R2b Stop, then a new message before "Stopped" was said, then a restart', async () => {
        const o = orbit();
        put(o, [
            msg('m1', 'first'),
            ['work', {}],
            ['control', { how: 'stopped' }],
            msg('m2', 'BUILD-IT'),
            ['stopped', {}],
            ['sent', { id: 'o1', text: 'Stopped.', files: [] }],
        ]);
        const s = await server(o);
        await s.brick.takeUp(s.steps);
        await s.brick.idle();
        expect(JSON.stringify(s.model.seen[0] ?? '')).toMatch(/not finished yet: [^.]*BUILD-IT/);
    }, 20_000);
    it('R3 a message written down before the word that work began', async () => {
        const o = orbit();
        put(o, [msg('m1', 'BUILD-IT')]);
        const s = await server(o);
        await s.brick.takeUp(s.steps);
        await s.brick.idle();
        expect(s.model.seen.length).toBeGreaterThan(0);
    }, 20_000);
    it('R4 the chat fails once: the answer still arrives', async () => {
        const o = orbit();
        const job = { botId: 'b', jobId: 'job-12345678', epoch: 1, generation: 1 };
        const record = new OrbitRecord(o, job, [], 10);
        const m = model();
        const sent: string[] = [];
        let fails = 1;
        const brick = new BrickHands({
            model: m,
            computer: new OrbitComputer(o, job),
            record,
            chat: {
                say: (text) => {
                    if (fails-- > 0) throw new Error('chat 503');
                    sent.push(text);
                },
            },
            timing: { retryMs: 10 },
        });
        m.script.push(() => ({ content: 'THE ANSWER' }));
        brick.say('q');
        await brick.idle();
        await record.flush();
        const again = await (async () => {
            o.job.ownerEpoch = 2;
            const s = await server(o);
            await s.brick.takeUp(s.steps);
            await s.brick.idle();
            return s.sent.map((x) => x.text);
        })();
        console.log(
            'R4',
            sent,
            again,
            record.entries.map((e) => e.kind),
        );
        expect([...sent, ...again].join()).toMatch(/THE ANSWER/);
    }, 20_000);
    it("R5 the next day the measured tempo of yesterday's song may be said", async () => {
        const o = orbit();
        o.earlier = [
            { n: 2, at: at0, kind: 'file', data: { path: 'inbox/m0/night.mp3', sha256: 'a'.repeat(64), from: 'message m0' } },
            { n: 3, at: at0, kind: 'measured', data: song('a'.repeat(64), 120, 'inbox/m0/night.mp3') },
        ];
        const s = await server(o);
        s.model.script.push(() => ({ content: 'Your song is 120 BPM.' }));
        s.brick.say('how fast was my song from yesterday?');
        await s.brick.idle();
        console.log(
            'R5',
            s.sent.map((x) => x.text),
            s.record.entries.filter((e) => e.kind === 'not_shown'),
        );
        expect(s.sent[0]?.text).toBe('Your song is 120 BPM.');
    }, 20_000);
    for (const [name, status, data] of [
        ['401', 401, { error: 'Unauthorized' }],
        ['429', 429, { error: 'Too many' }],
        ['a proxy 404 during a deploy', 404, {}],
        ['413', 413, {}],
    ] as const)
        it(`R6 the record outlives one answer of ${name}`, async () => {
            const o = orbit();
            const real = o.computerHands.bind(o);
            let n = 1;
            o.computerHands = (id, route, send) =>
                (route === 'record' && 'body' in send && n-- > 0 ? Promise.resolve({ status, data: { ...data } }) : real(id, route, send)) as never;
            const s = await server(o);
            s.brick.say('KEEP-ME');
            await s.brick.idle();
            await s.record.flush();
            expect([...o.record.values()].map((e) => e.kind)).toEqual(expect.arrayContaining(['message', 'work', 'rest']));
        }, 20_000);
    it('R7 one page written thirty times is not thirty lines next day', async () => {
        const o = orbit();
        o.earlier = Array.from({ length: 30 }, (_, i) => ({
            n: i + 1,
            at: at0 + i,
            kind: 'file',
            data: { path: 'work/index.html', sha256: String(i).padStart(64, '0'), from: 'written by the Brick' },
        }));
        const s = await server(o);
        s.brick.say('hi');
        await s.brick.idle();
        const times = JSON.stringify(s.model.seen[0]).split('work/index.html').length - 1;
        expect(times).toBe(1);
    }, 20_000);
    it('R8 words that lose a sentence keep their lines', () => {
        const text = 'Here it is:\n- Page is live\n- It runs at 99 BPM.\n- Colours are blue';
        const out = backedOnly(text, [song('a'.repeat(64), 120, 'x/night.mp3') as never]);
        expect(out).toBe('Here it is:\n- Page is live\n- Colours are blue');
    });
    it('R9 the end of the work reaches Orbit when Orbit was away for a while', async () => {
        const o = orbit();
        const s = await server(o);
        s.model.script.push(() => {
            o.down = true;
            return { content: 'Done.' };
        });
        s.brick.say('q');
        await s.brick.idle();
        await sleep(400);
        o.down = false;
        await sleep(1500);
        expect([...o.record.values()].map((e) => e.kind)).toContain('rest');
    }, 20_000);
    it('R10 a pressed Pause while the server was down', async () => {
        const o = orbit();
        put(o, [msg('m1', 'BUILD-IT'), ['work', {}], ['control', { how: 'taken over' }]]);
        const s = await server(o); // handed back while the server was down
        await s.brick.takeUp(s.steps);
        await sleep(500);
        s.brick.carryOn();
        await s.brick.idle();
        expect(JSON.stringify(s.model.seen[0])).toMatch(/BUILD-IT/);
    }, 20_000);

    it('lets the job in Orbit win over the record for a button pressed while the server was down', async () => {
        const handedBack = orbit();
        put(handedBack, [msg('m1', 'BUILD-IT'), ['work', {}], ['control', { how: 'taken over' }]]);
        const a = await server(handedBack);
        await a.brick.takeUp(a.steps, 'go');
        await a.brick.idle();
        expect(JSON.stringify(a.model.seen[0])).toMatch(/BUILD-IT/);

        const paused = orbit();
        put(paused, [msg('m1', 'BUILD-IT'), ['work', {}]]);
        const b = await server(paused);
        await b.brick.takeUp(b.steps, 'paused');
        await sleep(100);
        expect(b.model.seen.length).toBe(0);
        b.brick.carryOn();
        await b.brick.idle();
        expect(b.model.seen.length).toBeGreaterThan(0);

        const stopped = orbit();
        put(stopped, [msg('m1', 'BUILD-IT'), ['work', {}]]);
        const c = await server(stopped);
        await c.brick.takeUp(c.steps, 'stopped');
        await c.brick.idle();
        expect(c.model.seen.length).toBe(0);
        expect(c.sent.map((x) => x.text).join()).toMatch(/Stopped/);
    }, 20_000);
    it('keeps words the chat would not take, and says nothing is at rest until they are there', async () => {
        const o = orbit();
        const job = { botId: 'b', jobId: 'job-12345678', epoch: 1, generation: 1 };
        const record = new OrbitRecord(o, job, [], 10);
        const scripted = model();
        const sent: string[] = [];
        let away = true;
        const chat = {
            say: (text: string) => {
                if (away) throw new Error('chat 503');
                sent.push(text);
            },
        };
        const brick = new BrickHands({ model: scripted, computer: new OrbitComputer(o, job), record, chat, timing: { retryMs: 5 } });
        scripted.script.push(() => ({ content: 'THE ANSWER' }));
        brick.say('q');
        await brick.idle();
        expect(record.entries.some((e) => e.kind === 'rest')).toBe(false);
        away = false;
        await sleep(600);
        expect(sent).toEqual(['THE ANSWER']);
        expect(record.entries.at(-1)!.kind).toBe('rest');
    }, 20_000);
});
