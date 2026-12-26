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
    /** What this server left, by its place in the store: a stop writes twice, and what is no longer held by then is taken out again. */
    private left = new Set<string>();
    /** Of those, the ones the store is known to have written: one of them gone since was fetched by a newer server. */
    private written = new Set<string>();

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
        // What the next server has already taken is its own to send: written again, it would only lie here
        const there = this.written.size > 0 ? await this.within(client.hGetAll(KEY)) : {};
        const taken = new Set([...this.written].filter((field) => !(field in there)));
        const write = client.multi();
        for (const field of this.left) if (!now.has(field)) write.hDel(KEY, field);
        // Also when the store does not answer in time: it may have written them
        this.left = new Set([...this.left, ...now]);
        for (const save of saves) {
            if (taken.has(place(save))) continue;
            const { personalInfo } = save.memory;
            const memory = { ...save.memory, personalInfo: { ...personalInfo, facts: [...personalInfo.facts] } };
            write.hSet(KEY, place(save), JSON.stringify({ ...save, memory }));
        }
        write.expire(KEY, KEPT_SECONDS);
        await this.within(write.exec());
        this.left = new Set([...now].filter((field) => !taken.has(field)));
        this.written = new Set(this.left);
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
