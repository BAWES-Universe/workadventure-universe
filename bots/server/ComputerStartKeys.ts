import { createHash } from 'node:crypto';
import type { EvidenceRedis } from './ComputerEvidenceStore';

/**
 * Where the key of the OPEN computer start of a person and Brick waits while its outcome is not known, so a restart of this server between sending a start and reading its answer
 * finds the key again: the next ask sends the SAME key and the SAME payload, and Orbit answers with the job the first start made instead of making a second one (a second charge).
 * One record per Brick and person, `computer:startkey:<hash of both>`, holding the key, when it was first sent and what that start said (`StoredStartPayload`: the words of the
 * ask, so the words a person gave are in Redis as long as the record lives, which is at most the open start's safety life of 24 hours). It is set BEFORE the start is sent, and
 * deleted when the outcome is final. Without the store (Redis down), the process's own memory keeps the key as before.
 *
 * The first key of an ask wins across servers: `claim` is ONE step in the store that returns the key already held while it is still good, and otherwise keeps the caller's
 * and returns that. Two servers that handle the same ask at the same moment, and an ask that races a stored one, therefore send the same key (one job, never two).
 *
 * Whose record it is: a call deletes only a record it STORED (the answer of `claim` says so: `mine`), for a key nothing was sent under before. A record it did not store is never deleted by it, even when
 * its own send of that key fails and even when the key is the very one it proposed (two servers working out the same replacement key for the same event: the second finds the first's record):
 * the first may have its send open, and the next ask, here or elsewhere, finds the record and looks the key up.
 *
 * A record that THIS call stored is not always this call's alone: another server may have claimed the very same key afterwards (it got the record back, `mine: false`) and be sending it. Every
 * claim that gets a held record back leaves a mark beside it, naming the key (`startKeyPeerNameOf`), and a failed send deletes its own record only while NO such mark names the key (`delete` with
 * `unlessRead`): once another server has read the record, only a CONFIRMED end (the ack after the job was told, the answer `expired` for a key that made nothing) deletes it, or its own life.
 */
export const START_KEY_PREFIX = 'computer:startkey:';

/**
 * What the start of a key said, exactly as it was sent: the words of the ask (title, details, writes, the way Brick weighed, the chat it came from). It is kept WITH the key because
 * the key is that start's identity at Orbit: a start that is sent again (its look-up found no job yet) must send the SAME task under it, never the task of whatever the person asks
 * next. It lives as long as the key does (the open start's safety life) and goes with it. A record that has none (written before this, or damaged) is never sent again: its key is only looked up.
 */
export interface StoredStartPayload {
    title: string;
    brief?: string;
    writes?: boolean;
    plan?: { app: string; steps?: number; appCannot?: string };
    origin?: { kind: 'dm'; ref: string };
    /** "Try again" (piece 8): the ended job this start carries on, as Orbit named it. Part of the start's identity: sent again with it, never with another ask's. */
    continues?: string;
    /** The short id of the chat file that goes with the job (`f12`), at most one. */
    files?: string[];
    /** Set once these words were cleared to be sent (held against the person's own). A record without it, however it was taken up, is checked before it is sent. Never sent to Orbit. */
    checked?: true;
}

/** What is kept for one ask: the key sent, when it was first sent (ms), and what it said. */
export interface StoredStartKey {
    key: string;
    at: number;
    payload?: StoredStartPayload;
    /**
     * Only in the answer of `claim`: whether THIS call stored the record (true), or the store already held it (false: another call, here or at another server, made it, even when the key is the
     * same one). A call deletes only a record it stored. Absent: not said (a store that does not tell), taken as not known to be another's.
     */
    mine?: boolean;
}

/** A payload as it is read back: only one of the shape `runComputerTool` sends, with nothing else in it. */
export function startPayloadOf(raw: unknown): StoredStartPayload | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const stored = raw as Record<string, unknown>;
    // A record keeps its title under another name (`asStored`)
    const one = stored.title === undefined ? { ...stored, title: stored.askTitle } : stored;
    if (typeof one.title !== 'string' || one.title === '' || one.title.length > 1000) return undefined;
    const out: StoredStartPayload = { title: one.title };
    if (one.brief !== undefined) {
        if (typeof one.brief !== 'string' || one.brief.length > 20_000) return undefined;
        out.brief = one.brief;
    }
    if (one.writes !== undefined) {
        if (typeof one.writes !== 'boolean') return undefined;
        out.writes = one.writes;
    }
    if (one.plan !== undefined) {
        const plan = one.plan as Record<string, unknown> | null;
        if (typeof plan !== 'object' || plan === null || typeof plan.app !== 'string' || plan.app.length > 1000) return undefined;
        if (plan.steps !== undefined && !(typeof plan.steps === 'number' && Number.isInteger(plan.steps))) return undefined;
        if (plan.appCannot !== undefined && (typeof plan.appCannot !== 'string' || plan.appCannot.length > 5000)) return undefined;
        out.plan = { app: plan.app, ...(plan.steps !== undefined ? { steps: plan.steps as number } : {}), ...(plan.appCannot !== undefined ? { appCannot: plan.appCannot as string } : {}) };
    }
    if (one.origin !== undefined) {
        const origin = one.origin as Record<string, unknown> | null;
        if (typeof origin !== 'object' || origin === null || origin.kind !== 'dm' || typeof origin.ref !== 'string' || origin.ref === '' || origin.ref.length > 1000) return undefined;
        out.origin = { kind: 'dm', ref: origin.ref };
    }
    if (one.continues !== undefined) {
        if (typeof one.continues !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(one.continues)) return undefined;
        out.continues = one.continues;
    }
    if (one.files !== undefined) {
        if (!Array.isArray(one.files) || one.files.length !== 1 || typeof one.files[0] !== 'string' || !/^f[1-9][0-9]{0,8}$/.test(one.files[0])) return undefined;
        out.files = [one.files[0]];
    }
    if (one.checked === true) out.checked = true;
    return out;
}

