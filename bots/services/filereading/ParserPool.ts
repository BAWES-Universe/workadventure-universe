/**
 * One shared door for everything heavy a bot server reads from a file (Word, spreadsheets, presentations, ZIP archives, PDFs).
 *
 * Why it exists: a bot server runs every bot on one main thread, and a large file read on that thread stops every conversation and
 * voice call on it until it is done. So a file is never read there. It goes through this pool, which
 *
 *  1. ADMITS it first: before a file is downloaded or held in memory, a ticket is taken. A ticket is refused (plainly, as "busy")
 *     when too many are out, when one person or bot holds too many, or when the bytes they hold together would be too many.
 *     Nothing waits without a bound, and nothing is read on the main thread when the pool is full.
 *  2. QUEUES it for a parser slot (one to begin with), interactive reads (a reply someone is waiting for) before background ones
 *     (keeping a file for later), with fair turns between people and a bound on how long anything waits.
 *  3. RUNS it in a process of its own, ended for each file: its memory limit is the operating system's (prlimit, where the
 *     system has it) with the heap flag and a watchdog on the process's real size as well, a clock limit, an environment with no
 *     secrets in it, and one input and one output. It is killed the moment it passes a limit, whatever it was doing.
 *
 * What happened to a read is always one of a short list of outcomes (busy, timeout, safety_limit, crashed, unsupported, invalid,
 * cancelled), never guessed: a timeout is not called "too big" unless a size limit was really reached.
 *
 * The pool keeps counts and timings only, never a file's name, text or address.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { READ_LIMITS } from './limits';
import type { ReadJob, ReadOutcome, ReadOutput, ReaderKind } from './types';

export type Priority = 'interactive' | 'background';

/** How a read that did not finish ended, for whoever watches the server: never the file's name or text, never what the process said. */
export interface RefusalDetail {
    /** Whether the parser process never started, or started and did not finish. */
    phase?: 'start' | 'run';
    exitCode?: number | null;
    signal?: string | null;
}

/** A read that did not give an answer, as the operators are told of it (counts and bands only). */
export interface ReadFailure extends RefusalDetail {
    outcome: 'crashed' | 'timeout' | 'safety_limit';
    kind: ReaderKind;
    sizeBytes: number;
    ms: number;
}

/** Why the pool did not read a file. `outcome` is what the person is told about. */
export class PoolRefusal extends Error {
    constructor(
        public readonly outcome: ReadOutcome,
        message: string,
        public readonly detail: RefusalDetail = {}
    ) {
        super(message);
        this.name = 'PoolRefusal';
    }
}

/** What runs a read. The parser process in production; tests give another. */
export type Executor = (job: ReadJob, bytes: Uint8Array, control: { signal?: AbortSignal; onRss?: (bytes: number) => void }) => Promise<ReadOutput>;

export interface PoolConfig {
    /** Reads running at once. One to begin with: a second is admitted only after measuring concurrent loads. */
    slots: number;
    /** Tickets out at once (waiting for a slot, downloading or running). */
    maxTickets: number;
    /** Tickets one person or bot may hold. */
    maxPerOwner: number;
    /** The bytes all tickets may hold together (what is reserved at admission, then what is really held). */
    maxHeldBytes: number;
    /** The longest a ticket waits for a slot, by priority. */
    maxWaitMs: Record<Priority, number>;
    /** A read's clock limit. */
    timeoutMs: number;
    executor: Executor;
    /** Told of each read that ended in a crash, a timeout or a safety limit (the operators' log and Sentry). Never given text or names; never allowed to break a read. */
    onFailure?: (failure: ReadFailure) => void;
}

const MiB = 1024 * 1024;

function envNumber(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback;
}

/** The largest file the bot server downloads (BotClient and FileParser.fetchBuffer), reserved when a ticket is taken. */
export const DOWNLOAD_CAP_BYTES = 25 * MiB;
/** What a ticket holds before its file starts to arrive: the file's size is not known, and it is added to as the file comes in. */
export const ADMIT_RESERVE_BYTES = 1 * MiB;

