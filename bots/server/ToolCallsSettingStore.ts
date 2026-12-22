import type { EvidenceRedis } from './ComputerEvidenceStore';

/**
 * Where the bots that have "Show app use" switched OFF are remembered across a restart of this server (game #2173). A reply whose read of the
 * switch fails keeps the last value Orbit gave; after a restart there is none in memory, and without this a Brick whose owner turned the line off
 * would show it until Orbit answers. One hash, `bots:show-app-use:off`, a field per bot that is off (a bot that is on, or never read, has none).
 * Without the store (Redis down), only this process's memory keeps the value, as before.
 */
export const TOOL_CALLS_OFF_KEY = 'bots:show-app-use:off';

/** The part of the shared store this needs: the hash calls of the client the computer evidence already uses. */
export type ToolCallsRedis = Pick<EvidenceRedis, 'hSet' | 'hDel'> & {
    /** Whether one field of the hash is there (node-redis v4: 1 or true, 0 or false). */
    hExists(key: string, field: string): Promise<boolean | number>;
};

export interface ToolCallsSettingStore {
    /** Keeps the value Orbit gave for the bot. Resolves whether it is now kept (false: the store could not be reached, so it is tried again at the next answer). */
    remember(botId: string, show: boolean): Promise<boolean>;
    /** Whether the bot was last known to be OFF: true when it was, false when the store holds no off for it, undefined when the store could not be read. */
    wasOff(botId: string): Promise<boolean | undefined>;
}

export class RedisToolCallsSettingStore implements ToolCallsSettingStore {
    /** `timeoutMs`: how long a call waits for the store before it counts as not reached; a store that is up but does not answer never holds a reply up. */
    constructor(private redis: () => ToolCallsRedis | null, private timeoutMs = 1000) {}

    private async within<T>(call: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`the shared store did not answer in ${this.timeoutMs} ms`)), this.timeoutMs);
        });
        try {
            return await Promise.race([call, limit]);
        } finally {
            clearTimeout(timer);
            // A call that lost the race may still fail later: nobody waits on it
            call.catch(() => undefined);
        }
    }

    async remember(botId: string, show: boolean): Promise<boolean> {
        const client = this.redis();
        if (!client) return false;
        try {
            await this.within(show ? client.hDel(TOOL_CALLS_OFF_KEY, botId) : client.hSet(TOOL_CALLS_OFF_KEY, botId, String(Date.now())));
            return true;
        } catch {
            return false;
        }
    }

    async wasOff(botId: string): Promise<boolean | undefined> {
        const client = this.redis();
        if (!client) return undefined;
        try {
            // One field, never the whole hash of every bot that is off
            return Boolean(await this.within(client.hExists(TOOL_CALLS_OFF_KEY, botId)));
        } catch {
            return undefined;
        }
    }
}
