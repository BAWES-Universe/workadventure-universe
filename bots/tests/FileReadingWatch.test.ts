import { describe, expect, it, vi } from 'vitest';
import { FileReadingWatch, sizeBucket, type ReadFailure, type WatchSink } from '../services/filereading/FileReadingWatch';
import { ParserPool, PoolRefusal, type PoolConfig } from '../services/filereading/ParserPool';
import { LoadMeter } from '../services/filereading/LoadMeter';

const MiB = 1024 * 1024;

function sink() {
    const calls = { log: [] as string[], warn: [] as Array<{ message: string; details: Record<string, unknown> }>, count: [] as Array<[string, number, Record<string, string>]>, gauge: [] as Array<[string, number, string | undefined]> };
    const value: WatchSink = {
        log: (message) => calls.log.push(message),
        warn: (message, details) => calls.warn.push({ message, details }),
        count: (name, amount, attributes) => calls.count.push([name, amount, attributes]),
        gauge: (name, amount, unit) => calls.gauge.push([name, amount, unit]),
    };
    return { calls, value };
}

function poolWith(executor: PoolConfig['executor'], extra: Partial<PoolConfig> = {}): ParserPool {
    return new ParserPool({
        slots: 1,
        maxTickets: 16,
        maxPerOwner: 4,
        maxHeldBytes: 200 * MiB,
        maxWaitMs: { interactive: 5000, background: 5000 },
        timeoutMs: 45_000,
        executor,
        ...extra,
    });
}

const failure = (over: Partial<ReadFailure> = {}): ReadFailure => ({ outcome: 'crashed', kind: 'spreadsheet', sizeBytes: 3.4 * MiB, ms: 812, phase: 'run', exitCode: 1, signal: null, ...over });

describe('what a failed read leaves behind', () => {
    it('writes one plain line with the outcome, reader, rounded size, time and how it ended', () => {
        const s = sink();
        const watch = new FileReadingWatch({ sink: s.value, meter: null, pool: () => poolWith(async () => ({ type: 'document', summary: '' })) });
        watch.failure(failure({ signal: 'SIGSEGV', exitCode: null }));
        expect(s.calls.log).toHaveLength(1);
        const line = s.calls.log[0];
        expect(line).toContain('crashed');
        expect(line).toContain('spreadsheet');
        expect(line).toContain('3-5 MiB');
        expect(line).toContain('812 ms');
        expect(line).toContain('SIGSEGV');
    });

    it('rounds the size to a band, so the exact size is never written', () => {
        expect(sizeBucket(10)).toBe('under 1 MiB');
        expect(sizeBucket(3.4 * MiB)).toBe('3-5 MiB');
        expect(sizeBucket(24.9 * MiB)).toBe('over 20 MiB');
    });

    it('counts every failure, and tells Sentry about a crash or a parser that could not start, once in a while', () => {
        const s = sink();
        let now = 1_000_000;
        const watch = new FileReadingWatch({ sink: s.value, meter: null, pool: () => poolWith(async () => ({ type: 'document', summary: '' })), now: () => now }, { eventEveryMs: 60_000 });
        watch.failure(failure());
        watch.failure(failure());
        watch.failure(failure({ phase: 'start', exitCode: null }));
        // Two crashes in a minute are one event; the one that could not start is its own
        expect(s.calls.warn.map((w) => w.details.phase)).toEqual(['run', 'start']);
        expect(s.calls.count.filter(([name]) => name === 'file_reading.read_failed')).toHaveLength(3);
        now += 61_000;
        watch.failure(failure());
        expect(s.calls.warn).toHaveLength(3);
        // What was left out since the last event is said
        expect(s.calls.warn[2].details.alsoSinceLast).toBe(1);
    });

    it('gives Sentry no file name, text or address: only counts, bands and the way it ended', () => {
        const s = sink();
        const watch = new FileReadingWatch({ sink: s.value, meter: null, pool: () => poolWith(async () => ({ type: 'document', summary: '' })) });
        watch.failure(failure());
        const sent = JSON.stringify([s.calls.warn, s.calls.count, s.calls.log]);
        expect(sent).not.toMatch(/https?:|\.xlsx|\.docx|\.zip|secret/i);
        expect(Object.keys(s.calls.warn[0].details).sort()).toEqual(['alsoSinceLast', 'exitCode', 'kind', 'ms', 'outcome', 'phase', 'signal', 'size'].sort());
    });

    it('does not make a Sentry event of a timeout or a limit, only of a crash (they are counted and logged)', () => {
        const s = sink();
        const watch = new FileReadingWatch({ sink: s.value, meter: null, pool: () => poolWith(async () => ({ type: 'document', summary: '' })) });
        watch.failure(failure({ outcome: 'timeout' }));
        watch.failure(failure({ outcome: 'safety_limit' }));
        expect(s.calls.warn).toHaveLength(0);
        expect(s.calls.log).toHaveLength(2);
        expect(s.calls.count.map(([, , a]) => a.outcome)).toEqual(['timeout', 'safety_limit']);
    });
});