export interface PoolStats {
    slots: number;
    running: number;
    waiting: number;
    ticketsOut: number;
    heldBytes: number;
    /** Reads finished, by how they ended. */
    outcomes: Record<string, number>;
    /** Tickets refused at the door, by why. */
    refused: Record<string, number>;
    /** How long reads waited for a slot, milliseconds. */
    waitMs: { count: number; p50: number; p95: number; max: number };
    /** How long reads ran, milliseconds. */
    runMs: { count: number; p50: number; p95: number; max: number };
    /** The largest the parser process was seen to be, bytes. */
    peakChildRssBytes: number;
}

function percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function summarize(samples: number[]): { count: number; p50: number; p95: number; max: number } {
    const sorted = [...samples].sort((a, b) => a - b);
    return { count: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted[sorted.length - 1] ?? 0 };
}

interface Waiter {
    ticket: Ticket;
    enqueuedAt: number;
    grant: () => void;
    fail: (error: PoolRefusal) => void;
    timer?: ReturnType<typeof setTimeout>;
}

export class Ticket {
    private released = false;
    private waiter: Waiter | null = null;
    /** @internal Set while the read has a slot and is being read: what it holds is kept until it settles, whoever lets go of the ticket. */
    active = false;

    constructor(
        private readonly pool: ParserPool,
        readonly owner: string,
        readonly priority: Priority,
        public heldBytes: number
    ) {}

    /** What the file's bytes come to, as they arrive or once they are all here: what is held follows it, up or down. Refuses ('busy') when the pool cannot hold that much. */
    setBytes(bytes: number): void {
        this.pool.resize(this, bytes);
    }

    /** Wait for a slot and read the file there. */
    run(job: ReadJob, bytes: Uint8Array, signal?: AbortSignal): Promise<ReadOutput> {
        if (this.released) return Promise.reject(new PoolRefusal('cancelled', 'the read was already released'));
        return this.pool.execute(this, job, bytes, signal);
    }

    release(): void {
        if (this.released) return;
        this.released = true;
        this.pool.free(this);
    }

    /** @internal */
    get isReleased(): boolean {
        return this.released;
    }
    /** @internal */
    set queued(waiter: Waiter | null) {
        this.waiter = waiter;
    }
    /** @internal */
    get queued(): Waiter | null {
        return this.waiter;
    }
}

export class ParserPool {
    private static sharedPool: ParserPool | null = null;

    /** The one pool of this bot server, made on first use. */
    static shared(): ParserPool {
        if (!ParserPool.sharedPool) ParserPool.sharedPool = new ParserPool(ParserPool.configFromEnvironment());
        return ParserPool.sharedPool;
    }

    /** Tests give their own pool (never used by the bot server). */
    static useForTests(pool: ParserPool | null): void {
        ParserPool.sharedPool = pool;
    }

    static configFromEnvironment(): PoolConfig {
        return {
            // One slot to begin with; a second only after the concurrent-load evidence is reviewed
            slots: envNumber('BOT_PARSER_SLOTS', 1, 1, 4),
            maxTickets: envNumber('BOT_PARSER_MAX_QUEUE', 16, 1, 256),
            maxPerOwner: envNumber('BOT_PARSER_MAX_PER_OWNER', 4, 1, 64),
            maxHeldBytes: envNumber('BOT_PARSER_MAX_HELD_MB', 200, 25, 2048) * MiB,
            maxWaitMs: {
                interactive: envNumber('BOT_PARSER_WAIT_INTERACTIVE_MS', 20_000, 1000, 600_000),
                background: envNumber('BOT_PARSER_WAIT_BACKGROUND_MS', 120_000, 1000, 3_600_000),
            },
            timeoutMs: envNumber('BOT_PARSER_TIMEOUT_MS', 45_000, 2000, 600_000),
            executor: processExecutor(),
        };
    }