/**
 * A payload as it is written. Words not yet cleared, or that take a file, keep their title as `askTitle`, so a server from before (beside this one while servers are replaced, or
 * after a roll back) finds no words it can read in the record: it only looks the key up and never sends the start again, which it would do without the file and without holding the
 * words against the person's own. Cleared words with no file are written as they always were: such a server may send them, so a start Orbit never saw does not stay open for a day.
 * The cost, taken on purpose: a start of the first kind that never reached Orbit cannot be let go by such a server either. It answers that it could not check, for that Brick and
 * person, until a server of this version reads the record or the record lives out (a day at most). Replace the bot servers together, so none from before is left beside them.
 */
function asStored(payload: StoredStartPayload): object {
    if (payload.checked && !payload.files) return payload;
    const { title, ...rest } = payload;
    return { askTitle: title, ...rest };
}

/** What `runComputerTool` asks of the place the keys are kept. Every call answers or fails within a short time and never throws to its caller. */
export interface StartKeyStore {
    /**
     * Keeps `entry` for `keepMs` from now (at least a second) unless the store already holds a key of this ask that was first sent no longer than `lifeMs` ago, and answers
     * the entry the store holds after this (the one already there, or `entry`): the caller sends THAT key. Undefined when the store did not answer: the caller's own key goes on.
     */
    claim(scope: string, entry: StoredStartKey, keepMs: number, lifeMs: number): Promise<StoredStartKey | undefined>;
    /**
     * Takes the key back only while the store still holds exactly this key. With `unlessRead` only while no other call has been given that record (see `claim`): a send that failed may
     * not take back a reservation another server may be using.
     */
    delete(scope: string, key: string, options?: { unlessRead?: boolean }): Promise<void>;
    /** Marks the words kept under this key as cleared to be sent (`StoredStartPayload.checked`), leaving its life as it is. */
    checked?(scope: string, key: string): Promise<void>;
    /**
     * Whether a shared store is expected to hold the keys of this server's asks (one is set up). A store that is expected and did not answer a claim means a key of this ask may
     * be held there that this process cannot see: nothing new is sent then. A server with no shared store at all (one machine, no Redis) has only its own memory. Taken as true when absent.
     */
    expected?(): boolean;
}

/**
 * Keeps the entry ARGV[1] with a life of ARGV[2] ms unless the name already holds an entry of this shape (a key of the shape Orbit takes and a number moment) first sent at or after ARGV[3] (the
 * oldest moment still good, ms): then that one is left as it is. Answers the entry that is held after this, as the store holds it, and whether THIS call stored it (1) or it was already there (0). One step: two callers at once cannot both win.
 */
export const CLAIM_START_KEY = `
local held = redis.call('GET', KEYS[1])
if held then
  local ok, entry = pcall(cjson.decode, held)
  -- Only an entry of the shape the caller reads (the key Orbit takes: 8 to 64 of letters, digits, _ and -, and a number moment): anything else is replaced, never returned
  if ok and type(entry) == 'table' and type(entry.key) == 'string' and #entry.key >= 8 and #entry.key <= 64 and string.find(entry.key, '^[A-Za-z0-9_%-]+$') and type(entry.at) == 'number' and entry.at >= tonumber(ARGV[3]) then
    -- Another call is given this record: it may send the key, so the record is no longer its storer's alone. The mark names the key and lives no longer than the record
    local left = redis.call('PTTL', KEYS[1])
    if left < 1 then left = tonumber(ARGV[2]) end
    redis.call('SET', KEYS[2], entry.key, 'PX', left)
    return {held, 0}
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
redis.call('DEL', KEYS[2])
return {ARGV[1], 1}
`;
/**
 * Deletes the key KEYS[1] only while the entry it holds is the key ARGV[1]: an ask that has started again since (another key) stays. With ARGV[2] = '1' it also stays while the mark KEYS[2]
 * names that key (another call was given the record and may be sending the key). Answers 1 when it deleted, 0 when there was nothing to delete, 2 when the mark kept it.
 */
export const DELETE_START_KEY = `
local held = redis.call('GET', KEYS[1])
if not held then return 0 end
local ok, entry = pcall(cjson.decode, held)
if ok and type(entry) == 'table' and entry.key == ARGV[1] then
  if ARGV[2] == '1' and redis.call('GET', KEYS[2]) == ARGV[1] then
    return 2
  end
  redis.call('DEL', KEYS[1])
  redis.call('DEL', KEYS[2])
  return 1
end
return 0
`;

