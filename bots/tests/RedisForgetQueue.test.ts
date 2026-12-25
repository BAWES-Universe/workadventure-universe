/**
 * The forgets Orbit has not taken yet, kept in the bot servers' shared store (Redis): one entry per thing, so two bot servers never
 * overwrite each other, written together in one transaction, and a damaged entry never stops a bot server starting.
 */
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { forgetKeyOf, MAX_FORGOTTEN_ITEMS, PUT_SCRIPT, REMOVE_SCRIPT, RedisForgetQueue, type ForgetQueueRedis } from '../memory/ForgetQueue';
import { playerIdOf } from '../utils/playerId';

/** The few Redis hash commands the queue uses, in memory. `execs` counts transactions. */
function fakeRedis() {
    const hashes = new Map<string, Map<string, string>>();
    const hash = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
    const state = { execs: 0, failExec: false };
    const client: ForgetQueueRedis = {
        hGetAll: async (key) => Object.fromEntries(hash(key)),
        multi: () => {
            const steps: Array<() => void> = [];
            const chain = {
                hSet: (key: string, field: string, value: string) => (steps.push(() => hash(key).set(field, value)), chain),
                hDel: (key: string, field: string) => (steps.push(() => hash(key).delete(field)), chain),
                // The two scripts, as Redis runs them: a put does not replace a later ask, a removal does not remove one
                eval: (script: string, options: { keys: string[]; arguments: string[] }) => {
                    steps.push(() => {
                        const [field, second, third, fourth] = options.arguments;
                        const stored = hash(options.keys[0]).get(field);
                        const rank = (since: number) => (since === 0 ? Infinity : since);
                        let storedSince: number | undefined;
                        try {
                            storedSince = (JSON.parse(stored ?? 'null') as { since?: number } | null)?.since;
                        } catch {
                            storedSince = undefined;
                        }
                        if (script === PUT_SCRIPT) {
                            if (stored === undefined && fourth === 'existing') return;
                            if (storedSince === undefined) {
                                hash(options.keys[0]).set(field, second);
                                return;
                            }
                            const kept = rank(storedSince) > rank(Number(third));
                            const [later, other] = (kept ? [stored!, second] : [second, stored!]).map((one) => JSON.parse(one) as { kind?: string; first?: number });
                            let patched = false;
                            if (!later.kind && other.kind) [later.kind, patched] = [other.kind, true];
                            if (later.first !== undefined && other.first !== undefined && other.first < later.first) [later.first, patched] = [other.first, true];
                            if (patched) hash(options.keys[0]).set(field, JSON.stringify(later));
                            else if (!kept) hash(options.keys[0]).set(field, second);
                        } else if (script === REMOVE_SCRIPT) {
                            if (stored === undefined) return;
                            if (storedSince !== undefined && rank(storedSince) > rank(Number(second))) return;
                            hash(options.keys[0]).delete(field);
                        }
                    });
                    return chain;
                },
                exec: async () => {
                    if (state.failExec) throw new Error('Redis went away');
                    state.execs++;
                    steps.forEach((step) => step());
                    return [];
                },
            };
            return chain;
        },
    };
    return { client, hashes, state, hash };
}

const pending = (itemKey: string, since = 10) => ({ botId: 'bot-1', userUuid: 'uuid-sara', itemKey, kind: 'pref', since, first: since });
const forgotten = (itemKey: string, since = 10) => ({ botId: 'bot-1', userUuid: 'uuid-sara', itemKey, since });

