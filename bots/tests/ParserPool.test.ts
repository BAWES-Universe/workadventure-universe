/**
 * The parser pool (services/filereading/ParserPool): the door every heavy file read goes through. These tests run real child
 * processes (small programs in tests/fixtures/parser) to show what the limits do to a process that misbehaves, and a fake
 * executor to show the queue's rules without waiting on anything.
 */
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { childEnvironment, ParserPool, PoolRefusal, processExecutor, type Executor, type PoolConfig } from '../services/filereading/ParserPool';
import type { ReadJob } from '../services/filereading/types';

const JOB: ReadJob = { kind: 'word', mimeType: 'x', maxChars: 1000, timeLimitMs: 5000 };
const BYTES = new Uint8Array([1, 2, 3]);
// The memory tests need a real guard to stand on: the system's own (prlimit) or the watchdog that reads /proc (Linux)
const hasPrlimit = ['/usr/bin/prlimit', '/bin/prlimit'].some((path) => existsSync(path));
const hasWatchdog = existsSync('/proc/self/statm');
const fixture = (name: string) => join(__dirname, 'fixtures', 'parser', name);

function config(over: Partial<PoolConfig> & { executor: Executor }): PoolConfig {
    return {
        slots: 1,
        maxTickets: 8,
        maxPerOwner: 3,
        maxHeldBytes: 200 * 1024 * 1024,
        maxWaitMs: { interactive: 2000, background: 4000 },
        timeoutMs: 5000,
        ...over,
    };
}

