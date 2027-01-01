import { createHash, randomUUID } from 'node:crypto';
import type { BrickItemView } from './AdminApiService';
import type { DueRun, HeldNotice } from './BrickRunner';
import type { EvidenceRedis } from './ComputerEvidenceStore';

type Chat = { brickId: string; matrixUserId: string | null };
// `at` is when the pause began (what the message tells); `touched` is when this marker was last visited (what 31 idle days counts from).
// `none`: what was told is that the account has no usage at all, which is other news than a share that is used up
type Seen = { wait: string; quiet: boolean; at: number; touched?: number; none?: true };
// `several`: it covers pauses of more than one night, so no single time is true for it. `last`: the newest pause it covers, when that is not `at`.
type Fold = { grouped?: boolean; several?: boolean; zone: string; at: number; last?: number; lease?: string; until?: number };
// `next` holds what was admitted while a sender held `fold` leased: the sender may already have prepared its words, so `fold` is all it can retire.
// `tried` holds the transactions a line was already asked for (the client reuses a transaction id, so a retry returns the first message, whatever its words).
type State = { seen: Record<string, Seen>; fold?: Fold; next?: Fold; tried?: string[] };
type Store = { update<T>(key: string, change: (state: State) => T): Promise<T> };
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
// How long a sender may hold the summary before another can take it; the holder renews it while its send is still going (a send can outlast any fixed minute).
const LEASE_MS = 60000;
const HOLD_MAX_MS = 600000;
// A marker's visit time is written at most this often, and a marker is pruned only this much later than 31 idle days.
const TOUCH_EVERY_MS = 3600000;
const IDLE_MS = 31 * 86400000;
type Owed = { change: (state: State) => void; rank: number };
type Items = (brickId: string, userId: string) => Promise<{ ok: true; items: Pick<BrickItemView, 'id' | 'lastRunAt'>[] } | { ok: false }>;
// The night a time belongs to, as a day number: nine hours back on the local clock puts an evening and the morning after it on the same date. It is taken from the
// wall-clock date and hour, not from nine elapsed hours, which would name another night where the clocks change.
function nightOf(at: number, zone: string): number {
    const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
    const parts = format.formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((one) => one.type === type)?.value);
    return Math.floor(Date.UTC(part('year'), part('month') - 1, part('day'), part('hour') - 9) / 86400000);
}
/** One summary covers both: nothing admitted is dropped from it, and across nights it stops naming one time. */
function cover(into: Fold, other: Fold) {
    if (other.several || nightOf(other.at, into.zone) !== nightOf(into.at, into.zone)) into.several = true;
    into.last = Math.max(into.last ?? into.at, other.last ?? other.at);
}
const key = (chat: Chat) => 'bots:held:' + digest(chat.brickId, chat.matrixUserId!);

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
            const after = state.fold || Object.keys(state.seen).length || state.tried?.length ? JSON.stringify(state) : '';
            if (before === after || (await db.eval(swap, { keys: [key], arguments: [before, after] })) === 1) return value;
        }
        throw new Error('Busy');
    }
}

export function quietAt(at: number, zone: string): boolean {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(at));
    return hour >= 22 || hour < 9;
}

// A parked line can enrich a real reply or result. It never causes a message or a check of its own.
export class QuietHolds {
    // Changes the store did not take (it was down or slow) and that must still happen: a finished run's reset, a sent summary's retirement. Each is applied
    // inside the next update of the same chat, so a newer wait is never judged against a marker that should be gone already. One entry per thing owed (the
    // latest reset of an item, the retirement of one lease), so the list is as long as the chat has items and sends, and nothing in it is ever dropped.
    private owed = new Map<string, Map<string, Owed>>();
    // Transactions a line was asked for while the store could not record it: a retry in this process must not attach one to a message that may already be out.
    private unrecorded = new Set<string>();

