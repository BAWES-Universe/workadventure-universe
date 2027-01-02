/**
 * One record for each reply a Brick is writing, so that "stop" means the same reply wherever it is pressed or typed.
 *
 * A record has a random id, who asked, and its state: open, then finished or stopped. The end is decided once, in one atomic step: of
 * a Stop and the last word arriving together exactly one wins, and a late Stop is told the reply had already finished. It names one
 * reply, so it can never reach the next one.
 *
 * The map runs in one process and keeps records in memory. Private chat is served by more than one process during a deploy, so it
 * keeps them in the shared store.
 */
import { randomUUID } from 'crypto';
import type { EvidenceRedis } from './ComputerEvidenceStore';

export interface ReplyOwner {
    botId: string;
    /** Where it is being written: a chat room's id, or a bubble's space name. */
    chat: string;
    /** The person who asked. Only they can stop it. */
    askerId: string;
}

export type ReplyEnd = 'finished' | 'stopped';
/** What a Stop came to. `already-finished` also answers for a reply nobody knows: there is nothing left to stop. */
export type StopOutcome = 'stopped' | 'already-finished' | 'not-theirs';

export interface ReplyRecords {
    /**
     * A new reply begins. It is the open one for this person in this chat until it ends or another begins. The writer may name it.
     * `task` is what it is answering, for a message that reaches another server while it is written.
     */
    open(owner: ReplyOwner, replyId?: string, task?: string): Promise<string>;
    /** What an open reply is answering, while the server writing it is still alive; else null. */
    taskOf(replyId: string): Promise<string | null>;
    /** The reply being written to this person here, for a Stop or a message that names none. */
    openReply(owner: ReplyOwner): Promise<string | null>;
    /** Stops that reply, if it is theirs and still open. Asking again for a stopped one says `stopped` again. */
    stop(replyId: string, askerId: string): Promise<StopOutcome>;
    /** The writer is done. `stopped` means a Stop got there first, and the reply must say so. */
    finish(replyId: string): Promise<ReplyEnd>;
    isStopped(replyId: string): Promise<boolean>;
}

/** Far longer than any reply: a record left by a server that died goes by itself. */
export const REPLY_RECORD_SECONDS = 24 * 60 * 60;
const RECORD_PREFIX = 'brick:reply:';
const OPEN_PREFIX = 'brick:reply-open:';
const ALIVE_PREFIX = 'brick:reply-alive:';
/** The writer looks at its record every second (which says it is alive); this long without a look and it is taken for gone. */
const REPLY_ALIVE_SECONDS = 5;

interface Held extends ReplyOwner {
    state: 'open' | ReplyEnd;
    at: number;
    task?: string;
}

const openKey = (owner: ReplyOwner): string => JSON.stringify([owner.botId, owner.chat, owner.askerId]);

export function createMemoryReplyRecords(now: () => number = Date.now): ReplyRecords {
    const records = new Map<string, Held>();
    const openOnes = new Map<string, string>();
    const drop = (): void => {
        // Oldest first: they are kept in the order they were opened
        for (const [id, held] of records) {
            if (now() - held.at < REPLY_RECORD_SECONDS * 1000) return;
            records.delete(id);
            if (openOnes.get(openKey(held)) === id) openOnes.delete(openKey(held));
        }
    };
    const end = (id: string, held: Held, state: ReplyEnd): void => {
        held.state = state;
        delete held.task;
        if (openOnes.get(openKey(held)) === id) openOnes.delete(openKey(held));
    };
    return {
        open(owner, id = randomUUID(), task = '') {
            drop();
            records.set(id, { ...owner, state: 'open', at: now(), task });
            openOnes.set(openKey(owner), id);
            return Promise.resolve(id);
        },
        taskOf(replyId) {
            const held = records.get(replyId);
            return Promise.resolve(held?.state === 'open' ? (held.task ?? '') : null);
        },
        openReply(owner) {
            return Promise.resolve(openOnes.get(openKey(owner)) ?? null);
        },
        stop(replyId, askerId) {
            const held = records.get(replyId);
            if (!held) return Promise.resolve('already-finished');
            if (held.askerId !== askerId) return Promise.resolve('not-theirs');
            if (held.state === 'finished') return Promise.resolve('already-finished');
            end(replyId, held, 'stopped');
            return Promise.resolve('stopped');
        },
        finish(replyId) {
            const held = records.get(replyId);
            if (!held) return Promise.resolve('finished');
            if (held.state === 'open') end(replyId, held, 'finished');
            return Promise.resolve(held.state === 'stopped' ? 'stopped' : 'finished');
        },
        isStopped(replyId) {
            return Promise.resolve(records.get(replyId)?.state === 'stopped');
        },
    };
}

