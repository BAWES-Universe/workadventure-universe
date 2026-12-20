import { createHash, randomUUID } from 'node:crypto';
import type { DueRun, HeldNotice } from './BrickRunner';
import type { EvidenceRedis } from './ComputerEvidenceStore';

type Chat = { brickId: string; matrixUserId: string | null };
// `at` is when the pause began (what the message tells); `touched` is when this marker was last visited (what 31 idle days counts from).
type Seen = { wait: string; quiet: boolean; at: number; touched?: number };
type Fold = { grouped?: boolean; zone: string; at: number; lease?: string; until?: number };
// `next` is a pause admitted while a sender held `fold` leased: the sender may already have prepared its words, so `fold` is all it can retire.
// `tried` holds the transactions a line was already asked for (the client reuses a transaction id, so a retry returns the first message, whatever its words).
type State = { seen: Record<string, Seen>; fold?: Fold; next?: Fold; tried?: string[] };
type Store = { update<T>(key: string, change: (state: State) => T): Promise<T> };
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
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
    // Changes the store did not take (it was down or slow) and that must still happen: a finished run's reset, a sent summary's retirement. Each is applied,
    // in order, inside the next update of the same chat, so a newer wait is never judged against a marker that should be gone already.
    private owed = new Map<string, ((state: State) => void)[]>();
    // Transactions a line was asked for while the store could not record it: a retry in this process must not attach one to a message that may already be out.
    private unrecorded = new Set<string>();

    constructor(private store: Store, private ownerZone: (brickId: string, userId: string) => Promise<string | null>, private now = Date.now) {}

    /** `owe`: when the store does not take the change, it is kept and made with the next update of this chat. */
    private async edit<T>(chat: Chat, change: (state: State) => T, owe = false): Promise<T | undefined> {
        if (!chat.matrixUserId) return;
        const id = key(chat);
        const owing = [...(this.owed.get(id) ?? [])];
        let timer: ReturnType<typeof setTimeout> | undefined;
        let done: { value: T } | undefined;
        try {
            done = await Promise.race([
                this.store.update(id, (state) => {
                    for (const earlier of owing) earlier(state);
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
        const rest = (this.owed.get(id) ?? []).filter((one) => !(done && owing.includes(one)));
        if (!done && owe) rest.push(change as (state: State) => void);
        if (rest.length) this.owed.set(id, rest.slice(-50));
        else this.owed.delete(id);
        return done?.value;
    }

    async before(n: HeldNotice & { product?: string; type?: string }): Promise<'say' | 'quiet' | 'retry'> {
        // Step 11 owns grouped usage waits, gifts and recovery. Never count their runs or generate a second summary.
        if (n.type === 'gift' || (n.product && n.product !== 'goals')) return 'say';
        const group = /^(held|back)\.(.+)$/.exec(n.waitId);
        // The grouped format is enabled by Step 11's typed parser. Never classify an unknown product as a goal.
        if (group ? !n.product : !Number.isFinite(Date.parse(n.waitId))) return 'say';
        const zone = (await this.ownerZone(n.brickId, n.userId).catch(() => null)) || n.timeZone;
        if (!zone) return 'retry';
        const now = this.now();
        const item = digest(group ? 'group' : 'item', group?.[2] ?? n.itemId);
        const decision = await this.edit(n, (state) => {
            // A marker goes after 31 days nobody visited it, not 31 days after its pause began: a pause that goes on keeps being counted
            for (const [id, prior] of Object.entries(state.seen)) {
                if ((prior.touched ?? prior.at) < now - 31 * 86400000) delete state.seen[id];
            }
            const seen = state.seen[item];
            if (seen && now - (seen.touched ?? seen.at) >= 3600000) seen.touched = now;
            if (group && seen?.quiet) return 'quiet';
            if (!group && seen && (seen.quiet || seen.wait !== n.waitId)) return 'quiet';
            const start = group ? now : Date.parse(n.waitId);
            const quiet = quietAt(start, zone) || quietAt(now, zone);
            state.seen[item] = { wait: n.waitId, quiet, at: start, touched: now };
            // Coalesce overnight holds. A retry must not replace the first pause with a later timestamp.
            if (quiet && !state.fold) state.fold = { zone, at: start, grouped: !!group };
            // A sender holds the summary leased and may have its words ready already: this pause is kept apart, for the next summary
            else if (quiet && state.fold.lease && !state.next) state.next = { zone, at: start, grouped: !!group };
            return quiet ? 'quiet' : 'say';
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
            true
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
            const at = new Intl.DateTimeFormat('en-US', { timeZone: pending.zone, hour: 'numeric', minute: '2-digit' }).format(pending.at);
            pending.lease = lease;
            pending.until = now + 60000;
            // What came in before this snapshot is in its words; only what comes after is kept apart
            delete state.next;
            // A grouped wait has no original hold timestamp. Do not use the poll time as if it did.
            if (pending.grouped) return { line: 'I had to pause checks overnight, so I didn’t wake you. ' };
            return { line: `At ${at} I had to pause checks, so I didn’t wake you. ` };
        });
        if (!taken && tag) {
            this.unrecorded.add(tag);
            if (this.unrecorded.size > 200) this.unrecorded.delete(this.unrecorded.values().next().value!);
        }
        const line = taken?.line;
        if (!line) return;
        return {
            line,
            finish: (sent: boolean) =>
                this.edit(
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
                    true
                ),
        };
    }
}