    /** `storeExpected`: whether a shared store was ever meant for this server. Without one the notices go the way they did before this existed. */
    constructor(
        private store: Store,
        private ownerZone: (brickId: string, userId: string) => Promise<string | null>,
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
    private async edit<T>(chat: Chat, change: (state: State) => T, owe?: { id: string; rank?: number }): Promise<T | undefined> {
        if (!chat.matrixUserId) return;
        const id = key(chat);
        const kept = this.owed.get(id);
        const owing = kept ? [...kept.entries()] : [];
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
            const rank = owe.rank ?? 0;
            const prior = left.get(owe.id);
            if (!prior || prior.rank <= rank) left.set(owe.id, { change: change as (state: State) => void, rank });
        }
        if (left.size) this.owed.set(id, left);
        else this.owed.delete(id);
        return done?.value;
    }

    async before(n: HeldNotice & { product?: string; type?: string }): Promise<'say' | 'quiet' | 'retry'> {
        // Step 11 owns grouped usage waits, gifts and recovery. Never count their runs or generate a second summary.
        if (n.type === 'gift' || (n.product && n.product !== 'goals')) return 'say';
        const group = /^(held|back)\.(.+)$/.exec(n.waitId);
        // The grouped format is enabled by Step 11's typed parser. Never classify an unknown product as a goal.
        if (group ? !n.product : !Number.isFinite(Date.parse(n.waitId))) return 'say';
        // A server that was never meant to have a shared store sends its notices as it always did: waiting for a store that will never come would hold them for good
        if (!this.storeExpected()) return 'say';
        const zone = (await this.ownerZone(n.brickId, n.userId).catch(() => null)) || n.timeZone;
        if (!zone) return 'retry';
        const now = this.now();
        const item = digest(group ? 'group' : 'item', group?.[2] ?? n.itemId);
        // Asked before the store is, so nothing waits on Orbit inside a change
        const ran = group ? 0 : await this.lastRun(n.brickId, n.userId, n.itemId);
        const decision = await this.edit(n, (state): 'say' | 'quiet' | 'retry' => {
            // A marker goes after 31 days nobody visited it, not 31 days after its pause began: a pause that goes on keeps being counted. The visit time is written
            // at most once an hour, so it can be that much older than the last visit: the marker waits that hour longer
            for (const [id, prior] of Object.entries(state.seen)) {
                if ((prior.touched ?? prior.at) < now - IDLE_MS - TOUCH_EVERY_MS) delete state.seen[id];
            }
            let seen: Seen | undefined = state.seen[item];
            // "Used up" and "none at all" are each said when one turns into the other, with or without a run between
            if (!group && seen && !!seen.none !== !!n.noUsage) seen = undefined;
            // Another wait of an item is the same pause only while its check has not run since. Orbit's own last run time says that, so a check that
            // failed, one an older server ran and one whose reset never reached the store all count
            if (!group && seen && seen.wait !== n.waitId) {
                if (ran === undefined) return 'retry';
                if (ran >= seen.at) seen = undefined;
            }
            if (seen && now - (seen.touched ?? seen.at) >= TOUCH_EVERY_MS) seen.touched = now;
            if (group && seen?.quiet) return 'quiet';
            if (!group && seen && (seen.quiet || seen.wait !== n.waitId)) return 'quiet';
            const start = group ? now : Date.parse(n.waitId);
            // With no usage at all nothing runs and no later message is sure to come, and the person has to act: it is not folded away.
            // It is left with Orbit over the night and said as it is in the daytime
            if (!group && n.noUsage) {
                if (quietAt(now, zone)) return 'retry';
                state.seen[item] = { wait: n.waitId, quiet: false, at: start, touched: now, none: true };
                return 'say';
            }
            const quiet = quietAt(start, zone) || quietAt(now, zone);
            state.seen[item] = { wait: n.waitId, quiet, at: start, touched: now };
            if (!quiet) return 'say';
            // Coalesce overnight holds. A retry must not replace the first pause with a later timestamp.
            const pause = { zone, at: start, grouped: !!group };
            if (!state.fold) state.fold = pause;
            else if (!state.fold.lease) cover(state.fold, pause);
            // A sender holds the summary leased and may have its words ready already: this pause is kept apart, for the next summary
            else if (!state.next) state.next = pause;
            else cover(state.next, pause);
            return 'quiet';
        });
        return decision ?? 'retry';
    }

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

