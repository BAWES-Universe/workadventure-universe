/** The loop's own rules, against a scripted model and a pretend computer: the trial's steering checks, on the real loop. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHands, type BrickHandsOptions } from '../../ai/hands/BrickHands';
import { unsupported } from '../../ai/hands/facts';
import { MemoryRecord, type HandsModel, type HandsFile, type StepComputer, type Turn } from '../../ai/hands/types';
import { FakeComputer } from './FakeComputer';

type Reply = { content?: string; calls?: [string, Record<string, unknown>][]; delayMs?: number; tooLong?: boolean };

class ScriptedModel implements HandsModel {
    script: ((turns: any[]) => Reply)[] = [];
    readonly seen: any[][] = [];

    async *stream(
        _system: string,
        turns: Turn[],
        _tools: unknown[],
        signal: AbortSignal,
    ): ReturnType<HandsModel['stream']> extends AsyncIterable<infer C> ? AsyncGenerator<C> : never {
        this.seen.push(JSON.parse(JSON.stringify(turns)));
        const reply: Reply = this.script.shift()?.(turns) ?? { content: 'done' };
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, reply.delayMs ?? 0);
            signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('aborted'))), { once: true });
        });
        if (reply.content) yield { content: reply.content, done: false };
        if (reply.calls)
            yield {
                content: '',
                done: false,
                toolCalls: reply.calls.map(([name, args], i) => ({ id: `c${this.seen.length}_${i}`, name, arguments: JSON.stringify(args) })),
            };
        yield { content: '', done: true, metadata: { truncated: reply.tooLong === true } };
    }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results = (turns: any[]) => turns.filter((t) => t.role === 'tool').map((t) => t.content as string);

const computers: FakeComputer[] = [];
afterEach(async () => {
    for (const computer of computers.splice(0)) await computer.close();
});

function make(more: Partial<BrickHandsOptions> & { wrap?: (computer: FakeComputer) => StepComputer } = {}) {
    const computer = new FakeComputer();
    computers.push(computer);
    const model = new ScriptedModel();
    const record = more.record ?? new MemoryRecord();
    const sent: { at: number; text: string; files: HandsFile[] }[] = [];
    const brick = new BrickHands({
        model,
        record,
        chat: { say: (text, files) => void sent.push({ at: Date.now(), text, files }) },
        ...more,
        computer: more.wrap ? more.wrap(computer) : computer,
    });
    return { computer, model, record, sent, brick, at: (path: string) => computer.path(path) };
}

const measured = {
    sha256: 'x',
    seconds: 168,
    sections: (
        [
            [0, 140, 96, true],
            [140, 168, 144, false],
        ] as const
    ).map(([from, to, bpm, sure]) => ({ from, to, tempo: { bpm, sure, note: 'could also be counted as 72' }, level_db: {}, hits: {} })),
    tempo_changes: [],
    key: { sure: false, note: 'could be D minor or Bb major' },
};
const scripts = {
    measureSong: `console.log(${JSON.stringify(JSON.stringify(measured))})`,
    // Stands in for the browser: a page with the word BROKEN in it has a fault
    openPage: `import { readFileSync } from "node:fs"; const { page } = JSON.parse(Buffer.from(process.argv[2], "base64")); console.log(JSON.stringify({ problems: readFileSync(page, "utf8").includes("BROKEN") ? ["phone: nothing played"] : [], seen: {}, pictures: [] }))`,
};

describe('the Brick with its computer: the loop', () => {
    it('checks a file before the Brick is told it has it, and a message that arrives mid-command stops the next call', async () => {
        const t = make();
        t.model.script = [
            () => ({
                calls: [
                    ['run', { command: 'sleep 1' }],
                    ['run', { command: 'touch too-late' }],
                ],
            }),
            (turns) => ({ calls: [['mark_message', { id: /\[message (m\w+)\] blue/.exec(JSON.stringify(turns.at(-1)))![1], mark: 'changed course' }]] }),
        ];
        t.brick.say('make a page', [{ name: 'a.bin', bytes: Buffer.from('hello') }]);
        await sleep(500);
        t.brick.say('blue');
        await t.brick.idle();
        expect(existsSync(t.at('too-late'))).toBe(false);
        expect(results(t.model.seen.at(-1)!).join('\n')).toMatch(/a new message arrived first/);
        expect(JSON.stringify(t.model.seen[0])).toMatch(/copied to your computer at .* and checked/);
    }, 20_000);

    it('Stop ends a running command and everything it started', async () => {
        const t = make();
        t.model.script = [() => ({ calls: [['run', { command: '(sleep 3; touch survived) & sleep 30' }]] })];
        t.brick.say('wait');
        await sleep(700);
        const before = Date.now();
        t.brick.stop();
        await t.brick.idle();
        expect(Date.now() - before).toBeLessThan(2000);
        await sleep(3000);
        expect(existsSync(t.at('survived'))).toBe(false);
    }, 20_000);

    it('cuts a long answer for a new message, and puts an unmarked message to the model again', async () => {
        const t = make();
        t.model.script = [() => ({ content: 'long', delayMs: 3000 }), () => ({ content: 'noted' }), () => ({ content: 'again' })];
        t.brick.say('tell me a story');
        await sleep(300);
        t.brick.say('shorter please');
        await t.brick.idle();
        expect(t.sent.some((s) => s.text === 'long')).toBe(false);
        expect(JSON.stringify(t.model.seen.at(-1))).toMatch(/Mark these messages before you finish/);
    }, 20_000);

    it('does not hold the first word for a computer that is slow to answer, and says when the file is really there', async () => {
        const awakeAt = Date.now() + 4000;
        const t = make({
            wrap: (computer) => ({
                step: async (id, action) => {
                    while (Date.now() < awakeAt) await sleep(100);
                    return computer.step(id, action);
                },
            }),
        });
        t.model.script = [() => ({ content: 'Starting now.' }), () => ({ content: 'Got it.' })];
        t.brick.say('analyse this', [{ name: 'a.bin', bytes: Buffer.from('hello') }]);
        await t.brick.idle();
        expect(t.sent[0].at).toBeLessThan(awakeAt);
        expect(JSON.stringify(t.model.seen[0])).toMatch(/NOT on your computer yet/);
        expect(JSON.stringify(t.model.seen[1].at(-1))).toMatch(/and checked/);
        // no model call is spent on waiting
        expect(t.model.seen.length).toBe(2);
    }, 20_000);

    it('a later session knows what was said and where files came from', async () => {
        const first = make();
        first.brick.say('analyse this', [{ name: 'a.bin', bytes: Buffer.from('hello') }]);
        await first.brick.idle();
        const again = make({ record: first.record, remembers: true });
        again.brick.say('what is there?');
        await again.brick.idle();
        expect(JSON.stringify(again.model.seen.at(-1))).toMatch(/the person: analyse this.*a\.bin.*from message m/);
    }, 20_000);

    it('thinking that hits the length limit does not end the work', async () => {
        const t = make();
        t.model.script = [() => ({ tooLong: true }), () => ({ content: 'Here it is.' })];
        t.brick.say('make it');
        await t.brick.idle();
        expect(t.sent.at(-1)!.text).toBe('Here it is.');
        expect(JSON.stringify(t.model.seen.at(-1))).toMatch(/too long and was cut off/);
    });

    it('keeps two pictures in sight together, and stops the very same look taken over and over', async () => {
        const t = make();
        writeFileSync(t.at('a.png'), 'a');
        writeFileSync(t.at('b.png'), 'b');
        const look = (name: string) => () => ({ calls: [['read_file', { path: name }]] as [string, Record<string, unknown>][] });
        t.model.script = [look('a.png'), look('b.png'), look('a.png'), look('a.png'), look('a.png'), () => ({ content: 'Both are fine.' })];
        t.brick.say('compare them');
        await t.brick.idle();
        const pictures = (turns: any[]) => turns.filter((x) => Array.isArray(x.content)).length;
        expect(pictures(t.model.seen[2])).toBe(2);
        expect(pictures(t.model.seen.at(-1)!)).toBe(4);
        expect(results(t.model.seen.at(-1)!).at(-1)).toMatch(/exactly this three times/);
    }, 20_000);

    it('after Stop the model is told whose choice it was, and the same command does not start again by itself', async () => {
        const t = make();
        const loop = 'for i in 1 2 3 4 5 6 7 8 9; do echo x >> beats; sleep 0.2; done';
        t.model.script = [
            () => ({ calls: [['run', { command: loop, background: true }]] }),
            () => ({ content: 'It is running.' }),
            () => ({ calls: [['run', { command: loop }]] }),
            () => ({ content: 'Left alone.' }),
        ];
        t.brick.say('run the loop');
        await sleep(700);
        t.brick.stop();
        await t.brick.idle();
        await sleep(100);
        const beats = readFileSync(t.at('beats'), 'utf8').length;
        t.brick.say('what is two and two?');
        await t.brick.idle();
        expect(JSON.stringify(t.model.seen.at(-1))).toMatch(/The person pressed Stop at .*their choice.*This work is over: “run the loop”/);
        expect(results(t.model.seen.at(-1)!).at(-1)).toMatch(/exactly what the person stopped/);
        expect(readFileSync(t.at('beats'), 'utf8').length).toBe(beats);
    }, 20_000);

    it('a message sent right after Stop is new work and is answered', async () => {
        const t = make();
        t.model.script = [() => ({ calls: [['run', { command: 'sleep 20' }]] }), () => ({ content: 'Lima.' })];
        t.brick.say('wait');
        await sleep(500);
        t.brick.stop();
        await sleep(5);
        t.brick.say('capital of Peru?');
        await t.brick.idle();
        expect(t.sent.map((s) => s.text)).toEqual(['Stopped. What I was doing is not finished.', 'Lima.']);
    }, 20_000);

    it('runs nothing from Take over until Hand back, then carries on with what is unfinished', async () => {
        const t = make();
        t.model.script = [
            () => ({
                calls: [
                    ['run', { command: 'sleep 20' }],
                    ['run', { command: 'touch next-page' }],
                ],
            }),
            () => ({ content: 'Done.' }),
        ];
        t.brick.say('open all the pages');
        await sleep(500);
        t.brick.stop('taken over');
        await sleep(300);
        const quiet = t.model.seen.length;
        const steps = t.computer.steps.length;
        await sleep(500);
        expect(t.model.seen.length).toBe(quiet);
        expect(t.computer.steps.length).toBe(steps);
        t.brick.carryOn();
        await t.brick.idle();
        const last = results(t.model.seen.at(-1)!);
        expect(last.at(-2)).toMatch(/^INTERRUPTED before it finished, because the person took over/);
        // the rest of that list was not run "because it had started"
        expect(last.at(-1)).toMatch(/^Not run: the person took over/);
        expect(existsSync(t.at('next-page'))).toBe(false);
        expect(JSON.stringify(t.model.seen.at(-1)!.at(-1))).toMatch(/handed the computer back to you.*not finished yet: “open all the pages”/);
    }, 20_000);

    it('drops the rest of a list when Take over and Hand back both came during it, and still says it was interrupted', async () => {
        const t = make();
        t.model.script = [
            () => ({
                calls: [
                    ['run', { command: 'sleep 20' }],
                    ['run', { command: 'touch stale' }],
                ],
            }),
            () => ({ content: 'Done.' }),
        ];
        t.brick.say('open the pages');
        await sleep(500);
        t.brick.stop('taken over');
        t.brick.carryOn();
        await t.brick.idle();
        expect(existsSync(t.at('stale'))).toBe(false);
        expect(JSON.stringify(t.model.seen.at(-1)!.at(-1))).toMatch(/handed the computer back to you/);
    }, 20_000);

    it('copies a file that was on its way when the person took over only after Hand back', async () => {
        const holding = { on: true };
        const t = make({
            wrap: (computer) => ({
                step: async (id, action) => {
                    while (action.kind === 'setup' && holding.on) await sleep(50);
                    return computer.step(id, action);
                },
            }),
        });
        t.model.script = [() => ({ content: 'Starting.' }), () => ({ content: 'Here.' })];
        t.brick.say('read this', [{ name: 'a.bin', bytes: Buffer.from('hello') }]);
        await sleep(3000);
        t.brick.stop('taken over');
        holding.on = false;
        await sleep(300);
        t.brick.carryOn();
        await t.brick.idle();
        expect(readFileSync(t.at(/inbox\/m\w+\/a\.bin/.exec(JSON.stringify(t.model.seen.at(-1)))![0]), 'utf8')).toBe('hello');
    }, 20_000);

    it('lets only what was measured go out as fact; a page is checked when made, repaired, then sent', async () => {
        const t = make({ scripts });
        const songAt = (turns: any[]) => /copied to your computer at (\S+\.mp3)/.exec(JSON.stringify(turns))![1];
        t.model.script = [
            (turns) => ({
                calls: [
                    ['make_page', { path: 'p.html', content: '<audio src=song.mp3> BROKEN 96 BPM, then 72 BPM', files: [songAt(turns)], song: songAt(turns) }],
                ],
            }),
            () => ({ calls: [['repair_page', { path: 'p.html', changes: [{ old: 'BROKEN 96 BPM, then 72 BPM', new: '96 BPM' }] }]] }),
            () => ({ calls: [['run', { command: 'touch polishing' }]] }),
            () => ({ calls: [['send', { text: 'It drops to 72 BPM at the end.', files: ['p.html'], last: true }]] }),
            () => ({ content: 'The key of D minor runs all through.' }),
            () => ({
                calls: [
                    [
                        'send',
                        { text: 'It runs at 96 BPM and the beat changes at 2:20. I am not sure if the end is 144 or 72 BPM.', files: ['p.html'], last: true },
                    ],
                ],
            }),
        ];
        t.brick.say('make a page', [{ name: 'song.mp3', bytes: Buffer.from('song') }]);
        await t.brick.idle();
        const said = results(t.model.seen.at(-1)!);
        expect(said[0]).toMatch(/CHECK FOUND FAULTS:\n- phone: nothing played\n- It states 72 BPM as a fact/);
        expect(said[1]).toMatch(/CHECK PASSED/);
        expect(said[2]).toMatch(/passed its check and the person is waiting/);
        expect(said[3]).toMatch(/Not sent\. It states 72 BPM/);
        expect(JSON.stringify(t.model.seen.at(-1))).toMatch(/Your words were not shown.*D minor/);
        expect(t.sent.length).toBe(1);
        // the song goes with its page
        expect(t.sent[0].files.map((f) => f.name)).toEqual(['p.html', 'song.mp3']);
        expect(existsSync(t.at('polishing'))).toBe(false);
    }, 30_000);

    it('checks a page again when it changed behind the check, and repairs a working page once at most', async () => {
        const t = make({ scripts });
        t.model.script = [
            () => ({ calls: [['make_page', { path: 'q.html', content: 'fine' }]] }),
            () => ({ calls: [['send', { text: 'Here.', files: ['q.html'] }]] }),
            () => ({
                calls: [
                    ['run', { command: 'echo BROKEN >> q.html' }],
                    ['send', { text: 'Better.', files: ['q.html'], last: true }],
                ],
            }),
            () => ({ content: 'Left as it was.' }),
        ];
        t.brick.say('a page');
        await t.brick.idle();
        expect(results(t.model.seen.at(-1)!).at(-1)).toMatch(/Not sent\. CHECK FOUND FAULTS/);

        t.model.script = [
            () => ({ calls: [['make_page', { path: 'q.html', content: 'fine' }]] }),
            () => ({ calls: [['repair_page', { path: 'q.html', changes: [{ old: 'fine', new: 'nicer' }] }]] }),
            () => ({ calls: [['repair_page', { path: 'q.html', changes: [{ old: 'nicer', new: 'nicest' }] }]] }),
            () => ({ calls: [['send', { text: 'Here.', files: ['q.html'], last: true }]] }),
        ];
        t.brick.say('again');
        await t.brick.idle();
        expect(t.sent.at(-1)!.files[0].bytes.toString()).toBe('nicer');
    }, 30_000);

    it('writes a large file in several steps and checks the whole', async () => {
        const t = make();
        const bytes = Buffer.alloc(2 * 1024 * 1024 + 7, 3);
        t.brick.say('keep this', [{ name: 'big.bin', bytes }]);
        await t.brick.idle();
        expect(t.computer.steps.filter((s) => s.action.kind === 'put').length).toBe(3);
        expect(readFileSync(t.at(/inbox\/m\w+\/big\.bin/.exec(JSON.stringify(t.model.seen.at(-1)))![0])).equals(bytes)).toBe(true);
    }, 20_000);

    it('holds what may be said about a song against what was measured', () => {
        const song = [measured as any];
        const cases: [string, boolean][] = [
            ['It holds 96 BPM.', true],
            ['0:00-2:20 - 96 BPM', true],
            ['1:10 / 72 BPM', false],
            ['96–144 BPM', false],
            ['bpm: 96, x', true],
            ['bpm: 128', false],
            ['About 144 BPM, though it could also be 72 BPM.', true],
            ['The breakdown starts at 1:15.', false],
            ['The rhythm changes at 2:20.', true],
            ['It is 2:48 long.', true],
            ['We meet at 1:15.', true],
            ['in D minor', false],
            ['a minor fix in the code', true],
        ];
        for (const [text, fine] of cases) expect(unsupported(text, song).length === 0, text).toBe(fine);
    });

    it('stops working when Orbit says another server has the job', async () => {
        const { StepRefused } = await import('../../ai/hands/types');
        const t = make({
            wrap: (computer) => ({
                step: async (id, action) => {
                    if (action.kind === 'run') throw new StepRefused('superseded');
                    return computer.step(id, action);
                },
            }),
        });
        t.model.script = [() => ({ calls: [['run', { command: 'echo hi' }]] })];
        t.brick.say('go');
        await t.brick.idle();
        expect(t.model.seen.length).toBe(1);
        expect(t.sent).toEqual([]);
    });
});
