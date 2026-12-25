import { playerIdOf } from '../utils/playerId';

/**
 * Forgets a person asked for that Orbit has not taken yet (#2031), and a record of every thing that was forgotten (the
 * ledger), kept in the bot servers' shared store (Redis) so neither a restart nor a redeploy loses them, and every bot
 * server sees the same ones.
 *
 * - The waiting list is what is still owed to Orbit. It is written BEFORE Orbit is told and before the person is told it
 *   is forgotten, so a crash at any point still leaves the forget to be sent again.
 * - The ledger is kept after Orbit has taken a forget. It holds only the key of the thing (a hash, never the words), who
 *   and which Brick it was, and when it was forgotten. Whatever Orbit hands back later that still holds the thing (a
 *   restored archive, a copy older than the forget) is taken out again, and Orbit is told again.
 *
 * Both are small (one short entry per thing). Each entry is its own field in a hash, so two bot servers writing at the
 * same time never overwrite each other's entries.
 */
export interface PendingItemForget {
    botId: string;
    userUuid: string;
    itemKey: string;
    kind: string;
    /** When the person last asked for it to go. */
    since: number;
    /** When it first failed to reach Orbit. */
    first: number;
    /** When Orbit began answering the request itself with a refusal (a 4xx), counted only while it keeps doing so; an outage resets it. */
    refusedSince?: number;
}

/** One thing that was forgotten, kept after Orbit took it. */
export interface ForgottenItem {
    botId: string;
    userUuid: string;
    itemKey: string;
    /** Its kind when known (Orbit needs it to be told again); a forget that came from Orbit's own list does not carry one. */
    kind?: string;
    /** When it was forgotten (0: whenever it was said). What the person said again after this stays. */
    since: number;
}

export interface ForgetFileContents {
    pending: PendingItemForget[];
    ledger: ForgottenItem[];
}

/** A safety limit, not one anyone sees, for the ledger, which is kept for ever otherwise (a hash and a time per forgotten thing). What is waiting for Orbit has none. */
export const MAX_FORGOTTEN_ITEMS = 20000;

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The name of one entry in the store (and in the process): the Brick, the person and the thing. */
export const forgetKeyOf = (entry: { botId: string; userUuid: string; itemKey: string }): string => `${entry.botId}|${entry.userUuid}|${entry.itemKey}`;

/** An entry to remove: its name, and the time of the ask this process held (a later ask stored by another bot server is not removed). */
export interface ForgetQueueRemoval {
    key: string;
    since: number;
}

/**
 * What changed since the store was last written: entries to put, and entries to remove. Another bot server may have asked for the same
 * thing again meanwhile, so a put does not replace a later ask and a removal does not remove one (0 is "whenever it was said": the latest of all).
 */
export interface ForgetQueueChanges {
    /** `refuse`: entries whose only change is when Orbit began refusing them: written only if the entry is still there (one another server saw Orbit take is not brought back). */
    pending: { put: PendingItemForget[]; del: ForgetQueueRemoval[]; refuse?: PendingItemForget[] };
    ledger: { put: ForgottenItem[]; del: ForgetQueueRemoval[] };
}

/** Where the waiting list and the ledger are kept. */
export interface ForgetQueueStore {
    /**
     * False while there is no shared store at all (it has never been reached, as on one machine without Redis): nothing is read or
     * written then, quietly, and the forgets are kept in this process only. A store that is there but down is not "not in use": it fails (throws).
     */
    inUse?(): boolean;
    /** Everything kept. Throws when the store cannot be reached (an empty store is an empty answer, not an error). */
    load(): Promise<ForgetFileContents>;
    /** Applies these changes together. Throws when it could not, so nothing is taken as kept. */
    write(changes: ForgetQueueChanges): Promise<void>;
}

/** The few Redis commands the queue uses (a node-redis client has them all). */
export interface ForgetQueueRedis {
    hGetAll(key: string): Promise<Record<string, string>>;
    multi(): {
        hSet(key: string, field: string, value: string): unknown;
        hDel(key: string, field: string): unknown;
        eval(script: string, options: { keys: string[]; arguments: string[] }): unknown;
        exec(): Promise<unknown>;
    };
}

/**
 * The Lua both scripts below share: two entries of one thing made one. The later ask stands (0, "whenever it was said", is later than any
 * time), with the kind either of them knows and the earlier time it first failed. Answers the entry, whether it is the stored one, and
 * whether it gained something from the other.
 */