    private tickets = new Set<Ticket>();
    private perOwner = new Map<string, number>();
    private waiting: Waiter[] = [];
    private running = 0;
    private held = 0;
    /** Which turn each owner last had, so people take turns. */
    private lastTurn = new Map<string, number>();
    private turn = 0;
    private interactiveStreak = 0;
    private readonly outcomes: Record<string, number> = {};
    private readonly refusals: Record<string, number> = {};
    private waits: number[] = [];
    private runs: number[] = [];
    private peakRss = 0;

    constructor(readonly config: PoolConfig) {}

    /**
     * Take a ticket before downloading a file. Refuses at once (PoolRefusal 'busy') when the pool is full, never waits here.
     * A small first reserve is held, and grows with the bytes as they arrive (`setBytes`), so ten small files in one message
     * never use up what one big one could.
     */
    admit(request: { owner: string; priority: Priority; reserveBytes?: number }): Ticket {
        const reserve = Math.max(1, request.reserveBytes ?? ADMIT_RESERVE_BYTES);
        const refuse = (why: string): never => {
            this.refusals[why] = (this.refusals[why] ?? 0) + 1;
            throw new PoolRefusal('busy', 'the file reader is busy right now');
        };
        if (this.tickets.size >= this.config.maxTickets) return refuse('queue_full');
        // Only files kept in the background are held to a share each: a person's own message with several files is never refused for
        // that, only for the pool as a whole being full
        if (request.priority === 'background' && (this.perOwner.get(request.owner) ?? 0) >= this.config.maxPerOwner) return refuse('owner_limit');
        if (this.held + reserve > this.config.maxHeldBytes) return refuse('bytes_limit');
        const ticket = new Ticket(this, request.owner, request.priority, reserve);
        this.tickets.add(ticket);
        this.perOwner.set(request.owner, (this.perOwner.get(request.owner) ?? 0) + 1);
        this.held += reserve;
        return ticket;
    }

    /** @internal */
    resize(ticket: Ticket, bytes: number): void {
        if (ticket.isReleased || !this.tickets.has(ticket)) return;
        // (up to twice the download cap: putting a download together from its chunks holds the file twice for a moment, and the pool is told so)
        const next = Math.max(1, Math.min(bytes, DOWNLOAD_CAP_BYTES * 2));
        const delta = next - ticket.heldBytes;
        if (delta > 0 && this.held + delta > this.config.maxHeldBytes) {
            this.refusals.bytes_limit = (this.refusals.bytes_limit ?? 0) + 1;
            throw new PoolRefusal('busy', 'the file reader is busy right now');
        }
        this.held += delta;
        ticket.heldBytes = next;
    }

    /** @internal */
    free(ticket: Ticket): void {
        // A read that has its slot is still using its bytes: its ticket is let go of when it settles (a read that only waits is dropped at once)
        if (ticket.active) return;
        if (!this.tickets.delete(ticket)) return;
        this.held -= ticket.heldBytes;
        const left = (this.perOwner.get(ticket.owner) ?? 1) - 1;
        if (left <= 0) this.perOwner.delete(ticket.owner);
        else this.perOwner.set(ticket.owner, left);
        const waiter = ticket.queued;
        if (waiter) {
            this.dropWaiter(waiter);
            waiter.fail(new PoolRefusal('cancelled', 'the read was cancelled'));
        }
    }

    private dropWaiter(waiter: Waiter): void {
        if (waiter.timer) clearTimeout(waiter.timer);
        const at = this.waiting.indexOf(waiter);
        if (at >= 0) this.waiting.splice(at, 1);
        waiter.ticket.queued = null;
    }