describe('the forget queue in the shared store', () => {
    it('writes each thing as its own entry and reads them back, the waiting list and the ledger apart', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        await queue.write({ pending: { put: [pending('a'), pending('b', 20)], del: [] }, ledger: { put: [forgotten('a'), forgotten('b', 20)], del: [] } });
        expect(redis.hash('bots:forgets:pending').size).toBe(2);
        const kept = await queue.load();
        expect(kept.pending.map((entry) => entry.itemKey)).toEqual(['a', 'b']);
        expect(kept.ledger.map((entry) => entry.itemKey)).toEqual(['a', 'b']);
        // Only the thing that changed is touched: another server's entries stay
        redis.hash('bots:forgets:pending').set('bot-2|uuid-x|z', JSON.stringify({ ...pending('z'), botId: 'bot-2', userUuid: 'uuid-x' }));
        await queue.write({ pending: { put: [], del: [{ key: forgetKeyOf(pending('a')), since: 10 }] }, ledger: { put: [], del: [] } });
        expect([...redis.hash('bots:forgets:pending').keys()].sort()).toEqual(['bot-1|uuid-sara|b', 'bot-2|uuid-x|z']);
    });

    it('lets go of what it knows of though the store cannot be read, and fails so it is tried again', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        await queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } });
        redis.client.hGetAll = async () => {
            throw new Error('Redis did not answer');
        };

        await expect(
            queue.write({ pending: { put: [], del: [{ key: forgetKeyOf(pending('a')), since: 10 }] }, ledger: { put: [], del: [] } })
        ).rejects.toThrow('did not answer');

        expect([...redis.hash('bots:forgets:pending').keys()]).toEqual([]);
    });

    it('writes a change as one transaction, so a forget is never in the ledger without being owed', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        await queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [forgotten('a')], del: [] } });
        expect(redis.state.execs).toBe(1);
    });

    it('fails, rather than pretend it wrote, while the shared store is not connected or the write is refused', async () => {
        const queue = new RedisForgetQueue(() => null);
        await expect(queue.load()).rejects.toThrow('not connected');
        await expect(queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } })).rejects.toThrow('not connected');
        const redis = fakeRedis();
        redis.state.failExec = true;
        await expect(new RedisForgetQueue(() => redis.client).write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } })).rejects.toThrow('Redis went away');
    });

    it('reads an empty store as nothing waiting, and ignores a damaged entry instead of stopping', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        expect(await queue.load()).toEqual({ pending: [], ledger: [] });
        redis.hash('bots:forgets:pending').set('x', '{ not json');
        redis.hash('bots:forgets:pending').set('y', JSON.stringify({ botId: 'bot-1' }));
        redis.hash('bots:forgets:pending').set('z', JSON.stringify(pending('good')));
        expect((await queue.load()).pending.map((entry) => entry.itemKey)).toEqual(['good']);
    });

    it('never lets go of a forget Orbit has not taken, however many are waiting', async () => {
        const redis = fakeRedis();
        for (let i = 0; i < 5003; i++) redis.hash('bots:forgets:pending').set(`k${i}`, JSON.stringify(pending(`k${i}`, i + 1)));
        const kept = await new RedisForgetQueue(() => redis.client).load();
        expect(kept.pending).toHaveLength(5003);
        expect(redis.hash('bots:forgets:pending').size).toBe(5003);
    });

    it('lets go of the oldest of the ledger beyond the safety limit, but not an entry another server replaced after it was read', async () => {
        const redis = fakeRedis();
        for (let i = 0; i < MAX_FORGOTTEN_ITEMS + 3; i++) redis.hash('bots:forgets:ledger').set(`k${i}`, JSON.stringify(forgotten(`k${i}`, i + 1)));
        const read = redis.client.hGetAll;
        let replaced = false;
        redis.client.hGetAll = async (key) => {
            const all = await read(key);
            // Another bot server asks for the oldest one again right after it was read
            if (key === 'bots:forgets:ledger' && !replaced) {
                replaced = true;
                redis.hash('bots:forgets:ledger').set('k0', JSON.stringify(forgotten('k0', 9_000_000)));
            }
            return all;
        };
        const kept = await new RedisForgetQueue(() => redis.client).load();
        expect(kept.ledger).toHaveLength(MAX_FORGOTTEN_ITEMS);
        expect(redis.hash('bots:forgets:ledger').size).toBe(MAX_FORGOTTEN_ITEMS + 1);
        expect(JSON.parse(redis.hash('bots:forgets:ledger').get('k0')!).since).toBe(9_000_000);
        expect(redis.hash('bots:forgets:ledger').has('k1')).toBe(false);
    });

    it('counts a thing still also kept under an email once towards the safety limit, so no other is let go for it', async () => {
        const redis = fakeRedis();
        const ledger = redis.hash('bots:forgets:ledger');
        for (let i = 0; i < MAX_FORGOTTEN_ITEMS - 1; i++) ledger.set(`k${i}`, JSON.stringify(forgotten(`k${i}`, i + 1)));
        const email = { ...forgotten('twice', 9_000_000), userUuid: 'sara@example.com' };
        const saved = { ...email, userUuid: playerIdOf(email.userUuid) };
        ledger.set(forgetKeyOf(email), JSON.stringify(email));
        ledger.set(forgetKeyOf(saved), JSON.stringify(saved));
        const kept = await new RedisForgetQueue(() => redis.client).load();
        // Both copies are answered as the one thing they are
        expect(kept.ledger).toHaveLength(MAX_FORGOTTEN_ITEMS);
        expect(kept.ledger.filter((entry) => entry.itemKey === 'twice')).toEqual([saved]);
        expect(ledger.has('k0')).toBe(true);
    });

    it('treats a forget with no time (0, whenever it was said) as the newest: beyond the safety limit it is the last to be let go, and it is read last', async () => {
        const redis = fakeRedis();
        redis.hash('bots:forgets:ledger').set('untimed', JSON.stringify(forgotten('untimed', 0)));
        for (let i = 0; i < MAX_FORGOTTEN_ITEMS + 2; i++) redis.hash('bots:forgets:ledger').set(`k${i}`, JSON.stringify(forgotten(`k${i}`, i + 1)));
        const kept = await new RedisForgetQueue(() => redis.client).load();
        expect(kept.ledger).toHaveLength(MAX_FORGOTTEN_ITEMS);
        expect(kept.ledger[kept.ledger.length - 1].itemKey).toBe('untimed');
        expect(redis.hash('bots:forgets:ledger').has('untimed')).toBe(true);
        expect(redis.hash('bots:forgets:ledger').has('k0')).toBe(false);
        expect(redis.hash('bots:forgets:ledger').has('k1')).toBe(false);
    });

    it('fails when the shared store does not answer in time, so a silent connection never holds a memory load or save', async () => {
        const redis = fakeRedis();
        const silent: ForgetQueueRedis = { hGetAll: () => new Promise(() => undefined), multi: () => ({ hSet: () => undefined, hDel: () => undefined, eval: () => undefined, exec: () => new Promise(() => undefined) }) };
        const queue = new RedisForgetQueue(() => silent, () => true, 20);
        await expect(queue.load()).rejects.toThrow('did not answer in time');
        await expect(queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } })).rejects.toThrow('did not answer in time');
        expect(redis.state.execs).toBe(0);
    });

    it('says it is in use only once the shared store has been reached', () => {
        let seen = false;
        const queue = new RedisForgetQueue(() => null, () => seen);
        expect(queue.inUse()).toBe(false);
        seen = true;
        expect(queue.inUse()).toBe(true);
    });

    it('never replaces or removes a later ask that another bot server stored (Sentry)', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        const key = forgetKeyOf(pending('a'));
        // This server held the ask at time 10 and is told Orbit took it; another server asked again at time 30 meanwhile
        await queue.write({ pending: { put: [pending('a', 30)], del: [] }, ledger: { put: [], del: [] } });
        await queue.write({ pending: { put: [], del: [{ key, since: 10 }] }, ledger: { put: [], del: [] } });
        expect(JSON.parse(redis.hash('bots:forgets:pending').get(key)!).since).toBe(30);
        // An older ask from this server does not replace the later one either
        await queue.write({ pending: { put: [pending('a', 20)], del: [] }, ledger: { put: [], del: [] } });
        expect(JSON.parse(redis.hash('bots:forgets:pending').get(key)!).since).toBe(30);
        // The same ask, or an earlier one, is removed
        await queue.write({ pending: { put: [], del: [{ key, since: 30 }] }, ledger: { put: [], del: [] } });
        expect(redis.hash('bots:forgets:pending').has(key)).toBe(false);
        // "Whenever it was said" (0) is the latest of all, in the ledger
        await queue.write({ pending: { put: [], del: [] }, ledger: { put: [forgotten('a', 0)], del: [] } });
        await queue.write({ pending: { put: [], del: [] }, ledger: { put: [forgotten('a', 50)], del: [{ key, since: 50 }] } });
        expect(JSON.parse(redis.hash('bots:forgets:ledger').get(key)!).since).toBe(0);
    });
});

