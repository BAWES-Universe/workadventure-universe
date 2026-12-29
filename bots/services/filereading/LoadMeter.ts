/**
 * What a bot server's load looks like while it reads files: how long its one thread is held up (the event loop's delay, which is
 * what every conversation and voice call on it waits for), how much memory it holds, and what the parser pool did. Counts and
 * timings only: never a file's name, text or address, never a person.
 */
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { ParserPool, type PoolStats } from './ParserPool';

const NS_PER_MS = 1e6;
/** The beat the delay is measured on: the histogram counts all of it, so what is past it is the delay. */
const BEAT_MS = 10;

export interface LoadSnapshot {
    takenAt: string;
    uptimeSeconds: number;
    /** Milliseconds the thread was held up past its 10 ms beat, since the last reset. */
    eventLoopDelayMs: { p50: number; p95: number; p99: number; max: number; samples: number };
    memoryBytes: { rss: number; heapUsed: number; external: number; arrayBuffers: number };
    parser: PoolStats;
}

export class LoadMeter {
    private static meter: LoadMeter | null = null;

    /** The bot server's meter, started on first use. */
    static shared(): LoadMeter {
        if (!LoadMeter.meter) LoadMeter.meter = new LoadMeter();
        return LoadMeter.meter;
    }

    private histogram: IntervalHistogram;
    /** What the timed report to the operators reads: its own window, so a harness's reset and the report never reset each other. */
    private reportHistogram: IntervalHistogram;

    constructor(private readonly pool: () => ParserPool = () => ParserPool.shared()) {
        this.histogram = monitorEventLoopDelay({ resolution: 10 });
        this.histogram.enable();
        this.reportHistogram = monitorEventLoopDelay({ resolution: 10 });
        this.reportHistogram.enable();
    }

    /** The thread's delay since the last time this was asked, and a new window begins. */
    takeReportWindow(): LoadSnapshot['eventLoopDelayMs'] {
        const delay = LoadMeter.delayOf(this.reportHistogram);
        this.reportHistogram.reset();
        return delay;
    }

    private static delayOf(h: IntervalHistogram): LoadSnapshot['eventLoopDelayMs'] {
        const past = (ns: number) => Math.max(0, Math.round((ns / NS_PER_MS - BEAT_MS) * 10) / 10);
        return { p50: past(h.percentile(50)), p95: past(h.percentile(95)), p99: past(h.percentile(99)), max: past(h.max), samples: h.count };
    }

    /** The load now. `reset` starts a new window for the event loop's delay (a harness reads one window per run). */
    snapshot(reset = false): LoadSnapshot {
        const h = this.histogram;
        const usage = process.memoryUsage();
        const delay = LoadMeter.delayOf(h);
        if (reset) h.reset();
        return {
            takenAt: new Date().toISOString(),
            uptimeSeconds: Math.round(process.uptime()),
            eventLoopDelayMs: delay,
            memoryBytes: { rss: usage.rss, heapUsed: usage.heapUsed, external: usage.external, arrayBuffers: usage.arrayBuffers },
            parser: this.pool().stats(),
        };
    }

    stop(): void {
        this.histogram.disable();
        this.reportHistogram.disable();
    }
}