    /** @internal */
    async execute(ticket: Ticket, job: ReadJob, bytes: Uint8Array, signal?: AbortSignal): Promise<ReadOutput> {
        if (signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
        const queuedAt = Date.now();
        await new Promise<void>((resolve, reject) => {
            const waiter: Waiter = { ticket, enqueuedAt: queuedAt, grant: resolve, fail: reject };
            ticket.queued = waiter;
            waiter.timer = setTimeout(() => {
                this.dropWaiter(waiter);
                this.refusals.wait_exceeded = (this.refusals.wait_exceeded ?? 0) + 1;
                reject(new PoolRefusal('busy', 'the file reader stayed busy too long'));
            }, this.config.maxWaitMs[ticket.priority]);
            signal?.addEventListener(
                'abort',
                () => {
                    if (ticket.queued === waiter) {
                        this.dropWaiter(waiter);
                        reject(new PoolRefusal('cancelled', 'the read was cancelled'));
                    }
                },
                { once: true }
            );
            this.waiting.push(waiter);
            this.pump();
        });
        this.waits.push(Date.now() - queuedAt);
        if (this.waits.length > 500) this.waits.shift();
        const startedAt = Date.now();
        let outcome: string = 'ok';
        let detail: RefusalDetail = {};
        ticket.active = true;
        try {
            const output = await this.config.executor(job, bytes, {
                signal,
                onRss: (rss) => {
                    if (rss > this.peakRss) this.peakRss = rss;
                },
            });
            outcome = output.outcome ?? 'ok';
            return output;
        } catch (error) {
            outcome = error instanceof PoolRefusal ? error.outcome : 'crashed';
            if (error instanceof PoolRefusal) detail = error.detail;
            throw error;
        } finally {
            this.running -= 1;
            // Settled: what a released ticket held while it ran is given back now
            ticket.active = false;
            if (ticket.isReleased) this.free(ticket);
            this.outcomes[outcome] = (this.outcomes[outcome] ?? 0) + 1;
            if (outcome === 'crashed' || outcome === 'timeout' || outcome === 'safety_limit') {
                this.tellFailure({ outcome, kind: job.kind, sizeBytes: ticket.heldBytes, ms: Date.now() - startedAt, phase: detail.phase ?? 'run', exitCode: detail.exitCode, signal: detail.signal });
            }
            this.runs.push(Date.now() - startedAt);
            if (this.runs.length > 500) this.runs.shift();
            this.pump();
        }
    }

    /** What the watch is told is only what ended a read and how big the file was in a band: and a watch that fails is never the read's trouble. */
    private tellFailure(failure: ReadFailure): void {
        try {
            this.config.onFailure?.(failure);
        } catch {
            /* the report is lost, the read is not */
        }
    }

    /** Give free slots to the next waiters: interactive first, people in turn, a background read now and then so none starves. */
    private pump(): void {
        while (this.running < this.config.slots && this.waiting.length > 0) {
            const interactive = this.waiting.filter((waiter) => waiter.ticket.priority === 'interactive');
            const background = this.waiting.filter((waiter) => waiter.ticket.priority === 'background');
            const pool = interactive.length > 0 && (background.length === 0 || this.interactiveStreak < 4) ? interactive : background;
            this.interactiveStreak = pool === interactive ? this.interactiveStreak + 1 : 0;
            let next = pool[0];
            for (const waiter of pool) {
                const mine = this.lastTurn.get(waiter.ticket.owner) ?? -1;
                const best = this.lastTurn.get(next.ticket.owner) ?? -1;
                if (mine < best || (mine === best && waiter.enqueuedAt < next.enqueuedAt)) next = waiter;
            }
            this.dropWaiter(next);
            this.lastTurn.set(next.ticket.owner, this.turn++);
            if (this.lastTurn.size > 500) this.lastTurn.delete(this.lastTurn.keys().next().value as string);
            this.running += 1;
            next.grant();
        }
    }

    stats(): PoolStats {
        return {
            slots: this.config.slots,
            running: this.running,
            waiting: this.waiting.length,
            ticketsOut: this.tickets.size,
            heldBytes: this.held,
            outcomes: { ...this.outcomes },
            refused: { ...this.refusals },
            waitMs: summarize(this.waits),
            runMs: summarize(this.runs),
            peakChildRssBytes: this.peakRss,
        };
    }
}

/** The size of a process in memory, as the system counts it (bytes), or null where the system doesn't say. */
function residentBytes(pid: number): number | null {
    try {
        const status = readFileSync(`/proc/${pid}/status`, 'utf8');
        const kb = /VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1];
        return kb ? Number(kb) * 1024 : null;
    } catch {
        return null;
    }
}

