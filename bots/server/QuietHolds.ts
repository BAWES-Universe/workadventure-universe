import { createHash, randomUUID } from 'node:crypto';
import type { DueRun, HeldNotice } from './BrickRunner';
import type { EvidenceRedis } from './ComputerEvidenceStore';

type Chat = { brickId: string; matrixUserId: string | null };
type Seen = { wait: string; quiet: boolean; at: number };
type Fold = { grouped?: boolean; zone: string; at: number; lease?: string; until?: number };
type State = { seen: Record<string, Seen>; fold?: Fold };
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
            const after = state.fold || Object.keys(state.seen).length ? JSON.stringify(state) : '';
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
    constructor(private store: Store, private ownerZone: (brickId: string, userId: string) => Promise<string | null>, private now = Date.now) {}

    private async edit<T>(chat: Chat, change: (state: State) => T): Promise<T | undefined> {
        if (!chat.matrixUserId) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                this.store.update(key(chat), change),
                new Promise<undefined>((resolve) => {
                    timer = setTimeout(() => resolve(undefined), 750);
                }),
            ]);
        } catch {
            return undefined;
        } finally {
            if (timer) clearTimeout(timer);
        }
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
            for (const [id, prior] of Object.entries(state.seen)) {
                if (prior.at < now - 31 * 86400000) delete state.seen[id];
            }
            const seen = state.seen[item];
            if (group && seen?.quiet) return 'quiet';
            if (!group && seen && (seen.quiet || seen.wait !== n.waitId)) return 'quiet';
            const start = group ? now : Date.parse(n.waitId);
            const quiet = quietAt(start, zone) || quietAt(now, zone);
            state.seen[item] = { wait: n.waitId, quiet, at: start };
            // Coalesce overnight holds. A retry must not replace the first pause with a later timestamp.
            if (quiet && !state.fold) state.fold = { zone, at: start, grouped: !!group };
            return quiet ? 'quiet' : 'say';
        });
        return decision ?? 'retry';
    }

    async completed(run: DueRun) {
        if (run.kind === 'reminder' || run.itemReminder) return;
        const item = digest('item', run.itemId);
        await this.edit(run, (state) => {
            const old = state.seen[item];
            if (old && old.at <= Date.parse(run.dueAt)) delete state.seen[item];
        });
    }

    async take(chat: Chat) {
        const lease = randomUUID(),
            now = this.now();
        const line = await this.edit(chat, (state) => {
            const pending = state.fold;
            if (!pending || (pending.until ?? 0) > now || quietAt(now, pending.zone)) return;
            const at = new Intl.DateTimeFormat('en-US', { timeZone: pending.zone, hour: 'numeric', minute: '2-digit' }).format(pending.at);
            pending.lease = lease;
            pending.until = now + 60000;
            // A grouped wait has no original hold timestamp. Do not use the poll time as if it did.
            if (pending.grouped) return 'I had to pause checks overnight, so I didn’t wake you. ';
            return `At ${at} I had to pause checks, so I didn’t wake you. `;
        });
        if (!line) return;
        return {
            line,
            finish: (sent: boolean) =>
                this.edit(chat, (state) => {
                    if (state.fold?.lease !== lease) return;
                    if (sent) delete state.fold;
                    else {
                        delete state.fold.lease;
                        delete state.fold.until;
                    }
                }),
        };
    }
}