// KEYS: the record, the open pointer, the writer's sign of life. ARGV: id, askerId, seconds, task, alive seconds.
const OPEN = `
redis.call('HSET', KEYS[1], 'askerId', ARGV[2], 'state', 'open', 'pointer', KEYS[2], 'task', ARGV[4])
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[3])
redis.call('SET', KEYS[3], '1', 'EX', ARGV[5])
return 'open'`;

// KEYS: the record. ARGV: the end wanted, who asks (empty for the writer), id.
const END = `
local state = redis.call('HGET', KEYS[1], 'state')
if not state then
  return 'finished'
end
if ARGV[2] ~= '' and redis.call('HGET', KEYS[1], 'askerId') ~= ARGV[2] then
  return 'not-theirs'
end
if state ~= 'open' then
  return state
end
redis.call('HSET', KEYS[1], 'state', ARGV[1])
redis.call('HDEL', KEYS[1], 'task')
local pointer = redis.call('HGET', KEYS[1], 'pointer')
if redis.call('GET', pointer) == ARGV[3] then
  redis.call('DEL', pointer)
end
return ARGV[1]`;

// KEYS: the record, the writer's sign of life. ARGV: alive seconds. Only the writer reads this way.
const READ = `
local state = redis.call('HGET', KEYS[1], 'state')
if state == 'open' then
  redis.call('SET', KEYS[2], '1', 'EX', ARGV[1])
end
return state`;
// KEYS: the record, the writer's sign of life.
const TASK = `
if redis.call('EXISTS', KEYS[2]) == 0 or redis.call('HGET', KEYS[1], 'state') ~= 'open' then
  return false
end
return redis.call('HGET', KEYS[1], 'task')`;
const POINTER = `return redis.call('GET', KEYS[1])`;

/**
 * The same records in the shared store. A store that does not answer throws: the caller keeps writing and keeps the message, it
 * never takes silence for a Stop.
 */
export function createSharedReplyRecords(redis: Pick<EvidenceRedis, 'eval'>): ReplyRecords {
    const run = async (script: string, keys: string[], args: string[] = []): Promise<unknown> => redis.eval(script, { keys, arguments: args });
    const pointerOf = (owner: ReplyOwner): string => `${OPEN_PREFIX}${openKey(owner)}`;
    const end = (replyId: string, state: ReplyEnd, askerId: string) => run(END, [`${RECORD_PREFIX}${replyId}`], [state, askerId, replyId]);
    return {
        async open(owner, id = randomUUID(), task = '') {
            await run(OPEN, [`${RECORD_PREFIX}${id}`, pointerOf(owner), `${ALIVE_PREFIX}${id}`], [id, owner.askerId, String(REPLY_RECORD_SECONDS), task, String(REPLY_ALIVE_SECONDS)]);
            return id;
        },
        async taskOf(replyId) {
            const task = await run(TASK, [`${RECORD_PREFIX}${replyId}`, `${ALIVE_PREFIX}${replyId}`]);
            return typeof task === 'string' ? task : null;
        },
        async openReply(owner) {
            const id = await run(POINTER, [pointerOf(owner)]);
            return typeof id === 'string' ? id : null;
        },
        async stop(replyId, askerId) {
            const outcome = await end(replyId, 'stopped', askerId);
            if (outcome === 'stopped' || outcome === 'not-theirs') return outcome;
            return 'already-finished';
        },
        async finish(replyId) {
            return (await end(replyId, 'finished', '')) === 'stopped' ? 'stopped' : 'finished';
        },
        async isStopped(replyId) {
            return (await run(READ, [`${RECORD_PREFIX}${replyId}`, `${ALIVE_PREFIX}${replyId}`], [String(REPLY_ALIVE_SECONDS)])) === 'stopped';
        },
    };
}

