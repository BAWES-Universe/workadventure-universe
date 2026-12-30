/**
 * What Orbit had not taken when a bot server stopped, kept in the shared store until the next one starts: a redeploy while
 * Orbit is away would otherwise lose it. The server that reads an entry back leaves it there until Orbit has taken what it
 * holds, or its person is forgotten: stopped in between, the server after it reads the entry again. A Forget that comes
 * after the read finds it in that server's memory like any other copy.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomUUID } from 'crypto';
import type { BotPlayerMemory } from './ConversationMemory';
import { playerIdOf } from '../utils/playerId';

const KEY = 'bots:memory:held';
/**
 * How long a copy lies here after the last time it changed. The hash is kept alive by whoever writes to it, and a server that
 * takes a copy and cannot send it writes it again, so each copy goes by its own time.
 */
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
    /** The highest Forget the server that kept this had heard of the Brick: the ones above it are asked before it is used. */
    heard?: number;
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

/**
 * What of a memory is left for the next server: what is kept of a person. The rest is the turn being answered, held in
 * functions and maps that do not come back from the store, and a next reply that found their remains could not start.
 */
function lasting(memory: BotPlayerMemory): BotPlayerMemory {
    const { userUuid, userId, isGuest, playerName, playerId, conversationHistory, maxHistorySize, emotions } = memory;
    const { personalInfo, relationship, lastUpdated, createdAt, feltUnread, pendingMedia, maxPendingMedia } = memory;
    return {
        ...{ userUuid, userId, isGuest, playerName, playerId, conversationHistory, maxHistorySize, emotions },
        ...{ personalInfo, relationship, lastUpdated, createdAt, feltUnread, pendingMedia, maxPendingMedia },
    };
}

/** How a sealed entry starts: then when its copy last changed, in the open, and what is sealed. */
const SEALED = /^v1:(\d+):/;

/** One key to seal with, one to tell where each sealing starts: both made from the token for this only. */
function sealKeys(secret: string): { sealing: Buffer; placing: Buffer } {
    const both = Buffer.from(hkdfSync('sha256', secret, 'held-saves', 'seal:v1', 64));
    return { sealing: both.subarray(0, 32), placing: both.subarray(32) };
}

export class HeldSaves {
    /**
     * Each server writes at places of its own: two that stop close together can each hold what the other does not, and
     * neither writes over the other. The next one joins them.
     */
    private readonly server = randomUUID();
    /** What this server left, by its place in the store: a stop writes twice, and what is no longer held by then is taken out again. */
    private left = new Set<string>();
    /** What the store is known to have written: an entry of it gone since was fetched by a newer server. */
    private written = new Map<string, string>();

    /** Entries no key here opens, said once each: they stay in the store until their days are up. */
    private readonly closed = new Set<string>();

    /** `redis` answers the client while it is connected and null while it is not. */
    constructor(
        private readonly redis: () => HeldSavesRedis | null,
        private readonly deadlineMs = 3000,
        /**
         * What is left is sealed with a key made from it: the store is shared, and it holds what people said and who they are.
         * Without one nothing is left there. `null`, for tests only, leaves it unsealed.
         */
        private readonly secret: string | null | undefined = process.env.BOT_SERVICE_TOKEN
    ) {}

    async keep(saves: HeldSave[]): Promise<void> {
        if (saves.length === 0 && this.left.size === 0) return;
        if (saves.length > 0 && this.secret !== null && !this.secret) throw new Error('There is no BOT_SERVICE_TOKEN to seal with: nothing is left in the shared store');
        const client = this.client();
        const there = this.written.size > 0 ? await this.within(client.hGetAll(KEY)) : {};
        const now = new Set<string>();
        const rows = new Map<string, string>();
        for (const save of saves) {
            const field = `${this.placeName(save.botId, playerIdOf(save.userUuid))}:${this.server}`;
            now.add(field);
            const kept = lasting(save.memory);
            const memory = { ...kept, personalInfo: { ...kept.personalInfo, facts: [...kept.personalInfo.facts] } };
            const raw = this.seal(field, save.memory.lastUpdated, JSON.stringify({ ...save, memory }));
            // What the next server has already taken is its own to send: written again unchanged, it would only lie here.
            // A newer copy than the one it took is written, or it would be lost with this process
            if (!(field in there) && this.written.get(field) === raw) continue;
            rows.set(field, raw);
        }
        const write = client.multi();
        for (const field of this.left) if (!now.has(field)) write.hDel(KEY, field);
        for (const [field, raw] of rows) write.hSet(KEY, field, raw);
        // Also when the store does not answer in time: it may have written them
        this.left = new Set([...this.left, ...rows.keys()]);
        write.expire(KEY, KEPT_SECONDS);
        await this.within(write.exec());
        this.left = new Set(rows.keys());
        this.written = rows;
    }

