/**
 * What Orbit had not taken when a bot server stopped, kept in the shared store until the next one starts: a redeploy while
 * Orbit is away would otherwise lose it. An entry is taken out as it is read back, so it is only ever there while no bot
 * server holds it, and a Forget that comes after finds it in that server's memory like any other copy.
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
    memory: BotPlayerMemory;
}

export interface HeldSavesRedis {
    hGetAll(key: string): Promise<Record<string, string>>;
    multi(): {
        hSet(key: string, field: string, value: string): unknown;
        hDel(key: string, field: string): unknown;
        expire(key: string, seconds: number): unknown;
        exec(): Promise<unknown>;
    };
}

export class HeldSaves {
    /** `redis` answers the client while it is connected and null while it is not. */
    constructor(
        private readonly redis: () => HeldSavesRedis | null,
        private readonly deadlineMs = 3000
    ) {}

    async keep(saves: HeldSave[]): Promise<void> {
        if (saves.length === 0) return;
        const client = this.client();
        const write = client.multi();
        for (const save of saves) {
            const { personalInfo } = save.memory;
            const memory = { ...save.memory, personalInfo: { ...personalInfo, facts: [...personalInfo.facts] } };
            write.hSet(KEY, `${save.botId}:${playerIdOf(save.userUuid)}`, JSON.stringify({ ...save, memory }));
        }
        write.expire(KEY, KEPT_SECONDS);
        await this.within(write.exec());
    }

    async take(): Promise<HeldSave[]> {
        const client = this.client();
        const entries = Object.entries(await this.within(client.hGetAll(KEY)));
        if (entries.length === 0) return [];
        const remove = client.multi();
        for (const [field] of entries) remove.hDel(KEY, field);
        await this.within(remove.exec());
        const saves: HeldSave[] = [];
        for (const [, json] of entries) {
            try {
                const save = JSON.parse(json) as HeldSave;
                const facts = save.memory.personalInfo.facts as unknown as [string, string][];
                save.memory.personalInfo.facts = new Map(facts);
                if (save.botId && save.userUuid && Array.isArray(save.memory.conversationHistory)) saves.push(save);
            } catch {
                console.warn('[HeldSaves] One entry kept by the last bot server could not be read');
            }
        }
        return saves;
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