const ONE_OF = `
local function rank(since) if since == 0 then return math.huge end return since end
-- Whether a stored entry has all that one like \`like\` needs to be read back (a waiting one has a \`first\` and a kind)
local function whole(entry, like)
  for _, name in ipairs({ 'botId', 'userUuid', 'itemKey' }) do
    if type(entry[name]) ~= 'string' or entry[name] == '' then return false end
  end
  if entry.kind ~= nil and type(entry.kind) ~= 'string' then return false end
  if type(like.first) ~= 'number' then return true end
  return type(entry.first) == 'number' and type(entry.kind) == 'string'
end
local function entryIn(field, like)
  local raw = redis.call('HGET', KEYS[1], field)
  if not raw then return nil, false end
  local ok, entry = pcall(cjson.decode, raw)
  if ok and type(entry) == 'table' and type(entry.since) == 'number' and (not like or whole(entry, like)) then return entry, true end
  return nil, true
end
local function oneOf(mine, stored)
  local later, other, kept = mine, stored, rank(stored.since) > rank(mine.since)
  if kept then later, other = stored, mine end
  local patched = false
  if not later.kind and other.kind then later.kind, patched = other.kind, true end
  if type(later.first) == 'number' and type(other.first) == 'number' and other.first < later.first then later.first, patched = other.first, true end
  return later, kept, patched
end
`;

/**
 * Puts an entry, made one with what is stored under its name (ONE_OF). Run in Redis, so two bot servers cannot cross.
 * With a fourth argument of "existing" it only updates: an entry that is gone (another server saw Orbit take it) is not created again.
 */
export const PUT_SCRIPT = `${ONE_OF}
local mine = cjson.decode(ARGV[2])
local entry, there = entryIn(ARGV[1], mine)
if not there and ARGV[4] == 'existing' then return 0 end
local value = ARGV[2]
if entry then
  local later, kept, patched = oneOf(mine, entry)
  if patched then value = cjson.encode(later) elseif kept then return 0 end
end
redis.call('HSET', KEYS[1], ARGV[1], value)
return 1
`;

/**
 * Moves an entry an earlier release kept under an email (field ARGV[1]) to its saved id (field ARGV[2], person ARGV[3]), made one with what
 * is there (#505). One step in Redis, from what is stored now and not from what was read: an entry that is gone (another server moved it, and
 * Orbit may since have taken it) is not written again, and nothing stored meanwhile is lost.
 */
export const MOVE_SCRIPT = `${ONE_OF}
local moved = entryIn(ARGV[1])
if not moved then return 0 end
moved.userUuid = ARGV[3]
local there = entryIn(ARGV[2], moved)
if there then
  local same, first, second = rank(moved.since) == rank(there.since), moved.refusedSince, there.refusedSince
  moved = oneOf(moved, there)
  -- Two copies of one ask: it has been refused since the earlier of the two. A newer ask starts that time afresh
  if same and type(second) == 'number' and (type(first) ~= 'number' or second < first) then first = second end
  if same then moved.refusedSince = first end
end
redis.call('HSET', KEYS[1], ARGV[2], cjson.encode(moved))
redis.call('HDEL', KEYS[1], ARGV[1])
return 1
`;

/**
 * Sets (ARGV[3]) or clears ('') since when Orbit has refused the ask of time ARGV[2], in the entry kept under ARGV[1], leaving the rest of it
 * as it is. For a copy still under an email, which a put does not reach. Another ask, or an entry that is gone, is left alone.
 */
export const REFUSE_SCRIPT = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if not cur then return 0 end
local ok, entry = pcall(cjson.decode, cur)
if not ok or type(entry) ~= 'table' or entry.since ~= tonumber(ARGV[2]) then return 0 end
if ARGV[3] == '' then entry.refusedSince = nil else entry.refusedSince = tonumber(ARGV[3]) end
redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(entry))
return 1
`;

/** Removes an entry unless the one stored is a later ask than the one this process held. */
export const REMOVE_SCRIPT = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if not cur then return 0 end
local ok, entry = pcall(cjson.decode, cur)
if ok and type(entry) == 'table' and type(entry.since) == 'number' then
  local stored = entry.since
  local mine = tonumber(ARGV[2])
  if stored == 0 then stored = math.huge end
  if mine == 0 then mine = math.huge end
  if stored > mine then return 0 end
end
return redis.call('HDEL', KEYS[1], ARGV[1])
`;

const PENDING_KEY = 'bots:forgets:pending';
const LEDGER_KEY = 'bots:forgets:ledger';

/** 0 is "whenever it was said", the latest of all (as in the scripts). */
const rank = (since: number) => (since === 0 ? Infinity : since);
const oldestFirst = (a: { since: number }, b: { since: number }) => (rank(a.since) === rank(b.since) ? 0 : rank(a.since) < rank(b.since) ? -1 : 1);

