/**
 * What the operators are told about file reading, so a problem on a bot server is seen (Sentry and the log) and not only found by
 * opening a page:
 *
 *  - Each read that ended in a crash, a timeout or a safety limit leaves one log line (how it ended, which reader, the file's size in a
 *    band, how long, how the process ended) and is counted. A crash, or a parser that could not start, is also a Sentry event, at most
 *    one in a while for each kind, saying how many more there were since.
 *  - On a timer, how long the bot server's one thread was held up (event-loop delay), its memory, what the parser pool holds, and how
 *    many reads ended each way are sent as metrics; a long delay is also a Sentry warning (at most one in a while).
 *
 * Counts, bands and the way a process ended only. Never a file's name, text or address, never a person, never what the parser process
 * printed (Node's own messages can quote the file).
 */
import type { LoadMeter } from './LoadMeter';
import type { ParserPool, ReadFailure } from './ParserPool';

export type { ReadFailure } from './ParserPool';

const MiB = 1024 * 1024;

/** Where the reports go: the bot server gives Sentry and the console, tests give a recorder. */
export interface WatchSink {
    log(message: string): void;
    /** A Sentry event (a warning): `message` is fixed text and everything else is in `details`. */
    warn(message: string, details: Record<string, unknown>): void;
    count(name: string, value: number, attributes: Record<string, string>): void;
    gauge(name: string, value: number, unit?: string): void;
}

export interface WatchSettings {
    /** How often the load is reported. */
    intervalMs: number;
    /** The least time between two Sentry events of the same kind. */
    eventEveryMs: number;
    /** A delay (p99 over a beat) from which the thread's being held up is a Sentry warning: 100 ms is where people begin to feel a lag (the RAIL guideline). */
    lagWarnMs: number;
    /** The worst single moment of a beat from which it is a warning too: one long freeze hardly moves a p99 (a 3 s freeze reads 0.2 ms at p99). */
    freezeWarnMs: number;
}

const DEFAULTS: WatchSettings = { intervalMs: 60_000, eventEveryMs: 10 * 60_000, lagWarnMs: 100, freezeWarnMs: 1000 };

/** A file's size as a band, so the exact size of someone's file is never written down. */
export function sizeBucket(bytes: number): string {
    const mib = bytes / MiB;
    if (mib < 1) return 'under 1 MiB';
    if (mib < 3) return '1-3 MiB';
    if (mib < 5) return '3-5 MiB';
    if (mib < 10) return '5-10 MiB';
    if (mib < 20) return '10-20 MiB';
    return 'over 20 MiB';
}

interface Gate {
    last: number;
    skipped: number;
}

export interface WatchDependencies {
    sink: WatchSink;
    /** Null where only failures are watched (tests). */
    meter: LoadMeter | null;
    pool: () => ParserPool;
    now?: () => number;
}

export class FileReadingWatch {
    private readonly settings: WatchSettings;
    private readonly gates = new Map<string, Gate>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private lastOutcomes: Record<string, number> = {};
    private lastRefused: Record<string, number> = {};

    constructor(
        private readonly deps: WatchDependencies,
        settings: Partial<WatchSettings> = {}
    ) {
        this.settings = { ...DEFAULTS, ...settings };
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    /** True when an event of this kind may be sent now; what was held back is counted and told with the next. */
    private allow(key: string): number | null {
        const now = this.now();
        const gate = this.gates.get(key);
        if (gate && now - gate.last < this.settings.eventEveryMs) {
            gate.skipped += 1;
            return null;
        }
        const skipped = gate?.skipped ?? 0;
        this.gates.set(key, { last: now, skipped: 0 });
        return skipped;
    }

    /** A read that crashed, timed out or hit a safety limit. */
    failure(failure: ReadFailure): void {
        const size = sizeBucket(failure.sizeBytes);
        const ended = failure.signal ? `signal ${failure.signal}` : failure.exitCode !== undefined && failure.exitCode !== null ? `exit code ${failure.exitCode}` : failure.phase === 'start' ? 'never started' : 'no exit code';
        this.deps.sink.log(`[FileReading] read ${failure.outcome}: ${failure.kind}, ${size}, ${failure.ms} ms, ${failure.phase === 'start' ? 'parser could not be started' : ended}`);
        this.deps.sink.count('file_reading.read_failed', 1, { outcome: failure.outcome, kind: failure.kind, phase: failure.phase ?? 'run' });
        if (failure.outcome !== 'crashed') return;
        const skipped = this.allow(`crash:${failure.phase ?? 'run'}`);
        if (skipped === null) return;
        this.deps.sink.warn(failure.phase === 'start' ? 'File reading: the parser process could not be started' : 'File reading: the parser process crashed', {
            outcome: failure.outcome,
            kind: failure.kind,
            size,
            ms: failure.ms,
            phase: failure.phase ?? 'run',
            exitCode: failure.exitCode ?? null,
            signal: failure.signal ?? null,
            alsoSinceLast: skipped,
        });
    }

    /** One beat of the report: the load now, and the reads since the last beat. */
    report(): void {
        const { sink } = this.deps;
        const stats = this.deps.pool().stats();
        const delay = this.deps.meter?.takeReportWindow();
        if (delay && delay.samples > 0) {
            sink.gauge('file_reading.event_loop_delay_p99_ms', delay.p99, 'millisecond');
            sink.gauge('file_reading.event_loop_delay_max_ms', delay.max, 'millisecond');
        }
        sink.gauge('file_reading.parser_running', stats.running);
        sink.gauge('file_reading.parser_waiting', stats.waiting);
        sink.gauge('file_reading.parser_held_bytes', stats.heldBytes, 'byte');
        sink.gauge('file_reading.server_rss_bytes', process.memoryUsage().rss, 'byte');
        for (const [outcome, total] of Object.entries(stats.outcomes)) {
            const added = total - (this.lastOutcomes[outcome] ?? 0);
            if (added > 0) sink.count('file_reading.reads', added, { outcome });
        }
        for (const [reason, total] of Object.entries(stats.refused)) {
            const added = total - (this.lastRefused[reason] ?? 0);
            if (added > 0) sink.count('file_reading.refused', added, { reason });
        }
        this.lastOutcomes = { ...stats.outcomes };
        this.lastRefused = { ...stats.refused };
        if (delay && (delay.p99 >= this.settings.lagWarnMs || delay.max >= this.settings.freezeWarnMs)) {
            const skipped = this.allow('lag');
            if (skipped !== null) {
                sink.warn('File reading: the bot server was held up', { p99Ms: delay.p99, maxMs: delay.max, samples: delay.samples, running: stats.running, waiting: stats.waiting, heldBytes: stats.heldBytes, alsoSinceLast: skipped });
            }
        }
    }

    start(): void {
        if (this.timer) return;
        // Baselines: what happened before the watch began is not reported as new
        const stats = this.deps.pool().stats();
        this.lastOutcomes = { ...stats.outcomes };
        this.lastRefused = { ...stats.refused };
        this.deps.meter?.takeReportWindow();
        this.timer = setInterval(() => {
            try {
                this.report();
            } catch (error) {
                // A beat that fails is lost, the next is tried
                this.deps.sink.log(`[FileReading] load report failed: ${(error as Error)?.name ?? 'error'}`);
            }
        }, this.settings.intervalMs);
        this.timer.unref?.();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }
}