/** How often the server writing a reply looks for a Stop that reached another one. A lost signal costs this long, no more. */
export const REPLY_LOOK_MS = 1_000;
/** A store that stays silent this long is not waited for: the reply goes on, and silence is never taken for a Stop. */
const REPLY_STORE_WAIT_MS = 2_000;

/** A reply while this server is writing it. */
export interface RunningReply {
    replyId: string;
    /** Aborted by a Stop, wherever it was pressed. */
    signal: AbortSignal;
    /** Looks for a Stop that reached another server, and aborts `signal` if there is one. Asked before anything new is done. */
    lookForStop(): Promise<void>;
    /** The words are written: the end is decided once. True when a Stop got there first. */
    stoppedFirst(): Promise<boolean>;
    /** The reply is over, however it went. */
    close(): void;
}

export function soon<T, O = T>(answer: Promise<T>, otherwise: O): Promise<T | O> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<O>((resolve) => {
        timer = setTimeout(() => resolve(otherwise), REPLY_STORE_WAIT_MS);
    });
    return Promise.race<T | O>([answer.catch(() => otherwise), late]).finally(() => clearTimeout(timer));
}

/**
 * The replies this server is writing, each under its record. A Stop names a reply: it reaches this one at once when it is written here,
 * and through the record (with a signal to hurry it) when another server writes it.
 */
export class RunningReplies {
    /** `finishing`: its words are written and the record is being asked which came first, the finish or a Stop. */
    private running = new Map<string, { askerId: string; stopper: AbortController; finishing?: boolean; finished?: boolean }>();

    constructor(private readonly records: ReplyRecords, private readonly lookEveryMs = REPLY_LOOK_MS) {}

    begin(owner: ReplyOwner, task = ''): RunningReply {
        const replyId = randomUUID();
        const stopper = new AbortController();
        const entry: { askerId: string; stopper: AbortController; finishing?: boolean; finished?: boolean } = { askerId: owner.askerId, stopper };
        this.running.set(replyId, entry);
        void this.records.open(owner, replyId, task).catch((error: unknown) => {
            console.warn('[ReplyRecords] Could not keep a record of a reply:', error instanceof Error ? error.message : error);
        });
        const lookForStop = async () => {
            if (stopper.signal.aborted) return;
            if (await soon(this.records.isStopped(replyId), false)) stopper.abort();
        };
        const looking = setInterval(() => void lookForStop(), this.lookEveryMs);
        looking.unref?.();
        return {
            replyId,
            signal: stopper.signal,
            lookForStop,
            stoppedFirst: async () => {
                entry.finishing = true;
                const ended = await soon(this.records.finish(replyId), 'finished' as ReplyEnd);
                if (ended === 'stopped') stopper.abort();
                else if (!stopper.signal.aborted) entry.finished = true;
                return stopper.signal.aborted;
            },
            close: () => {
                clearInterval(looking);
                this.running.delete(replyId);
                void this.records.finish(replyId).catch(() => undefined);
            },
        };
    }

    /** A Stop from the person. `elsewhere`: the reply is written by another server, which should be told. `unknown`: the store didn't say. */
    async stop(replyId: string, askerId: string): Promise<'here' | 'elsewhere' | 'nothing' | 'unknown'> {
        const here = this.running.get(replyId);
        if (here) {
            // Its words are already final: there is nothing left to stop
            if (here.askerId !== askerId || here.finished) return 'nothing';
            // The finish is on its way to the record, which alone says which came first: a Stop that lost stops nothing
            if (here.finishing) {
                if ((await soon(this.records.stop(replyId, askerId), 'already-finished')) !== 'stopped') return 'nothing';
                here.stopper.abort();
                return 'here';
            }
            here.stopper.abort();
            // The reply has ended here already: a store that is slow to note it doesn't keep the person's Stop waiting
            await soon(this.records.stop(replyId, askerId), undefined);
            return 'here';
        }
        // A store that doesn't answer stops nothing that can be said: what waits behind the Stop must not wait on it
        const ended = await soon(this.records.stop(replyId, askerId), 'unknown' as const);
        if (ended === 'unknown') return 'unknown';
        return ended === 'stopped' ? 'elsewhere' : 'nothing';
    }

    /** Another server marked this reply stopped and says so. */
    stoppedElsewhere(replyId: string): void {
        this.running.get(replyId)?.stopper.abort();
    }
}