/** Two copies of one thing made one, by the same rule as MOVE_SCRIPT, so what is answered is the same whether the move was made or not. */
function oneCopy<T extends { since: number; kind?: string; first?: number; refusedSince?: number }>(a: T, b: T): T {
    const [later, other] = rank(b.since) > rank(a.since) ? [b, a] : [a, b];
    const one = { ...later };
    if (!one.kind && other.kind) one.kind = other.kind;
    if (one.first !== undefined && other.first !== undefined) one.first = Math.min(one.first, other.first);
    // Two copies of one ask: it has been refused since the earlier of the two. A newer ask starts that time afresh
    if (rank(one.since) === rank(other.since) && other.refusedSince !== undefined) one.refusedSince = Math.min(other.refusedSince, one.refusedSince ?? Infinity);
    return one;
}

/** Reads the entries of a hash that are well formed, oldest first (an entry with no time, 0, is the newest), with the name each is kept under; anything else in it is ignored (a damaged entry must never stop the bot starting). */
function readEntries<T extends { since: number }>(raw: Record<string, string>, valid: (entry: Partial<T> | null) => entry is T): Array<{ field: string; entry: T }> {
    const entries: Array<{ field: string; entry: T }> = [];
    for (const [field, value] of Object.entries(raw)) {
        try {
            const entry = JSON.parse(value) as Partial<T> | null;
            if (valid(entry)) entries.push({ field, entry });
        } catch {
            // not an entry
        }
    }
    // One with no time sorts last, so it is the last to be let go
    return entries.sort((a, b) => oldestFirst(a.entry, b.entry));
}

const validPending = (entry: Partial<PendingItemForget> | null): entry is PendingItemForget =>
    !!entry && text(entry.botId) && text(entry.userUuid) && text(entry.itemKey) && typeof entry.kind === 'string' && finite(entry.since) && finite(entry.first);
const validForgotten = (entry: Partial<ForgottenItem> | null): entry is ForgottenItem =>
    !!entry && text(entry.botId) && text(entry.userUuid) && text(entry.itemKey) && finite(entry.since) && (entry.kind === undefined || typeof entry.kind === 'string');

/** The queue in Redis: one hash for the waiting list and one for the ledger, an entry per field. Fails (throws) while Redis cannot be reached. */
export class RedisForgetQueue implements ForgetQueueStore {
    /** The email names the last read found a thing under, by hash and saved name, so that what is written about it reaches those too. */
    private readonly underEmail = new Map<string, Set<string>>();

    /**
     * `redis` answers the client while it is connected and null while it is not. `seen` says whether Redis has ever been reached.
     * A call that is not answered within `deadlineMs` fails, so a connection that has gone silent never holds a memory load or save.
     */
    constructor(
        private readonly redis: () => ForgetQueueRedis | null,
        private readonly seen: () => boolean = () => true,
        private readonly deadlineMs = 5000
    ) {}