describe('the pool reports to its watch', () => {
    const job = { kind: 'spreadsheet', mimeType: 'x', maxChars: 100, timeLimitMs: 1000 } as const;

    async function readWith(executor: PoolConfig['executor'], bytes = 3 * MiB) {
        const seen: ReadFailure[] = [];
        const pool = poolWith(executor, { onFailure: (f) => seen.push(f) });
        const ticket = pool.admit({ owner: 'a', priority: 'interactive' });
        ticket.setBytes(bytes);
        await ticket.run(job, new Uint8Array(0), undefined).catch(() => undefined);
        ticket.release();
        return seen;
    }

    it('reports a crash with how it ended, and a read that could not start as the start phase', async () => {
        const crash = await readWith(async () => {
            throw new PoolRefusal('crashed', 'the file reader stopped without an answer', { phase: 'run', exitCode: 139, signal: null });
        });
        expect(crash).toHaveLength(1);
        expect(crash[0]).toMatchObject({ outcome: 'crashed', kind: 'spreadsheet', phase: 'run', exitCode: 139 });
        expect(crash[0].sizeBytes).toBe(3 * MiB);
        const start = await readWith(async () => {
            throw new PoolRefusal('crashed', 'the file reader could not be started', { phase: 'start' });
        });
        expect(start[0].phase).toBe('start');
    });

    it('reports a timeout and a limit, and an unexpected error as a crash', async () => {
        expect((await readWith(async () => { throw new PoolRefusal('timeout', 't'); }))[0].outcome).toBe('timeout');
        expect((await readWith(async () => { throw new PoolRefusal('safety_limit', 'l'); }))[0].outcome).toBe('safety_limit');
        expect((await readWith(async () => { throw new Error('boom'); }))[0].outcome).toBe('crashed');
    });

    it('reports a limit the reader itself answered with (a ZIP over its bounds), not an invalid or unsupported file', async () => {
        const limit = await readWith(async () => ({ type: 'document', summary: 's', outcome: 'safety_limit' }));
        expect(limit.map((f) => f.outcome)).toEqual(['safety_limit']);
        const invalid = await readWith(async () => { throw new PoolRefusal('invalid', 'not a spreadsheet'); });
        const unsupported = await readWith(async () => { throw new PoolRefusal('unsupported', 'old .doc'); });
        expect([...invalid, ...unsupported]).toEqual([]);
    });

    it('does not report a read that was cancelled, a busy pool or a plain success', async () => {
        expect(await readWith(async () => { throw new PoolRefusal('cancelled', 'c'); })).toEqual([]);
        expect(await readWith(async () => ({ type: 'document', summary: 'ok' }))).toEqual([]);
    });

    it('is never broken by a watch that throws', async () => {
        const pool = poolWith(async () => { throw new PoolRefusal('crashed', 'x'); }, { onFailure: () => { throw new Error('sink down'); } });
        const ticket = pool.admit({ owner: 'a', priority: 'interactive' });
        await expect(ticket.run(job, new Uint8Array(0))).rejects.toMatchObject({ outcome: 'crashed' });
        ticket.release();
        expect(pool.stats().running).toBe(0);
    });
});

