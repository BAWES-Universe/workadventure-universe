/**
 * What Orbit had not taken when a bot server stopped, kept in the shared store until the next one starts: a redeploy while
 * Orbit is away would otherwise lose it. The server that reads an entry back leaves it there until Orbit has taken what it
 * holds, or its person is forgotten: stopped in between, the server after it reads the entry again. A Forget that comes
 * after the read finds it in that server's memory like any other copy.
 */
import type { BotPlayerMemory } from './ConversationMemory';
import { playerIdOf } from '../utils/playerId';

const KEY = 'bots:memory:held';
/** Whatever was not fetched by then is dropped. */
const KEPT_SECONDS = 7 * 24 * 60 * 60;

export interface HeldSave {
    botId: string;
    userUuid: string;
    /** Begun before what Orbit holds of them had been read: that goes under it, not over it. */
    late: boolean;
    /** Orbit had them when this was kept: if it has not when this is read back, they were forgotten in between. */
    known: boolean;
    /** Orbit refused it for a copy it does not come after: that one goes under it before it is sent. */
    behind?: boolean;
    memory: BotPlayerMemory;
}

/** An entry as it was read: it is only taken out while the store still holds exactly that, or whatever it holds when `raw` is null. */
export interface HeldClaim {
    field: string;
    raw: string | null;
}

/** When the copy in an entry last changed; 0 when it cannot be read. */
function updatedAt(raw: string): number {
    try {
        return Number((JSON.parse(raw) as HeldSave).memory.lastUpdated) || 0;
    } catch {
        return 0;
    }
}

/** Takes out each field (ARGV: field, value, field, value) that still holds the value it was read with; an empty value stands for any. */
const DELETE_IF_UNCHANGED = `
for i = 1, #ARGV, 2 do
    if ARGV[i + 1] == '' or redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[i + 1] then redis.call('HDEL', KEYS[1], ARGV[i]) end
end
return 1
`;

export interface HeldSavesRedis {
    hGetAll(key: string): Promise<Record<string, string>>;
    eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    multi(): {
        hSet(key: string, field: string, value: string): unknown;
        hDel(key: string, field: string): unknown;
        expire(key: string, seconds: number): unknown;
        exec(): Promise<unknown>;
    };
}

export class HeldSaves {
    /**
     * What this server may have put at each place in the store: a stop writes twice, and what is no longer held by then is
     * taken out again, only while it is still what this server put there.
     */
    private readonly left = new Map<string, Set<string>>();
    /** What the store is known to have written: an entry of it gone since was fetched by a newer server. */
    private written = new Map<string, string>();

    /** `redis` answers the client while it is connected and null while it is not. */
    constructor(
        private readonly redis: () => HeldSavesRedis | null,
        private readonly deadlineMs = 3000
    ) {}

    async keep(saves: HeldSave[]): Promise<void> {
        if (saves.length === 0 && this.left.size === 0) return;
        const client = this.client();
        const place = (save: HeldSave) => `${save.botId}:${playerIdOf(save.userUuid)}`;
        const now = new Set(saves.map(place));
        const there = this.left.size > 0 || saves.length > 0 ? await this.within(client.hGetAll(KEY)) : {};
        const rows = new Map<string, string>();
        const theirs = new Set<string>();
        for (const save of saves) {
            const field = place(save);
            const { personalInfo } = save.memory;
            const memory = { ...save.memory, personalInfo: { ...personalInfo, facts: [...personalInfo.facts] } };
            const raw = JSON.stringify({ ...save, memory });
            // What the next server has already taken is its own to send: written again unchanged, it would only lie here.
            // A newer copy than the one it took is written, or it would be lost with this process
            if (!(field in there) && this.written.get(field) === raw) continue;
            // Another server stopping at the same time left a newer copy here: that one stays
            if (field in there && !this.left.get(field)?.has(there[field]) && updatedAt(there[field]) > save.memory.lastUpdated) {
                theirs.add(field);
                continue;
            }
            rows.set(field, raw);
        }
        const gone = [...this.left].filter(([field]) => !now.has(field)).flatMap(([field, raws]) => [...raws].map((raw) => ({ field, raw })));
        const write = client.multi();
        // Noted before the write, also when the store does not answer in time: it may have written them
        for (const [field, raw] of rows) {
            write.hSet(KEY, field, raw);
            this.left.set(field, new Set([...(this.left.get(field) ?? []), raw]));
        }
        write.expire(KEY, KEPT_SECONDS);
        await this.within(write.exec());
        await this.drop(gone);
        for (const [field] of this.left) if (!rows.has(field)) this.left.delete(field);
        for (const [field, raw] of rows) this.left.set(field, new Set([raw]));
        for (const field of theirs) this.left.delete(field);
        this.written = new Map(rows);
    }

    /** What the last bot server left, still in the store: `drop` each one's claim once it is no longer owed. */
    async take(): Promise<Array<HeldSave & { claim: HeldClaim }>> {
        const client = this.client();
        const entries = Object.entries(await this.within(client.hGetAll(KEY)));
        const saves: Array<HeldSave & { claim: HeldClaim }> = [];
        const unreadable: HeldClaim[] = [];
        for (const [field, raw] of entries) {
            try {
                const save = JSON.parse(raw) as HeldSave;
                const facts = save.memory.personalInfo.facts as unknown as [string, string][];
                save.memory.personalInfo.facts = new Map(facts);
                if (save.botId && save.userUuid && Array.isArray(save.memory.conversationHistory)) saves.push({ ...save, claim: { field, raw } });
                else unreadable.push({ field, raw });
            } catch {
                console.warn('[HeldSaves] One entry kept by the last bot server could not be read');
                unreadable.push({ field, raw });
            }
        }
        await this.drop(unreadable);
        return saves;
    }

    /** Takes entries out, each only while it is as it was read: a newer copy written since stays, unless its claim is for any. */
    async drop(claims: HeldClaim[]): Promise<void> {
        if (claims.length === 0) return;
        await this.within(this.client().eval(DELETE_IF_UNCHANGED, { keys: [KEY], arguments: claims.flatMap((claim) => [claim.field, claim.raw ?? '']) }));
    }

    private client(): HeldSavesRedis {
        const client = this.redis();
        if (!client) throw new Error('Shared store is not connected');
        return client;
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
}