describe('the forget queue: a refusal time never brings back a request another server saw Orbit take', () => {
    it('updates an entry that is still there, and creates nothing when it is gone', async () => {
        const redis = fakeRedis();
        const queue = new RedisForgetQueue(() => redis.client);
        const key = forgetKeyOf(pending('a'));
        await queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } });
        // Still there: the refusal time is written
        await queue.write({ pending: { put: [], del: [], refuse: [{ ...pending('a'), refusedSince: 99 }] }, ledger: { put: [], del: [] } });
        expect(JSON.parse(redis.hash('bots:forgets:pending').get(key)!).refusedSince).toBe(99);
        // Another server saw Orbit take it and removed it: this one only has a refusal time to write, and it does not create the request again
        await queue.write({ pending: { put: [], del: [{ key, since: 10 }] }, ledger: { put: [], del: [] } });
        await queue.write({ pending: { put: [], del: [], refuse: [{ ...pending('a'), refusedSince: 120 }] }, ledger: { put: [], del: [] } });
        expect(redis.hash('bots:forgets:pending').has(key)).toBe(false);
        // A new request still creates
        await queue.write({ pending: { put: [pending('a', 30)], del: [] }, ledger: { put: [], del: [] } });
        expect(redis.hash('bots:forgets:pending').has(key)).toBe(true);
    });
});