export interface ProcessExecutorOptions {
    /** The program the process runs (the bootstrap by default). */
    script?: string;
    timeoutMs?: number;
    /** The most the process may use, bytes: the system's limit, and (a little over) the watchdog's. */
    memoryBytes?: number;
    maxOutputBytes?: number;
    /** Where prlimit is, or null to run without it (a system that has none). */
    prlimitPath?: string | null;
    nodeArgs?: string[];
    env?: NodeJS.ProcessEnv;
    /** How often the process's size is checked, milliseconds. */
    watchEveryMs?: number;
}

function findPrlimit(): string | null {
    if (process.platform !== 'linux') return null;
    for (const candidate of ['/usr/bin/prlimit', '/bin/prlimit']) if (existsSync(candidate)) return candidate;
    return null;
}

/** Runs each read in a process of its own, ended afterwards. See the top of this file for its limits. */
export function processExecutor(options: ProcessExecutorOptions = {}): Executor {
    // No TypeScript compiler in a packaged reader. Only a source checkout lacks the build.
    const built = join(__dirname, '../../dist/parser/bots/services/filereading/parserChild.js');
    const script = options.script ?? (existsSync(built) ? built : join(__dirname, 'parserChild.cjs'));
    const memory = options.memoryBytes ?? envNumber('BOT_PARSER_MEMORY_MB', 1024, 128, 8192) * MiB;
    const maxOutput = options.maxOutputBytes ?? READ_LIMITS.maxOutputBytes;
    const prlimit = options.prlimitPath === undefined ? findPrlimit() : options.prlimitPath;
    const watchEvery = options.watchEveryMs ?? 100;
    return (job, bytes, control) =>
        new Promise<ReadOutput>((resolve, reject) => {
            const timeoutMs = options.timeoutMs ?? envNumber('BOT_PARSER_TIMEOUT_MS', 45_000, 2000, 600_000);
            const heapMb = Math.max(64, Math.floor((memory / MiB) * 0.75));
            const nodeArgs = [`--max-old-space-size=${heapMb}`, '--no-warnings', ...(options.nodeArgs ?? []), script];
            // The system's own limit on what the process may allocate (data and heap, buffers included), and on its processor time (a soft
            // limit below the hard one, so the process is sent SIGXCPU, which is told apart as time; equal limits would kill it outright)
            const command = prlimit ? prlimit : process.execPath;
            const args = prlimit
                ? [`--data=${Math.floor(memory * 1.25)}`, `--cpu=${Math.ceil(timeoutMs / 1000) + 5}:${Math.ceil(timeoutMs / 1000) + 8}`, '--core=0', '--', process.execPath, ...nodeArgs]
                : nodeArgs;
            let child: ChildProcess;
            try {
                // No secrets: nothing of the bot server's environment goes in
                child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: options.env ?? childEnvironment() });
            } catch {
                reject(new PoolRefusal('crashed', 'the file reader could not be started', { phase: 'start' }));
                return;
            }
            let ended: ReadOutcome | null = null;
            let finished = false;
            const out: Buffer[] = [];
            let outSize = 0;
            let errText = '';
            const kill = (why: ReadOutcome) => {
                if (finished) return;
                if (!ended) ended = why;
                try {
                    child.kill('SIGKILL');
                } catch {
                    /* already gone */
                }
            };
            const timer = setTimeout(() => kill('timeout'), timeoutMs);
            const watch = setInterval(() => {
                if (!child.pid) return;
                const rss = residentBytes(child.pid);
                if (rss === null) return;
                control.onRss?.(rss);
                if (rss > memory * 1.25) kill('safety_limit');
            }, watchEvery);
            const onAbort = () => kill('cancelled');
            control.signal?.addEventListener('abort', onAbort, { once: true });
            // A Forget that came before the listener was added would never fire it
            if (control.signal?.aborted) onAbort();
            const finish = (action: () => void) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                clearInterval(watch);
                control.signal?.removeEventListener('abort', onAbort);
                action();
            };

            child.stdout?.on('data', (chunk: Buffer) => {
                outSize += chunk.length;
                if (outSize > maxOutput) return kill('safety_limit');
                out.push(chunk);
            });
            child.stderr?.on('data', (chunk: Buffer) => {
                if (errText.length < 2000) errText += chunk.toString('utf8').slice(0, 2000 - errText.length);
            });
            child.on('error', () => finish(() => reject(new PoolRefusal('crashed', 'the file reader could not be started', { phase: 'start' }))));
            child.on('close', (code, signal) =>
                finish(() => {
                    if (ended === 'cancelled') return reject(new PoolRefusal('cancelled', 'the read was cancelled'));
                    if (ended === 'timeout') return reject(new PoolRefusal('timeout', 'the file reader ran out of time', { phase: 'run', exitCode: code, signal }));
                    if (ended === 'safety_limit') return reject(new PoolRefusal('safety_limit', 'the file needs more memory than is safe to use here', { phase: 'run', exitCode: code, signal }));
                    const text = Buffer.concat(out).toString('utf8').trim();
                    if (code === 0 && text) {
                        try {
                            const answer = JSON.parse(text.split('\n').pop() as string);
                            if (answer.ok) return resolve(answer.output as ReadOutput);
                            return reject(new PoolRefusal(answer.outcome as ReadOutcome, String(answer.message ?? 'the file could not be read')));
                        } catch {
                            return reject(new PoolRefusal('crashed', 'the file reader gave no usable answer', { phase: 'run', exitCode: code, signal }));
                        }
                    }
                    // The CPU limit ran out: that is time, not a crash and not memory
                    if (signal === 'SIGXCPU') return reject(new PoolRefusal('timeout', 'it took too long to read', { phase: 'run', exitCode: code, signal }));
                    // Ended without an answer: out of memory (the system's limit or the heap's) is told from a crash by what it said, never by the
                    // signal alone (a native crash ends the same way)
                    if (/heap out of memory|allocation failed|ENOMEM|bad_alloc|Cannot allocate|out of memory/i.test(errText)) {
                        return reject(new PoolRefusal('safety_limit', 'the file needs more memory than is safe to use here', { phase: 'run', exitCode: code, signal }));
                    }
                    return reject(new PoolRefusal('crashed', 'the file reader stopped without an answer', { phase: 'run', exitCode: code, signal }));
                })
            );

            // The job and the file go in over the one input, and nothing else is ever sent
            const head = Buffer.from(JSON.stringify(job), 'utf8');
            const sizes = Buffer.alloc(8);
            sizes.writeUInt32LE(head.length, 0);
            sizes.writeUInt32LE(bytes.byteLength, 4);
            child.stdin?.on('error', () => undefined);
            child.stdin?.write(Buffer.concat([sizes, head]));
            child.stdin?.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        });
}

/** Reads in the calling process: for tests only. It has none of the pool's protection, so the bot server never uses it. */
export function inlineExecutor(readDocument: (job: ReadJob, bytes: Uint8Array) => Promise<ReadOutput>): Executor {
    return (job, bytes) => readDocument(job, bytes);
}

/**
 * What the parser process is given to run with: nothing of the bot server's environment, apart from the reader's own limit settings
 * (BOT_ZIP_MAX_*, BOT_OFFICE_MAX_*), plain numbers (whole, decimal or with an exponent: every form the reader accepts) an operator set for exactly this process, which it reads again there.
 */
export function childEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', PATH: source.PATH ?? '' };
    for (const [key, value] of Object.entries(source)) {
        if (!/^BOT_(ZIP|OFFICE)_MAX_[A-Z_]+$/.test(key) || value === undefined) continue;
        // (a sign on the exponent is a number the reader accepts too: `1e+0` is 1, and the child is given it in its plainest form)
        if (!/^\d{1,9}(\.\d{1,9})?(e[+-]?\d{1,2})?$/i.test(value.trim())) continue;
        const number = Number(value.trim());
        if (Number.isFinite(number)) env[key] = String(number);
    }
    return env;
}