    inUse(): boolean {
        return this.seen();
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

    private client(): ForgetQueueRedis {
        const client = this.redis();
        if (!client) throw new Error('Shared store is not connected');
        return client;
    }

    /**
     * Both hashes as stored, with what an earlier release kept under an email moved in Redis to the saved id first (#505). The move is
     * never needed for a Forget to be applied: if it, or the read after it, fails, what was read is answered and a later read moves.
     * Nor is it needed for one to be let go: what is still under an email is removed under both names (load remembers them).
     */
    private async read(client: ForgetQueueRedis): Promise<[Record<string, string>, Record<string, string>]> {
        const both = () => this.within(Promise.all([client.hGetAll(PENDING_KEY), client.hGetAll(LEDGER_KEY)]));
        const stored = await both();
        try {
            if (await this.moveFromEmails(client, stored)) return await both();
        } catch (error) {
            console.warn(`[ForgetQueue] Could not move the forgets kept under an email yet: ${error instanceof Error ? error.message : String(error)}`);
        }
        return stored;
    }

    /** Moves every entry of these that is kept under an email; false when there is none. */
    private async moveFromEmails(client: ForgetQueueRedis, [pending, ledger]: [Record<string, string>, Record<string, string>]): Promise<boolean> {
        const moves = client.multi();
        let moving = 0;
        const move = (hash: string, entries: Array<{ field: string; entry: PendingItemForget | ForgottenItem }>) => {
            for (const { field, entry } of entries) {
                const userUuid = playerIdOf(entry.userUuid);
                if (userUuid === entry.userUuid) continue;
                moves.eval(MOVE_SCRIPT, { keys: [hash], arguments: [field, forgetKeyOf({ ...entry, userUuid }), userUuid] });
                moving++;
            }
        };
        move(PENDING_KEY, readEntries(pending, validPending));
        move(LEDGER_KEY, readEntries(ledger, validForgotten));
        if (moving > 0) await this.within(moves.exec());
        return moving > 0;
    }

    async load(): Promise<ForgetFileContents> {
        const client = this.client();
        const [pending, ledger] = await this.read(client);
        const waiting = readEntries(pending, validPending);
        const forgotten = readEntries(ledger, validForgotten);
        // What Orbit has not taken yet is never let go for size: it is the promise that a forgotten thing stays forgotten, and it can only grow
        // as far as what people actually had remembered. The ledger is a second protection (Orbit keeps the forget too), so its oldest
        // beyond a safety limit are let go, and only if still the ask that was read: an entry another server replaced meanwhile is left.
        // Counted by thing, not by field: one not moved yet, and so kept twice, takes one place
        const thing = (entry: ForgottenItem) => forgetKeyOf({ ...entry, userUuid: playerIdOf(entry.userUuid) });
        const newest = new Set<string>();
        for (let i = forgotten.length - 1; i >= 0 && newest.size < MAX_FORGOTTEN_ITEMS; i--) newest.add(thing(forgotten[i].entry));
        const extra = forgotten.filter(({ entry }) => !newest.has(thing(entry)));
        if (extra.length > 0) {
            const cut = client.multi();
            for (const { field, entry } of extra) cut.eval(REMOVE_SCRIPT, { keys: [LEDGER_KEY], arguments: [field, String(entry.since)] });
            await this.within(cut.exec()).catch(() => undefined);
        }
        // One not moved yet (the move failed, or an earlier release wrote it just now) is answered under the saved id too, made one
        // with any other copy of the same thing. The names noted are those of this read, so none that has since gone stays noted
        this.underEmail.clear();
        const answered = <T extends { botId: string; userUuid: string; itemKey: string; since: number }>(hash: string, read: Array<{ field: string; entry: T }>): T[] => {
            const things = new Map<string, T>();
            for (const { field, entry } of read) {
                const userUuid = playerIdOf(entry.userUuid);
                const saved = userUuid === entry.userUuid ? entry : { ...entry, userUuid };
                const key = forgetKeyOf(saved);
                if (saved !== entry) {
                    const name = `${hash}|${key}`;
                    this.underEmail.set(name, (this.underEmail.get(name) ?? new Set()).add(field));
                }
                const there = things.get(key);
                things.set(key, there ? oneCopy(there, saved) : saved);
            }
            return [...things.values()].sort(oldestFirst);
        };
        return {
            pending: answered(PENDING_KEY, waiting),
            ledger: answered(LEDGER_KEY, forgotten.filter(({ entry }) => newest.has(thing(entry)))),
        };
    }

    async write(changes: ForgetQueueChanges): Promise<void> {
        const client = this.client();
        // Letting go takes what is kept under an email with it, also when this server has not read the store yet (#505): read
        // first, so an older copy is moved, or its name noted, and cannot come back to be sent after the thing is done with.
        // The removal does not wait for that read to work: what is known is let go now, and the failure has it tried again
        let unread: { error: unknown } | undefined;
        if (changes.pending.del.length > 0 || changes.ledger.del.length > 0) await this.load().catch((error: unknown) => (unread = { error }));
        const batch = client.multi();
        const put = (hash: string, entry: PendingItemForget | ForgottenItem, existing = false) =>
            batch.eval(PUT_SCRIPT, { keys: [hash], arguments: [forgetKeyOf(entry), JSON.stringify(entry), String(entry.since), ...(existing ? ['existing'] : [])] });
        const remove = (hash: string, one: ForgetQueueRemoval) => {
            for (const field of [one.key, ...(this.underEmail.get(`${hash}|${one.key}`) ?? [])]) batch.eval(REMOVE_SCRIPT, { keys: [hash], arguments: [field, String(one.since)] });
        };
        for (const entry of changes.pending.put) put(PENDING_KEY, entry);
        for (const entry of changes.pending.refuse ?? []) {
            put(PENDING_KEY, entry, true);
            for (const field of this.underEmail.get(`${PENDING_KEY}|${forgetKeyOf(entry)}`) ?? [])
                batch.eval(REFUSE_SCRIPT, { keys: [PENDING_KEY], arguments: [field, String(entry.since), String(entry.refusedSince ?? '')] });
        }
        for (const one of changes.pending.del) remove(PENDING_KEY, one);
        for (const entry of changes.ledger.put) put(LEDGER_KEY, entry);
        for (const one of changes.ledger.del) remove(LEDGER_KEY, one);
        // One transaction: a forget is never in the ledger without its waiting entry, or the other way round
        await this.within(batch.exec());
        if (unread) throw unread.error;
    }
}