/** An executor whose reads end when the test says. */
function gate() {
    const started: string[] = [];
    const waits: Array<() => void> = [];
    const executor: Executor = (job) => {
        started.push(job.mimeType);
        return new Promise((resolve) => waits.push(() => resolve({ type: 'document', text: job.mimeType, summary: '' })));
    };
    return { executor, started, finishOne: () => waits.shift()?.(), pending: () => waits.length };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('ParserPool admission and queue', () => {
    it('refuses at the door, with "busy", when too many tickets are out, and never reads on the calling thread', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxTickets: 2, maxPerOwner: 9 }));
        pool.admit({ owner: 'a', priority: 'interactive' });
        pool.admit({ owner: 'b', priority: 'interactive' });
        expect(() => pool.admit({ owner: 'c', priority: 'interactive' })).toThrow(PoolRefusal);
        expect(pool.stats().refused.queue_full).toBe(1);
    });

    it('limits what one person or bot may hold, so one cannot fill the queue', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxPerOwner: 2 }));
        pool.admit({ owner: 'storm', priority: 'background' });
        pool.admit({ owner: 'storm', priority: 'background' });
        expect(() => pool.admit({ owner: 'storm', priority: 'background' })).toThrow(/busy/);
        // Somebody else still gets in
        expect(() => pool.admit({ owner: 'other', priority: 'interactive' })).not.toThrow();
    });

    it('never refuses a person\'s own message with several files for the share kept for background reading', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxPerOwner: 2, maxTickets: 10, maxHeldBytes: 1024 * 1024 * 1024 }));
        for (let i = 0; i < 6; i++) expect(() => pool.admit({ owner: 'one-bot', priority: 'interactive', reserveBytes: 1024 })).not.toThrow();
    });

    it('lets ten small files of one message in on an idle pool, and holds each for what it really is', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxTickets: 16, maxPerOwner: 4 }));
        const tickets = Array.from({ length: 10 }, () => pool.admit({ owner: 'one-bot', priority: 'interactive' }));
        tickets.forEach((ticket) => ticket.setBytes(40 * 1024));
        expect(pool.stats().heldBytes).toBe(10 * 40 * 1024);
        tickets.forEach((ticket) => ticket.release());
        expect(pool.stats().heldBytes).toBe(0);
    });

    it('refuses a download part way when what has arrived no longer fits the pool, and gives it back', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxHeldBytes: 30 * 1024 * 1024 }));
        const a = pool.admit({ owner: 'a', priority: 'interactive' });
        const b = pool.admit({ owner: 'b', priority: 'interactive' });
        a.setBytes(20 * 1024 * 1024);
        expect(() => b.setBytes(15 * 1024 * 1024)).toThrow(/busy/);
        expect(pool.stats().refused.bytes_limit).toBe(1);
        b.release();
        a.release();
        expect(pool.stats().heldBytes).toBe(0);
    });

    it('holds the bytes of every ticket against a limit, from admission (before the download) until release', () => {
        const pool = new ParserPool(config({ executor: gate().executor, maxHeldBytes: 60 * 1024 * 1024 }));
        const first = pool.admit({ owner: 'a', priority: 'interactive', reserveBytes: 25 * 1024 * 1024 });
        pool.admit({ owner: 'b', priority: 'interactive', reserveBytes: 25 * 1024 * 1024 });
        expect(() => pool.admit({ owner: 'c', priority: 'interactive', reserveBytes: 25 * 1024 * 1024 })).toThrow(/busy/);
        expect(pool.stats().refused.bytes_limit).toBe(1);
        // A small file's real size frees its reservation for the next
        first.setBytes(1024);
        expect(() => pool.admit({ owner: 'c', priority: 'interactive', reserveBytes: 25 * 1024 * 1024 })).not.toThrow();
        first.release();
        expect(pool.stats().heldBytes).toBe(50 * 1024 * 1024);
    });

    it('runs one read at a time with one slot; the next starts when the first ends', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor }));
        const a = pool.admit({ owner: 'a', priority: 'interactive' });
        const b = pool.admit({ owner: 'b', priority: 'interactive' });
        const first = a.run({ ...JOB, mimeType: 'first' }, BYTES);
        const second = b.run({ ...JOB, mimeType: 'second' }, BYTES);
        await tick();
        expect(g.started).toEqual(['first']);
        expect(pool.stats()).toMatchObject({ running: 1, waiting: 1 });
        g.finishOne();
        await first;
        await tick();
        expect(g.started).toEqual(['first', 'second']);
        g.finishOne();
        await second;
        expect(pool.stats().outcomes.ok).toBe(2);
    });

    it('serves a reply someone waits for before a file being kept for later, but never starves the background reads', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor, maxTickets: 20, maxPerOwner: 20 }));
        const running = pool.admit({ owner: 'x', priority: 'interactive' }).run({ ...JOB, mimeType: 'running' }, BYTES);
        const later = pool.admit({ owner: 'k', priority: 'background' }).run({ ...JOB, mimeType: 'background' }, BYTES);
        const interactive = Array.from({ length: 6 }, (_, i) => pool.admit({ owner: `p${i}`, priority: 'interactive' }).run({ ...JOB, mimeType: `i${i}` }, BYTES));
        await tick();
        for (let i = 0; i < 8; i++) {
            g.finishOne();
            await tick();
        }
        await Promise.all([running, later, ...interactive]);
        // The first interactive reads go first; the background read is served before the last of them (a turn every few)
        expect(g.started[0]).toBe('running');
        expect(g.started.indexOf('background')).toBeGreaterThan(1);
        expect(g.started.indexOf('background')).toBeLessThan(g.started.length - 1);
    });

    it('takes turns between people of the same priority', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor, maxTickets: 20, maxPerOwner: 20 }));
        const jobs = [pool.admit({ owner: 'first', priority: 'interactive' }).run({ ...JOB, mimeType: 'f0' }, BYTES)];
        await tick();
        // One person queues three; another queues one after them: the other is served before the third of the first
        jobs.push(pool.admit({ owner: 'storm', priority: 'interactive' }).run({ ...JOB, mimeType: 's1' }, BYTES));
        jobs.push(pool.admit({ owner: 'storm', priority: 'interactive' }).run({ ...JOB, mimeType: 's2' }, BYTES));
        jobs.push(pool.admit({ owner: 'storm', priority: 'interactive' }).run({ ...JOB, mimeType: 's3' }, BYTES));
        jobs.push(pool.admit({ owner: 'quiet', priority: 'interactive' }).run({ ...JOB, mimeType: 'q1' }, BYTES));
        for (let i = 0; i < 6; i++) {
            g.finishOne();
            await tick();
        }
        await Promise.all(jobs);
        expect(g.started.indexOf('q1')).toBeLessThan(g.started.indexOf('s3'));
    });

    it('refuses a read that waited past its limit with "busy" instead of waiting without end', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor, maxWaitMs: { interactive: 60, background: 60 } }));
        const hold = pool.admit({ owner: 'a', priority: 'interactive' }).run(JOB, BYTES);
        const waiting = pool.admit({ owner: 'b', priority: 'interactive' });
        await expect(waiting.run(JOB, BYTES)).rejects.toMatchObject({ outcome: 'busy' });
        waiting.release();
        expect(pool.stats().refused.wait_exceeded).toBe(1);
        g.finishOne();
        await hold;
    });

    it('lets a Forget (abort) take a read out of the queue, and a released ticket never leaves a slot taken', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor }));
        const hold = pool.admit({ owner: 'a', priority: 'interactive' }).run(JOB, BYTES);
        const abort = new AbortController();
        const queued = pool.admit({ owner: 'b', priority: 'background' });
        const read = queued.run(JOB, BYTES, abort.signal);
        await tick();
        abort.abort();
        await expect(read).rejects.toMatchObject({ outcome: 'cancelled' });
        queued.release();
        g.finishOne();
        await hold;
        await tick();
        expect(pool.stats()).toMatchObject({ running: 0, waiting: 0, ticketsOut: 1 });
    });
});