    /**
     * The overnight line for a real message to this chat. `transactionId`: the id the message goes under. A transaction already asked for gets no line, however
     * it ended: the client keeps one message per transaction id, so the line could be added to words that never go out.
     */
    async take(chat: Chat, transactionId?: string) {
        const lease = randomUUID(),
            now = this.now();
        const tag = transactionId ? digest('transaction', transactionId) : undefined;
        if (!this.storeExpected()) return;
        if (tag && this.unrecorded.has(tag)) return;
        const taken = await this.edit(chat, (state): { line?: string } => {
            if (tag) {
                const tried = (state.tried ??= []);
                if (tried.includes(tag)) return {};
                tried.push(tag);
                if (tried.length > 20) tried.shift();
            }
            const pending = state.fold;
            if (!pending || (pending.until ?? 0) > now || quietAt(now, pending.zone)) return {};
            pending.lease = lease;
            pending.until = now + LEASE_MS;
            // What was kept apart from a sender that gave the summary back (or went away) is part of this one; only what comes after it is kept apart
            if (state.next) cover(pending, state.next);
            delete state.next;
            const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: pending.zone, ...options }).format(pending.at);
            // A line can wait for weeks: only last night's may sound like last night
            const recent = nightOf(pending.last ?? pending.at, pending.zone) >= nightOf(now, pending.zone) - 1;
            // A grouped wait has no original hold timestamp. Do not use the poll time as if it did.
            // It ends in a blank line, so a reply that starts with a list, a heading or a code block keeps its shape
            const tail = 'so I didn’t wake you.\n\n';
            if (pending.grouped || pending.several) {
                const nights = recent ? 'overnight' : pending.several ? 'on earlier nights' : 'on an earlier night';
                return { line: `I had to pause checks ${nights}, ${tail}` };
            }
            const date = recent ? '' : `On ${format({ month: 'short', day: 'numeric' })} `;
            return { line: `${date}${recent ? 'At' : 'at'} ${format({ hour: 'numeric', minute: '2-digit' })} I had to pause checks, ${tail}` };
        });
        if (!taken && tag) {
            this.unrecorded.add(tag);
            if (this.unrecorded.size > 200) this.unrecorded.delete(this.unrecorded.values().next().value!);
        }
        const line = taken?.line;
        if (!line) return;
        // A send can take longer than the lease. The holder renews it while the send goes on, so no other sender can take the same summary meanwhile; a holder that
        // never comes back (its process is gone) stops renewing and the lease runs out. A holder that never settles is let go of after ten minutes.
        const started = this.now();
        const beat = setInterval(() => {
            if (this.now() - started > HOLD_MAX_MS) return clearInterval(beat);
            void this.edit(chat, (state) => {
                if (state.fold?.lease === lease) state.fold.until = this.now() + LEASE_MS;
            });
        }, LEASE_MS / 3);
        beat.unref?.();
        return {
            line,
            finish: (sent: boolean) => {
                clearInterval(beat);
                return this.edit(
                    chat,
                    (state) => {
                        if (state.fold?.lease !== lease) return;
                        if (sent) {
                            // The sender retires the snapshot it sent, and a pause admitted meanwhile becomes the next summary
                            delete state.fold;
                            if (state.next) state.fold = state.next;
                            delete state.next;
                        } else {
                            // Back on the shelf: whoever takes it next puts its words together afresh, so what was admitted meanwhile is in them
                            delete state.fold.lease;
                            delete state.fold.until;
                        }
                    },
                    { id: 'finish:' + lease }
                );
            },
        };
    }
}