/**
 * The same rules against the real scripts: the fake above re-implements them in JS, so a change to the Lua would not show there. Runs when a Redis
 * is given in BOTS_TEST_REDIS_URL (for example `redis-server --port 6390` and redis://127.0.0.1:6390), and is skipped when there is none.
 * The CI job of the bots gives one (a Redis service) and sets BOTS_REQUIRE_REDIS: there, a missing Redis fails the run instead of skipping the tests.
 */
const REAL_REDIS = process.env.BOTS_TEST_REDIS_URL;
describe.runIf(process.env.BOTS_REQUIRE_REDIS === '1' && !REAL_REDIS)('the real Redis for the forget queue tests', () => {
    it('is given when the run requires it (CI): the scripts are never left untested', () => {
        expect(REAL_REDIS, 'BOTS_TEST_REDIS_URL is not set while BOTS_REQUIRE_REDIS=1').toBeTruthy();
    });
});
describe.skipIf(!REAL_REDIS)('the forget queue against a real Redis (the scripts themselves)', () => {
    let client: ReturnType<typeof createClient>;
    let queue: RedisForgetQueue;
    const read = async (hash: string) => Object.fromEntries(Object.entries(await client.hGetAll(hash)).map(([field, value]) => [field, JSON.parse(value)]));
    beforeAll(async () => {
        client = createClient({ url: REAL_REDIS });
        await client.connect();
        queue = new RedisForgetQueue(() => client as unknown as ForgetQueueRedis);
    });
    afterAll(async () => {
        await client.quit();
    });
    const empty = async () => void (await client.del(['bots:forgets:pending', 'bots:forgets:ledger']));

    it('does not replace a later ask with an older put, and "0" (whenever it was said) is the latest of all', async () => {
        await empty();
        const key = forgetKeyOf(pending('a'));
        await queue.write({ pending: { put: [pending('a', 30)], del: [] }, ledger: { put: [forgotten('a', 0)], del: [] } });
        await queue.write({ pending: { put: [pending('a', 20)], del: [] }, ledger: { put: [forgotten('a', 50)], del: [] } });
        expect((await read('bots:forgets:pending'))[key].since).toBe(30);
        expect((await read('bots:forgets:ledger'))[key].since).toBe(0);
        // A newer put does replace
        await queue.write({ pending: { put: [pending('a', 40)], del: [] }, ledger: { put: [], del: [] } });
        expect((await read('bots:forgets:pending'))[key].since).toBe(40);
    });

    it('does not remove a later ask with a stale removal, and removes the same or an earlier one', async () => {
        await empty();
        const key = forgetKeyOf(pending('a'));
        await queue.write({ pending: { put: [pending('a', 30)], del: [] }, ledger: { put: [forgotten('a', 0)], del: [] } });
        await queue.write({ pending: { put: [], del: [{ key, since: 10 }] }, ledger: { put: [], del: [{ key, since: 50 }] } });
        expect(Object.keys(await read('bots:forgets:pending'))).toEqual([key]);
        expect(Object.keys(await read('bots:forgets:ledger'))).toEqual([key]);
        await queue.write({ pending: { put: [], del: [{ key, since: 30 }] }, ledger: { put: [], del: [{ key, since: 0 }] } });
        expect(await read('bots:forgets:pending')).toEqual({});
        expect(await read('bots:forgets:ledger')).toEqual({});
    });

    it('loses nothing to an ask stored meanwhile: the later ask, its kind and the earlier first failure', async () => {
        await empty();
        const key = forgetKeyOf(pending('a'));
        const { kind: _none, ...unkinded } = { ...forgotten('a', 500), kind: 'pref' };
        // Another server stored a later ask with no kind after this one read the older entry it now writes
        await queue.write({ pending: { put: [{ ...pending('a', 500) }], del: [] }, ledger: { put: [unkinded], del: [] } });
        await queue.write({ pending: { put: [pending('a', 300)], del: [] }, ledger: { put: [{ ...forgotten('a', 300), kind: 'pref' }], del: [] } });
        expect((await read('bots:forgets:ledger'))[key]).toEqual({ ...forgotten('a', 500), kind: 'pref' });
        expect((await read('bots:forgets:pending'))[key]).toEqual({ ...pending('a', 500), first: 300 });
        // And the other way round: a later ask that knows no kind keeps the one that was stored
        await queue.write({ pending: { put: [], del: [] }, ledger: { put: [forgotten('a', 0)], del: [] } });
        expect((await read('bots:forgets:ledger'))[key]).toEqual({ ...forgotten('a', 0), kind: 'pref' });
    });

    it('writes a refusal time only to an entry that is still there', async () => {
        await empty();
        const key = forgetKeyOf(pending('a'));
        await queue.write({ pending: { put: [], del: [], refuse: [{ ...pending('a'), refusedSince: 99 }] }, ledger: { put: [], del: [] } });
        expect(await read('bots:forgets:pending')).toEqual({});
        await queue.write({ pending: { put: [pending('a')], del: [] }, ledger: { put: [], del: [] } });
        await queue.write({ pending: { put: [], del: [], refuse: [{ ...pending('a'), refusedSince: 99 }] }, ledger: { put: [], del: [] } });
        expect((await read('bots:forgets:pending'))[key].refusedSince).toBe(99);
    });

    const EMAIL = 'sara@example.com';
    const ID = playerIdOf(EMAIL);
    const byEmail = <T extends { botId: string; userUuid: string; itemKey: string }>(entry: T) => ({ ...entry, userUuid: EMAIL });
    const bySavedId = <T extends { userUuid: string }>(entry: T) => ({ ...entry, userUuid: ID });
    /** As an earlier release left it: under the email, written straight into the store. */
    const left = async (hash: string, entry: { botId: string; userUuid: string; itemKey: string }) => void (await client.hSet(hash, forgetKeyOf(entry), JSON.stringify(entry)));

    it('moves what an earlier release kept under an email to the saved id, made one with what is there, and takes the email out', async () => {
        await empty();
        const at = forgetKeyOf(bySavedId(pending('a')));
        await left('bots:forgets:pending', byEmail({ ...pending('a', 300), first: 100 }));
        await left('bots:forgets:ledger', byEmail({ ...forgotten('a', 300), kind: 'pref' }));
        await left('bots:forgets:ledger', bySavedId(forgotten('a', 0)));
        const kept = await queue.load();
        expect(await read('bots:forgets:pending')).toEqual({ [at]: bySavedId({ ...pending('a', 300), first: 100 }) });
        // "Whenever it was said" stands, and the kind the other one knew is kept
        expect(await read('bots:forgets:ledger')).toEqual({ [at]: bySavedId({ ...forgotten('a', 0), kind: 'pref' }) });
        expect(kept).toEqual({ pending: [bySavedId({ ...pending('a', 300), first: 100 })], ledger: [bySavedId({ ...forgotten('a', 0), kind: 'pref' })] });
        await empty();
    });

    it('keeps a whole entry under an email when what is under the saved id is damaged', async () => {
        await empty();
        const at = forgetKeyOf(bySavedId(pending('a')));
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        await client.hSet('bots:forgets:pending', at, '{"since":500}');
        expect(await queue.load()).toEqual({ pending: [bySavedId(pending('a', 300))], ledger: [] });
        expect(await read('bots:forgets:pending')).toEqual({ [at]: bySavedId(pending('a', 300)) });
        // A put is not held back by a damaged entry that says it is later either
        await client.hSet('bots:forgets:pending', at, '{"since":500}');
        await queue.write({ pending: { put: [bySavedId(pending('a', 300))], del: [] }, ledger: { put: [], del: [] } });
        expect(await read('bots:forgets:pending')).toEqual({ [at]: bySavedId(pending('a', 300)) });
        await empty();
    });

    it('does not bring back an entry another server moved, and Orbit took, after this one had read it', async () => {
        await empty();
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        let raced = false;
        const late = new RedisForgetQueue(
            () =>
                ({
                    multi: () => client.multi(),
                    hGetAll: async (hash: string) => {
                        const stored = await client.hGetAll(hash);
                        if (!raced && hash === 'bots:forgets:pending') {
                            raced = true;
                            await queue.load();
                            await queue.write({ pending: { put: [], del: [{ key: forgetKeyOf(bySavedId(pending('a'))), since: 300 }] }, ledger: { put: [], del: [] } });
                        }
                        return stored;
                    },
                }) as unknown as ForgetQueueRedis
        );
        expect(await late.load()).toEqual({ pending: [], ledger: [] });
        expect(await read('bots:forgets:pending')).toEqual({});
        await empty();
    });

    /** The real client, with `after` run once a read of the ledger has answered. */
    const watched = (after: (look: number) => Promise<void>, multi = () => client.multi()) => {
        let look = 0;
        return new RedisForgetQueue(
            () =>
                ({
                    multi,
                    hGetAll: async (hash: string) => {
                        const stored = await client.hGetAll(hash);
                        if (hash === 'bots:forgets:ledger') await after(++look);
                        return stored;
                    },
                }) as unknown as ForgetQueueRedis
        );
    };

    it('still answers what it read when the move fails, so the Forget is applied, and moves it on a later read', async () => {
        await empty();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        const failing = watched(
            async () => undefined,
            () => ({ eval: () => undefined, exec: () => Promise.reject(new Error('Redis went away')) }) as never
        );
        expect((await failing.load()).pending).toEqual([bySavedId(pending('a', 300))]);
        await queue.load();
        expect(Object.keys(await read('bots:forgets:pending'))).toEqual([forgetKeyOf(bySavedId(pending('a')))]);
        vi.restoreAllMocks();
        await empty();
    });

    it('can let go of anything it answered, though the move failed or an earlier release wrote it meanwhile', async () => {
        await empty();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        let moveFails = false;
        const late = watched(
            async (look) => {
                if (look === 1) await left('bots:forgets:pending', byEmail(pending('b', 400)));
            },
            () => {
                const real = client.multi();
                return (moveFails ? { eval: () => undefined, exec: () => Promise.reject(new Error('Redis went away')) } : real) as never;
            }
        );
        // 'b' arrives while the first move is being made, so the read after it finds it still under the email
        const kept = await late.load();
        expect(kept.pending).toEqual([bySavedId(pending('a', 300)), bySavedId(pending('b', 400))]);
        await left('bots:forgets:pending', byEmail(pending('c', 500)));
        moveFails = true;
        const again = await late.load();
        moveFails = false;
        await late.write({ pending: { put: [], del: again.pending.map((one) => ({ key: forgetKeyOf(one), since: one.since })) }, ledger: { put: [], del: [] } });
        expect(await read('bots:forgets:pending')).toEqual({});
        vi.restoreAllMocks();
        await empty();
    });

    it('keeps since when an ask has been refused, from either copy, and starts afresh for a newer ask', async () => {
        await empty();
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        await left('bots:forgets:pending', bySavedId({ ...pending('a', 300), refusedSince: 50 }));
        await left('bots:forgets:pending', byEmail(pending('b', 400)));
        await left('bots:forgets:pending', bySavedId({ ...pending('b', 300), refusedSince: 50 }));
        const kept = await queue.load();
        expect(kept.pending).toEqual([bySavedId({ ...pending('a', 300), refusedSince: 50 }), bySavedId({ ...pending('b', 400), first: 300 })]);
        await empty();
    });

    it('answers one entry for a thing kept twice when the move fails, keeping since when it has been refused', async () => {
        await empty();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        await left('bots:forgets:pending', bySavedId({ ...pending('a', 300), refusedSince: 50 }));
        const failing = watched(
            async () => undefined,
            () => ({ eval: () => undefined, exec: () => Promise.reject(new Error('Redis went away')) }) as never
        );
        expect((await failing.load()).pending).toEqual([bySavedId({ ...pending('a', 300), refusedSince: 50 })]);
        vi.restoreAllMocks();
        await empty();
    });

    it('sets and clears a refusal time on an entry that is still only under an email, without moving it', async () => {
        await empty();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        let moveFails = true;
        const failing = watched(
            async () => undefined,
            () => (moveFails ? { eval: () => undefined, exec: () => Promise.reject(new Error('Redis went away')) } : client.multi()) as never
        );
        const [kept] = (await failing.load()).pending;
        moveFails = false;
        const refuse = (entry: typeof kept) => failing.write({ pending: { put: [], del: [], refuse: [entry] }, ledger: { put: [], del: [] } });
        const stored = async () => Object.values(await read('bots:forgets:pending'));
        await refuse({ ...kept, refusedSince: 50 });
        expect(await stored()).toEqual([{ ...byEmail(pending('a', 300)), refusedSince: 50 }]);
        await refuse(kept);
        expect(await stored()).toEqual([byEmail(pending('a', 300))]);
        // An entry another server saw Orbit take is not brought back
        await empty();
        await refuse({ ...kept, refusedSince: 50 });
        expect(await stored()).toEqual([]);
        vi.restoreAllMocks();
    });

    it('lets go of a copy under an email it never read, so an older ask does not come back', async () => {
        await empty();
        await left('bots:forgets:pending', byEmail(pending('a', 300)));
        // A server that could not read the store yet: it was asked again, and Orbit took that
        await queue.write({ pending: { put: [bySavedId(pending('a', 500))], del: [] }, ledger: { put: [], del: [] } });
        await queue.write({ pending: { put: [], del: [{ key: forgetKeyOf(bySavedId(pending('a'))), since: 500 }] }, ledger: { put: [], del: [] } });
        expect(await read('bots:forgets:pending')).toEqual({});
        await empty();
    });

    it('reads what it wrote, oldest first with the untimed one last', async () => {
        await empty();
        await queue.write({ pending: { put: [], del: [] }, ledger: { put: [forgotten('untimed', 0), forgotten('late', 90), forgotten('early', 5)], del: [] } });
        expect((await queue.load()).ledger.map((entry) => entry.itemKey)).toEqual(['early', 'late', 'untimed']);
        await empty();
    });
});