describe('the parser process', () => {
    const MiB = 1024 * 1024;

    it('gives the process only the job and the file, and an environment with no secrets in it', async () => {
        process.env.BOT_SERVICE_TOKEN = 'secret-token-for-the-test';
        const exec = processExecutor({ script: fixture('echo.cjs'), timeoutMs: 5000 });
        const output = await exec(JOB, new Uint8Array(1234), {});
        delete process.env.BOT_SERVICE_TOKEN;
        const seen = JSON.parse(output.text!);
        expect(seen.fileBytes).toBe(1234);
        expect(seen.job.kind).toBe('word');
        expect(seen.env).not.toContain('BOT_SERVICE_TOKEN');
        expect(seen.env.every((name: string) => ['NODE_ENV', 'PATH', 'LC_CTYPE', 'PWD', 'SHLVL', '_', 'OLDPWD'].includes(name))).toBe(true);
    }, 20_000);

    it('ends a process that runs past its clock, and says it ran out of time (never "too big")', async () => {
        const exec = processExecutor({ script: fixture('spin.cjs'), timeoutMs: 700 });
        const started = Date.now();
        await expect(exec(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'timeout' });
        expect(Date.now() - started).toBeLessThan(5000);
    }, 20_000);

    it.skipIf(!hasPrlimit && !hasWatchdog)('ends a process that takes buffers past its memory limit', async () => {
        const exec = processExecutor({ script: fixture('hog.cjs'), timeoutMs: 15_000, memoryBytes: 256 * MiB, watchEveryMs: 25 });
        await expect(exec(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'safety_limit' });
    }, 30_000);

    it('ends a process that fills its heap past the limit', async () => {
        const exec = processExecutor({ script: fixture('hogHeap.cjs'), timeoutMs: 20_000, memoryBytes: 256 * MiB, watchEveryMs: 25 });
        await expect(exec(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'safety_limit' });
    }, 40_000);

    it.skipIf(!hasPrlimit)('holds the limit with the system alone (no watchdog) where the system has prlimit', async () => {
        const exec = processExecutor({ script: fixture('hog.cjs'), timeoutMs: 15_000, memoryBytes: 256 * MiB, watchEveryMs: 60_000 });
        await expect(exec(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'safety_limit' });
    }, 30_000);

    it('tells a crash from the other outcomes, and an unusable answer from a real one', async () => {
        await expect(processExecutor({ script: fixture('crash.cjs'), prlimitPath: null })(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'crashed' });
        await expect(processExecutor({ script: fixture('garbage.cjs') })(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'crashed' });
    }, 20_000);

    it('says how a crashed process ended, and that a parser that cannot start never started (no text from the process)', async () => {
        const crash = await processExecutor({ script: fixture('crash.cjs'), prlimitPath: null })(JOB, BYTES, {}).catch((e) => e);
        expect(crash.detail).toMatchObject({ phase: 'run', signal: 'SIGABRT' });
        expect(JSON.stringify(crash)).not.toContain('stack');
        const badFlag = await processExecutor({ script: fixture('echo.cjs'), prlimitPath: null, nodeArgs: ['--no-such-node-flag'] })(JOB, BYTES, {}).catch((e) => e);
        expect(badFlag).toMatchObject({ outcome: 'crashed', detail: { phase: 'run', exitCode: 9 } });
        const noProgram = await processExecutor({ script: fixture('echo.cjs'), prlimitPath: '/nonexistent/prlimit' })(JOB, BYTES, {}).catch((e) => e);
        expect(noProgram).toMatchObject({ outcome: 'crashed', detail: { phase: 'start' } });
    }, 20_000);

    it('stops a process that writes more than the output limit', async () => {
        const exec = processExecutor({ script: fixture('flood.cjs'), maxOutputBytes: 4 * MiB, timeoutMs: 10_000 });
        await expect(exec(JOB, BYTES, {})).rejects.toMatchObject({ outcome: 'safety_limit' });
    }, 20_000);

    it('ends the process when the read is cancelled', async () => {
        const abort = new AbortController();
        const exec = processExecutor({ script: fixture('spin.cjs'), timeoutMs: 10_000 });
        const read = exec(JOB, BYTES, { signal: abort.signal });
        setTimeout(() => abort.abort(), 150);
        await expect(read).rejects.toMatchObject({ outcome: 'cancelled' });
    }, 20_000);

    it('keeps the pool healthy afterwards: a small file is read right after the process before it was killed', async () => {
        const bad = processExecutor({ script: fixture('spin.cjs'), timeoutMs: 400 });
        const good = processExecutor({ script: fixture('slow.cjs'), timeoutMs: 5000 });
        let which = 0;
        const pool = new ParserPool(config({ executor: (job, bytes, control) => (which++ === 0 ? bad : good)(job, bytes, control) }));
        const first = pool.admit({ owner: 'a', priority: 'interactive' });
        await expect(first.run(JOB, BYTES)).rejects.toMatchObject({ outcome: 'timeout' });
        first.release();
        const second = pool.admit({ owner: 'a', priority: 'interactive' });
        await expect(second.run(JOB, BYTES)).resolves.toMatchObject({ text: 'slow done' });
        second.release();
        expect(pool.stats().outcomes).toMatchObject({ timeout: 1, ok: 1 });
        expect(pool.stats()).toMatchObject({ running: 0, ticketsOut: 0, heldBytes: 0 });
    }, 20_000);
});