    /** What the last bot server left, still in the store: `drop` each one's claim once it is no longer owed. */
    async take(): Promise<Array<HeldSave & { claim: HeldClaim }>> {
        const client = this.client();
        const entries = Object.entries(await this.within(client.hGetAll(KEY)));
        const saves: Array<HeldSave & { claim: HeldClaim }> = [];
        const unreadable: HeldClaim[] = [];
        const tooOld = Date.now() - KEPT_SECONDS * 1000;
        for (const [field, raw] of entries) {
            const text = this.open(field, raw);
            if (text === null) {
                // Another server's key may open it, and a newer copy may take its place: neither is this one's to drop, until its days are up
                if (Number(SEALED.exec(raw)?.[1]) <= tooOld) {
                    unreadable.push({ field, raw });
                    continue;
                }
                if (!this.closed.has(field)) console.warn('[HeldSaves] One entry kept by the last bot server cannot be opened with this server\'s token');
                this.closed.add(field);
                continue;
            }
            try {
                const save = JSON.parse(text) as HeldSave;
                const facts = save.memory.personalInfo.facts as unknown as [string, string][];
                save.memory.personalInfo.facts = new Map(facts);
                // Dropped as an unreadable one is: only while it is still as it was read
                if (save.botId && save.userUuid && Array.isArray(save.memory.conversationHistory) && !(save.memory.lastUpdated <= tooOld)) saves.push({ ...save, claim: { field, raw } });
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

    /**
     * Which Brick and which person an entry is about, for its field's name: the names of fields lie in the open. The same two
     * give the same name under one token. An entry left under an older name opens as before: its own name is sealed with it.
     */
    private placeName(botId: string, playerId: string): string {
        if (!this.secret) return `${botId}:${playerId}`;
        const key = Buffer.from(hkdfSync('sha256', this.secret, 'held-saves', 'name:v1', 32));
        return createHmac('sha256', key).update(JSON.stringify([botId, playerId])).digest('hex').slice(0, 32);
    }

    /**
     * The same text at the same place seals the same way, so an entry is still compared as it was written. The place is
     * sealed with it: an entry moved under another does not open.
     */
    private seal(field: string, changed: number, text: string): string {
        if (!this.secret) return text;
        const start = `v1:${Math.trunc(changed) || 0}:`;
        const { sealing, placing } = sealKeys(this.secret);
        const iv = createHmac('sha256', placing).update(`${field}\n${text}`).digest().subarray(0, 12);
        const cipher = createCipheriv('aes-256-gcm', sealing, iv).setAAD(Buffer.from(start + field));
        const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
        return start + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
    }

    /** Null for what this token did not seal. */
    private open(field: string, value: string): string | null {
        const start = SEALED.exec(value)?.[0];
        if (!this.secret) return start ? null : value;
        if (!start) return null;
        const bytes = Buffer.from(value.slice(start.length), 'base64');
        try {
            const opener = createDecipheriv('aes-256-gcm', sealKeys(this.secret).sealing, bytes.subarray(0, 12), { authTagLength: 16 });
            opener.setAAD(Buffer.from(start + field)).setAuthTag(bytes.subarray(12, 28));
            return Buffer.concat([opener.update(bytes.subarray(28)), opener.final()]).toString('utf8');
        } catch {
            return null;
        }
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