/** Marks the words held under the key ARGV[1] as cleared to be sent, only while the store still holds exactly that key. Its life stays as it was. */
export const CHECKED_START_KEY = `
local held = redis.call('GET', KEYS[1])
if not held then return 0 end
local ok, entry = pcall(cjson.decode, held)
if ok and type(entry) == 'table' and entry.key == ARGV[1] and type(entry.payload) == 'table' then
  local left = redis.call('PTTL', KEYS[1])
  if left < 1 then return 0 end
  entry.payload.checked = true
  if entry.payload.files == nil and entry.payload.askTitle ~= nil then
    entry.payload.title = entry.payload.askTitle
    entry.payload.askTitle = nil
  end
  redis.call('SET', KEYS[1], cjson.encode(entry), 'PX', left)
  return 1
end
return 0
`;

/** The key of a scope in the store: a hash, so no title or chat id is a part of a key name. */
export const startKeyNameOf = (scope: string): string => START_KEY_PREFIX + createHash('sha256').update(scope).digest('hex').slice(0, 40);

/** The mark that another call was given the record of a scope (see `CLAIM_START_KEY`). */
export const startKeyPeerNameOf = (scope: string): string => `${startKeyNameOf(scope)}:read`;

const SHAPE = /^[A-Za-z0-9_-]{8,64}$/;

export class RedisStartKeys implements StartKeyStore {
    constructor(
        private readonly redis: () => EvidenceRedis | null,
        /** A call not answered within this fails: a store gone silent never holds a tool call. */
        private readonly deadlineMs = 1000,
        private readonly isExpected: () => boolean = () => true
    ) {}

    expected(): boolean {
        return this.isExpected();
    }

    private async within<T>(work: Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Shared store did not answer in time')), this.deadlineMs);
            timer.unref?.();
        });
        try {
            return await Promise.race([work, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    private client(): EvidenceRedis {
        const client = this.redis();
        if (!client) throw new Error('Shared store is not connected');
        return client;
    }

    async claim(scope: string, entry: StoredStartKey, keepMs: number, lifeMs: number): Promise<StoredStartKey | undefined> {
        try {
            const oldestGood = Date.now() - lifeMs;
            const held = await this.within(
                this.client().eval(CLAIM_START_KEY, {
                    keys: [startKeyNameOf(scope), startKeyPeerNameOf(scope)],
                    arguments: [JSON.stringify({ key: entry.key, at: entry.at, ...(entry.payload ? { payload: asStored(entry.payload) } : {}) }), String(Math.max(1000, Math.round(keepMs))), String(oldestGood)],
                })
            );
            // The answer is the entry and whether this call stored it; a bare string (an older script, a fake) says only the entry
            const [text, stored] = Array.isArray(held) ? held : [held, undefined];
            if (typeof text !== 'string') return undefined;
            const mine = stored === undefined ? undefined : Number(stored) === 1;
            const kept = JSON.parse(text) as unknown;
            if (typeof kept !== 'object' || kept === null) return undefined;
            const { key, at, payload } = kept as { key?: unknown; at?: unknown; payload?: unknown };
            // Only a key of the shape Orbit takes, and a moment that is a number: anything else is not ours
            if (typeof key !== 'string' || !SHAPE.test(key) || typeof at !== 'number' || !Number.isFinite(at)) return undefined;
            // What it said is read back only when it is whole; a record without it (or with a damaged one) holds a key that is only looked up, never sent again
            const said = startPayloadOf(payload);
            return { key, at, ...(said ? { payload: said } : {}), ...(mine === undefined ? {} : { mine }) };
        } catch {
            return undefined;
        }
    }

    async checked(scope: string, key: string): Promise<void> {
        try {
            await this.within(this.client().eval(CHECKED_START_KEY, { keys: [startKeyNameOf(scope)], arguments: [key] }));
        } catch {
            /* not marked: the words are checked again before they are sent again */
        }
    }

    async delete(scope: string, key: string, options?: { unlessRead?: boolean }): Promise<void> {
        try {
            await this.within(this.client().eval(DELETE_START_KEY, { keys: [startKeyNameOf(scope), startKeyPeerNameOf(scope)], arguments: [key, options?.unlessRead ? '1' : '0'] }));
        } catch {
            /* the key lives out its ten minutes */
        }
    }
}

/**
 * Gives the AI service the place the start keys wait: the shared store the relay and the runner already use. Called once by the server at start-up (`server/index.ts`, which
 * a test reads, since the server cannot be started in a test): a server that did not call it would keep its keys in the process's own memory only, and a restart would forget them.
 */
export function wireComputerStartKeys(
    ai: { setComputerStartKeys(store: StartKeyStore | undefined): void },
    redis: () => EvidenceRedis | null,
    expected: () => boolean = () => true
): RedisStartKeys {
    const keys = new RedisStartKeys(redis, 1000, expected);
    ai.setComputerStartKeys(keys);
    return keys;
}