describe('a read that has its slot keeps its bytes until it ends (CodeRabbit on #2207)', () => {
    it('letting go of the ticket while the file is being read does not free its bytes or let another file in over them', async () => {
        const g = gate();
        // room for one 25 MiB-sized read at a time
        const pool = new ParserPool(config({ executor: g.executor, maxTickets: 1, maxHeldBytes: 25 * 1024 * 1024 }));
        const first = pool.admit({ owner: 'a', priority: 'interactive' });
        first.setBytes(24 * 1024 * 1024);
        const read = first.run(JOB, BYTES);
        await tick();
        expect(g.started.length).toBe(1);
        first.release();
        // the read is still going: its bytes and its place are still held, so nobody else is admitted over them
        expect(pool.stats().heldBytes).toBe(24 * 1024 * 1024);
        expect(() => pool.admit({ owner: 'b', priority: 'interactive' })).toThrow(/busy/);
        g.finishOne();
        await read;
        // settled: given back
        expect(pool.stats().heldBytes).toBe(0);
        expect(pool.stats().ticketsOut).toBe(0);
        expect(() => pool.admit({ owner: 'b', priority: 'interactive' })).not.toThrow();
    });

    it('a read that only waits for a slot is still dropped at once when its ticket is released', async () => {
        const g = gate();
        const pool = new ParserPool(config({ executor: g.executor, maxTickets: 4 }));
        const running = pool.admit({ owner: 'a', priority: 'interactive' });
        const waiting = pool.admit({ owner: 'b', priority: 'interactive' });
        const first = running.run(JOB, BYTES);
        await tick();
        const second = waiting.run(JOB, BYTES);
        const caught = second.catch((error: unknown) => error);
        await tick();
        waiting.release();
        expect(await caught).toBeInstanceOf(PoolRefusal);
        expect(pool.stats().ticketsOut).toBe(1);
        g.finishOne();
        await first;
    });
});

