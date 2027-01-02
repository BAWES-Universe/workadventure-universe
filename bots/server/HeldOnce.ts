import { createHash } from 'node:crypto';
import type { BrickItemView } from './AdminApiService';
import type { DueRun, HeldNotice } from './BrickRunner';
import type { EvidenceRedis } from './ComputerEvidenceStore';

// `wait` is the pause that was said; `at` is when it began; `touched` is when this marker was last visited (what 31 idle days counts from).
// `none`: what was told is that the account has no usage at all, which is other news than a share that is used up
type Seen = { wait: string; at: number; touched?: number; none?: true };
type State = { seen: Record<string, Seen> };
type Chat = { brickId: string; matrixUserId: string | null };
type Owed = { change: (state: State) => void; rank: number };
type Store = { update<T>(key: string, change: (state: State) => T): Promise<T> };
type Items = (brickId: string, userId: string) => Promise<{ ok: true; items: Pick<BrickItemView, 'id' | 'lastRunAt'>[] } | { ok: false }>;
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const key = (chat: Chat) => 'bots:held:' + digest(chat.brickId, chat.matrixUserId ?? '');
// A marker's visit time is written at most this often, and a marker is pruned only this much later than 31 idle days.
const TOUCH_EVERY_MS = 3600000;
const IDLE_MS = 31 * 86400000;

// Only delivery metadata, scoped to one direct chat. A concurrent worker retries with the winning state.
const swap = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1])
else redis.call('SET', KEYS[1], ARGV[2], 'EX', 2678400) end
return 1`;

export class HeldStore implements Store {
    constructor(private client: () => Pick<EvidenceRedis, 'eval'> | null) {}
    async update<T>(key: string, change: (state: State) => T): Promise<T> {
        const db = this.client();
        if (!db) throw new Error('Offline');
        for (let i = 0; i < 5; i++) {
            const before = String(await db.eval("return redis.call('GET', KEYS[1]) or ''", { keys: [key], arguments: [] }));
            const state: State = before ? JSON.parse(before) : { seen: {} };
            const value = change(state);
            const after = Object.keys(state.seen).length ? JSON.stringify(state) : '';
            if (before === after || (await db.eval(swap, { keys: [key], arguments: [before, after] })) === 1) return value;
        }
        throw new Error('Busy');
    }
}

/**
 * A paused goal or task is said once for that pause. Another wait of it is the same pause while its check has not run since.
 * It never holds a notice back for the time of day.
 */
export class HeldOnce {
    // Resets the store did not take (it was down or slow) and that must still happen. Each is applied inside the next update of the same chat, so a newer
    // wait is never judged against a marker that should be gone already. One entry per item (its latest reset), and nothing in it is ever dropped.
    private owed = new Map<string, Map<string, Owed>>();

    /** `storeExpected`: whether a shared store was ever meant for this server. Without one the notices go the way they did before this existed. */
    constructor(
        private store: Store,
        private now = Date.now,
        private storeExpected: () => boolean = () => true,
        private items?: Items
    ) {}

    /** When Orbit says the item's check last ran, however it ended and whichever server ran it; 0 when never, undefined when that cannot be read. */
    private async lastRun(brickId: string, userId: string, itemId: string): Promise<number | undefined> {
        // With no reader of Orbit's items there is nothing that could say the check ran
        if (!this.items) return 0;
        const list = await this.items(brickId, userId).catch(() => undefined);
        if (!list?.ok) return;
        const one = list.items.find((item) => item.id === itemId);
        if (!one) return;
        if (one.lastRunAt === null) return 0;
        const at = Date.parse(one.lastRunAt);
        return Number.isFinite(at) ? at : undefined;
    }

    /** `owe`: when the store does not take the change, it is kept under this name and made with the next update of this chat (a higher `rank` replaces a lower one). */
    private async edit<T>(chat: Chat, change: (state: State) => T, owe?: { id: string; rank: number }): Promise<T | undefined> {
        if (!chat.matrixUserId) return;
        const id = key(chat);
        const owing = [...(this.owed.get(id)?.entries() ?? [])];
        let timer: ReturnType<typeof setTimeout> | undefined;
        let done: { value: T } | undefined;
        try {
            done = await Promise.race([
                this.store.update(id, (state) => {
                    for (const [, earlier] of owing) earlier.change(state);
                    return { value: change(state) };
                }),
                new Promise<undefined>((resolve) => {
                    timer = setTimeout(() => resolve(undefined), 750);
                }),
            ]);
        } catch {
            done = undefined;
        } finally {
            if (timer) clearTimeout(timer);
        }
        const left = this.owed.get(id) ?? new Map<string, Owed>();
        if (done) {
            for (const [name, one] of owing) if (left.get(name) === one) left.delete(name);
        } else if (owe) {
            const prior = left.get(owe.id);
            if (!prior || prior.rank <= owe.rank) left.set(owe.id, { change: change as (state: State) => void, rank: owe.rank });
        }
        if (left.size) this.owed.set(id, left);
        else this.owed.delete(id);
        return done?.value;
    }

    async before(n: HeldNotice & { product?: string; type?: string }): Promise<'say' | 'quiet' | 'retry'> {
        const start = Date.parse(n.waitId);
        // Gifts, other products and grouped waits (`held.…`, `back.…`) are not one item's pause, and a server never meant to have a shared store says its
        // notices as it always did
        if (n.type === 'gift' || (n.product && n.product !== 'goals') || /^(held|back)\./.test(n.waitId) || !Number.isFinite(start) || !this.storeExpected()) return 'say';
        const now = this.now();
        const item = digest('item', n.itemId);
        // Asked before the store is, so nothing waits on Orbit inside a change
        const ran = await this.lastRun(n.brickId, n.userId, n.itemId);
        const decision = await this.edit(n, (state): 'say' | 'quiet' | 'retry' => {
            // A marker goes after 31 days nobody visited it, not 31 days after its pause began. The visit time is written at most once an hour, so the marker
            // waits that hour longer
            for (const [id, prior] of Object.entries(state.seen)) {
                if ((prior.touched ?? prior.at) < now - IDLE_MS - TOUCH_EVERY_MS) delete state.seen[id];
            }
            let seen: Seen | undefined = state.seen[item];
            // "Used up" and "none at all" are each said when one turns into the other, with or without a run between
            if (seen && !!seen.none !== !!n.noUsage) seen = undefined;
            // Orbit's own last run time says whether the check ran since, so a run that failed or that another server ran counts too
            if (seen && seen.wait !== n.waitId) {
                if (ran === undefined) return 'retry';
                if (ran >= seen.at) seen = undefined;
            }
            if (seen && now - (seen.touched ?? seen.at) >= TOUCH_EVERY_MS) seen.touched = now;
            if (seen && seen.wait !== n.waitId) return 'quiet';
            state.seen[item] = { wait: n.waitId, at: start, touched: now, ...(n.noUsage ? { none: true as const } : {}) };
            return 'say';
        });
        return decision ?? 'retry';
    }

    /** A run of the item was made, so its next wait is a new pause. */
    async completed(run: DueRun) {
        if (run.kind === 'reminder' || run.itemReminder) return;
        const item = digest('item', run.itemId);
        await this.edit(
            run,
            (state) => {
                const old = state.seen[item];
                if (old && old.at <= Date.parse(run.dueAt)) delete state.seen[item];
            },
            { id: 'reset:' + item, rank: Date.parse(run.dueAt) }
        );
    }
}