describe('the load report to Sentry', () => {
    function meterWith(p99: number, max: number, samples = 100) {
        return { takeReportWindow: vi.fn(() => ({ p50: 0, p95: p99 / 2, p99, max, samples })), snapshot: vi.fn() } as unknown as LoadMeter;
    }

    it('sends event-loop delay, memory and the parser line on each beat', () => {
        const s = sink();
        const pool = poolWith(async () => ({ type: 'document', summary: '' }));
        const watch = new FileReadingWatch({ sink: s.value, meter: meterWith(12, 40), pool: () => pool });
        watch.report();
        const names = s.calls.gauge.map(([name]) => name);
        expect(names).toEqual(expect.arrayContaining(['file_reading.event_loop_delay_p99_ms', 'file_reading.event_loop_delay_max_ms', 'file_reading.parser_running', 'file_reading.parser_waiting', 'file_reading.parser_held_bytes', 'file_reading.server_rss_bytes']));
        expect(s.calls.gauge.find(([name]) => name === 'file_reading.event_loop_delay_p99_ms')?.[1]).toBe(12);
    });

    it('sends how many reads ended each way, and how many were turned away, since the last beat', async () => {
        const s = sink();
        const pool = poolWith(async () => ({ type: 'document', summary: 'ok' }));
        const watch = new FileReadingWatch({ sink: s.value, meter: meterWith(1, 2), pool: () => pool });
        const ticket = pool.admit({ owner: 'a', priority: 'interactive' });
        await ticket.run({ kind: 'pdf', mimeType: 'x', maxChars: 1, timeLimitMs: 1 }, new Uint8Array(0));
        ticket.release();
        watch.report();
        const reads = s.calls.count.filter(([name]) => name === 'file_reading.reads');
        expect(reads).toEqual([['file_reading.reads', 1, { outcome: 'ok' }]]);
        s.calls.count.length = 0;
        watch.report();
        expect(s.calls.count).toEqual([]);
    });

    it('raises one warning when the thread was held up for long, not on every beat, and says what held it up', () => {
        const s = sink();
        let now = 5_000_000;
        const pool = poolWith(async () => ({ type: 'document', summary: '' }));
        const watch = new FileReadingWatch({ sink: s.value, meter: meterWith(250, 900), pool: () => pool, now: () => now }, { eventEveryMs: 600_000 });
        watch.report();
        now += 60_000;
        watch.report();
        expect(s.calls.warn).toHaveLength(1);
        expect(s.calls.warn[0].details).toMatchObject({ p99Ms: 250, maxMs: 900 });
        now += 600_000;
        watch.report();
        expect(s.calls.warn).toHaveLength(2);
    });

    it('raises the warning for one long freeze too: the worst moment reaching a second, though the p99 saw almost nothing', () => {
        const s = sink();
        const watch = new FileReadingWatch({ sink: s.value, meter: meterWith(0.2, 2999), pool: () => poolWith(async () => ({ type: 'document', summary: '' })) });
        watch.report();
        expect(s.calls.warn).toHaveLength(1);
        expect(s.calls.warn[0].details).toMatchObject({ p99Ms: 0.2, maxMs: 2999 });
        const below = sink();
        new FileReadingWatch({ sink: below.value, meter: meterWith(0.2, 999), pool: () => poolWith(async () => ({ type: 'document', summary: '' })) }).report();
        expect(below.calls.warn).toEqual([]);
    });

    it('stays quiet when the delay is small', () => {
        const s = sink();
        const watch = new FileReadingWatch({ sink: s.value, meter: meterWith(8, 30), pool: () => poolWith(async () => ({ type: 'document', summary: '' })) });
        watch.report();
        expect(s.calls.warn).toEqual([]);
    });

    it('starts and stops its timer, and a beat that throws does not stop it', () => {
        vi.useFakeTimers();
        try {
            const s = sink();
            const meter = meterWith(1, 2);
            const watch = new FileReadingWatch({ sink: s.value, meter, pool: () => poolWith(async () => ({ type: 'document', summary: '' })) }, { intervalMs: 10_000 });
            watch.start();
            // (starting takes one reading to begin the first window)
            (meter.takeReportWindow as unknown as ReturnType<typeof vi.fn>).mockClear();
            (meter.takeReportWindow as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => { throw new Error('once'); });
            vi.advanceTimersByTime(10_000);
            vi.advanceTimersByTime(10_000);
            expect(meter.takeReportWindow).toHaveBeenCalledTimes(2);
            watch.stop();
            vi.advanceTimersByTime(30_000);
            expect(meter.takeReportWindow).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});