describe('what the parser process is given to run with', () => {
    it('gets every number the reader would accept from the bot server, not only whole ones (1.5, 1e2, padded)', () => {
        const env = childEnvironment({ PATH: '/usr/bin', BOT_ZIP_MAX_MEMBER_MB: '1.5', BOT_ZIP_MAX_TOTAL_MB: '1e2', BOT_OFFICE_MAX_PART_MB: ' 64 ', BOT_ZIP_MAX_ENTRIES: '12abc', BOT_OFFICE_MAX_ENTRIES: '-5', BOT_ZIP_MAX_X: '1.5.5' });
        expect(env).toEqual({ NODE_ENV: 'production', PATH: '/usr/bin', BOT_ZIP_MAX_MEMBER_MB: '1.5', BOT_ZIP_MAX_TOTAL_MB: '100', BOT_OFFICE_MAX_PART_MB: '64' });
    });

    it('gets a number with a signed exponent in its plain form, so the child reads what the bot server read (1e+0 is 1 MiB, not the 5 MiB default)', () => {
        const env = childEnvironment({ PATH: '/usr/bin', BOT_ZIP_MAX_MEMBER_MB: '1e+0', BOT_ZIP_MAX_TOTAL_MB: '2.5E+1', BOT_OFFICE_MAX_PART_MB: '1', BOT_ZIP_MAX_ENTRIES: '5e+', BOT_OFFICE_MAX_ENTRIES: 'e+3' });
        expect(env).toEqual({ NODE_ENV: 'production', PATH: '/usr/bin', BOT_ZIP_MAX_MEMBER_MB: '1', BOT_ZIP_MAX_TOTAL_MB: '25', BOT_OFFICE_MAX_PART_MB: '1' });
    });

    it('gets the reader\'s own limit settings and nothing else of the bot server\'s environment', () => {
        const env = childEnvironment({
            PATH: '/usr/bin',
            BOT_SERVICE_TOKEN: 'secret',
            BOT_ZIP_MAX_MEMBER_MB: '1',
            BOT_OFFICE_MAX_TOTAL_MB: '64',
            BOT_ZIP_MAX_ENTRIES: 'not a number',
            BOT_ZIP_READING: 'off',
        });
        expect(env).toEqual({ NODE_ENV: 'production', PATH: '/usr/bin', BOT_ZIP_MAX_MEMBER_MB: '1', BOT_OFFICE_MAX_TOTAL_MB: '64' });
    });
});
