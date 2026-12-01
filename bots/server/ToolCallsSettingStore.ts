import type { EvidenceRedis } from './ComputerEvidenceStore';

/**
 * Where the bots that have "Show app use" switched OFF are remembered across a restart of this server (game #2173). A reply whose read of the
 * switch fails keeps the last value Orbit gave; after a restart there is none in memory, and without this a Brick whose owner turned the line off
 * would show it until Orbit answers. One hash, `bots:show-app-use:off`, a field per bot that is off (a bot that is on, or never read, has none).
 * Without the store (Redis down), only this process's memory keeps the value, as before.
 */
export const TOOL_CALLS_OFF_KEY = 'bots:show-app-use:off';

/** The part of the shared store this needs: the hash calls of the client the computer evidence already uses. */
export type ToolCallsRedis = Pick<EvidenceRedis, 'hGetAll' | 'hSet' | 'hDel'>;

export interface ToolCallsSettingStore {
    /** Keeps the value Orbit gave for the bot. Resolves whether it is now kept (false: the store could not be reached, so it is tried again at the next answer). */
    remember(botId: string, show: boolean): Promise<boolean>;
    /** Whether the bot was last known to be OFF: true when it was, false when the store holds no off for it, undefined when the store could not be read. */
    wasOff(botId: string): Promise<boolean | undefined>;
}

export class RedisToolCallsSettingStore implements ToolCallsSettingStore {
    constructor(private redis: () => ToolCallsRedis | null) {}

    async remember(botId: string, show: boolean): Promise<boolean> {
        const client = this.redis();
        if (!client) return false;
        try {
            if (show) await client.hDel(TOOL_CALLS_OFF_KEY, botId);
            else await client.hSet(TOOL_CALLS_OFF_KEY, botId, String(Date.now()));
            return true;
        } catch {
            return false;
        }
    }

    async wasOff(botId: string): Promise<boolean | undefined> {
        const client = this.redis();
        if (!client) return undefined;
        try {
            return botId in (await client.hGetAll(TOOL_CALLS_OFF_KEY));
        } catch {
            return undefined;
        }
    }
}
