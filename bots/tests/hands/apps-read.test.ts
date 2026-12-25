/** Apps inside the loop: the tests of the third review (game f8c272f1). */
import { afterEach, describe, expect, it } from 'vitest';
import { BrickHands } from '../../ai/hands/BrickHands';
import { MemoryRecord } from '../../ai/hands/types';
import { FakeComputer } from './FakeComputer';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const computers: FakeComputer[] = [];
afterEach(async () => {
    for (const c of computers.splice(0)) await c.close();
});
const fn = (name: string) => ({ type: 'function' as const, function: { name } });
function make(run: (n: string, a: any, s: AbortSignal) => Promise<string>, record = new MemoryRecord(), more: any = {}) {
    const computer = new FakeComputer();
    computers.push(computer);
    const seen: any[][] = [],
        sent: string[] = [],
        script: ((t: any[]) => any)[] = [],
        tools: string[][] = [],
        systems: string[] = [];
    const model: any = {
        async *stream(sys: string, turns: any[], offered: any[], signal: AbortSignal) {
            seen.push(JSON.parse(JSON.stringify(turns)));
            tools.push(offered.map((t) => t.function.name));
            systems.push(sys);
            const r = script.shift()?.(turns) ?? { content: 'done' };
            await sleep(5);
            if (signal.aborted) throw new Error('aborted');
            if (r.content) yield { content: r.content, done: false };
            if (r.calls)
                yield {
                    content: '',
                    done: false,
                    toolCalls: r.calls.map(([name, args]: any, i: number) => ({ id: `c${seen.length}_${i}`, name, arguments: JSON.stringify(args) })),
                };
            yield { content: '', done: true, metadata: {} };
        },
    };
    const brick = new BrickHands({
        model,
        record,
        computer,
        chat: { say: (t: string) => void sent.push(t) },
        extra: { tools: [fn('gmail_send'), fn('calendar_events')], run },
        ...more,
    } as any);
    return { brick, seen, sent, script, record, tools, systems };
}
const results = (turns: any[]) =>
    turns
        .filter((t) => t.role === 'tool')
        .map((t) => t.content as string)
        .join('\n');
/** An App call that takes `ms` and, like the real one, ends with "aborted" when its signal does. */
const app = (ms: number, log: string[]) => (n: string, _a: any, s: AbortSignal) =>
    new Promise<string>((ok, no) => {
        log.push(`start ${n}`);
        const t = setTimeout(() => (log.push(`end ${n}`), ok('sent ok')), ms);
        s.addEventListener('abort', () => (clearTimeout(t), log.push(`cut ${n}`), no(new Error('This operation was aborted'))), { once: true });
    });

describe('Apps inside the loop', () => {
    it('A1 a new message does not cut an App action that is being sent', async () => {
        const log: string[] = [];
        const t = make(app(600, log));
        t.script.push(() => ({ calls: [['gmail_send', { to: 'x' }]] }));
        t.brick.say('send the mail');
        await sleep(250);
        t.brick.say('and thanks');
        await t.brick.idle();
        expect(log).toEqual(['start gmail_send', 'end gmail_send']);
    }, 15_000);
    it('A2 Stop during an App action: the model hears that it may have gone through, never only "failed"', async () => {
        const log: string[] = [];
        const t = make(app(3000, log));
        t.script.push(() => ({ calls: [['gmail_send', { to: 'x' }]] }));
        t.brick.say('send the mail');
        await sleep(250);
        t.brick.stop();
        await t.brick.idle();
        t.brick.say('did it go?');
        await t.brick.idle();
        expect(results(t.seen.at(-1)!)).toMatch(/may have|unknown|not known|check/i);
    }, 15_000);
    it('A3 Stop answers at once although an App ignores it', async () => {
        const t = make(() => new Promise((ok) => setTimeout(() => ok('late'), 6000)));
        t.script.push(() => ({ calls: [['calendar_events', {}]] }));
        t.brick.say('x');
        await sleep(250);
        const at = Date.now();
        t.brick.stop();
        await t.brick.idle();
        expect(Date.now() - at).toBeLessThan(2000);
    }, 15_000);
    it('A4 while the person holds the screen, an App that does not touch it still works', async () => {
        const log: string[] = [];
        const t = make(app(10, log));
        t.script.push(() => ({ calls: [['run', { command: 'sleep 5' }]] }));
        t.brick.say('build');
        await sleep(400);
        t.brick.stop('taken over');
        await sleep(200);
        t.script.length = 0;
        t.script.push(
            () => ({ calls: [['calendar_events', {}]] }),
            () => ({ content: 'Two today.' }),
        );
        t.brick.say('what is on today?');
        await sleep(800);
        expect(log).toContain('end calendar_events');
    }, 15_000);
    it('A5 what an App answered is not kept in the record', async () => {
        const t = make(() => Promise.resolve('Subject: your blood test results; code 991122'));
        t.script.push(() => ({ calls: [['calendar_events', {}]] }));
        t.brick.say('x');
        await t.brick.idle();
        expect(JSON.stringify(t.record.entries.filter((e) => e.kind !== 'result'))).not.toMatch(/991122/);
    }, 15_000);
    it('A6 an App action cut by a restart is told as unknown after it', async () => {
        const record = new MemoryRecord();
        const t = make(() => new Promise(() => undefined), record);
        t.script.push(() => ({ calls: [['gmail_send', { to: 'x' }]] }));
        t.brick.say('send the mail');
        await sleep(250);
        t.brick.close();
        const again = new MemoryRecord();
        again.entries.push(...JSON.parse(JSON.stringify(record.entries.filter((e) => e.kind !== 'result'))));
        const u = make(() => Promise.resolve('sent'), again, { stepPrefix: 'r2' });
        await u.brick.takeUp([], 'go');
        await u.brick.idle();
        expect(JSON.stringify(u.seen[0])).toMatch(/gmail_send/);
    }, 15_000);
    it('A6b an App action that went through before a restart is told after it', async () => {
        const record = new MemoryRecord();
        let calls = 0;
        const t = make(() => (calls++, Promise.resolve('sent ok')), record);
        t.script.push(
            () => ({ calls: [['gmail_send', { to: 'x' }]] }),
            () => ({ calls: [['run', { command: 'sleep 5' }]] }),
        );
        t.brick.say('send the mail, then build the page');
        await sleep(600);
        t.brick.close();
        expect(calls).toBe(1);
        const again = new MemoryRecord();
        again.entries.push(...JSON.parse(JSON.stringify(record.entries.filter((e) => e.kind !== 'result'))));
        const u = make(() => Promise.resolve('sent'), again, { stepPrefix: 'r2' });
        await u.brick.takeUp([], 'go');
        await u.brick.idle();
        expect(JSON.stringify(u.seen[0])).toMatch(/gmail_send/);
    }, 15_000);
});
