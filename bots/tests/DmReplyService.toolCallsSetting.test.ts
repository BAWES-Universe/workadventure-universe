import { describe, expect, it, vi } from 'vitest';

/**
 * "Show app use" in a direct message (game #2173): a Brick's id is a 404 at Orbit unless it is asked for by name, which the settings read
 * never did, so a Brick's switch read as "no answer". It is read from the configuration the reply loads, which does ask for Bricks.
 */

const BRICK = '0b7c1d2e-1111-4222-8333-944455556666';

async function service(showToolCalls: boolean | undefined, answer: 'brick' | 'down' = 'brick') {
    const { DmReplyService } = await import('../server/DmReplyService');
    const config = { botId: BRICK, name: 'Guide', behaviorConfig: showToolCalls === undefined ? {} : { showToolCalls }, brick: { ownerId: 'u1', isDefault: false } };
    // Orbit's answer for a Brick: only when it is asked for by name; else the same 404 as for a bot that is not there
    const getBotConfiguration = vi.fn(async (_id: string, _ms?: number, options?: { bricks?: boolean }) => {
        if (answer === 'down') throw new Error('timeout of 10000ms exceeded');
        return options?.bricks ? config : null;
    });
    const admin = { isConfigured: () => true, getBotConfiguration };
    const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
    Object.assign(dm, {
        adminApiService: admin,
        botManager: { getBot: () => null, getAdminApiService: () => admin },
        configCache: new Map(),
        missingCache: new Map(),
        toolCallsSettings: new Map(),
        config: { type: 'dm' },
    });
    return { dm: dm as unknown as { shouldShowToolCalls(botId: string): Promise<boolean> }, getBotConfiguration };
}

describe('"Show app use" for a Brick in a direct message', () => {
    it('keeps a pasted key out of the queue and points to rotation and the key form', async () => {
        const { DmReplyService } = await import('../server/DmReplyService');
        const dm = Object.create(DmReplyService.prototype) as InstanceType<typeof DmReplyService>;
        const key = 'sk-proj-fake0123456789';
        const reply = await dm.reply(BRICK, {} as never, 'Here is my key ' + key);
        expect(reply?.text).toContain('Rotate');
        expect(reply?.text).toContain('secure key form');
        expect(reply?.text).not.toContain(key);
    }, 30_000);
    it('reads the Brick by name, so an explicit off is seen', async () => {
        const { dm, getBotConfiguration } = await service(false);
        expect(await dm.shouldShowToolCalls(BRICK)).toBe(false);
        expect(getBotConfiguration).toHaveBeenCalledWith(BRICK, 2000, { bricks: true });
    }, 30_000);
    it('shows the line for a Brick that never had the setting, or has it on', async () => {
        expect(await (await service(undefined)).dm.shouldShowToolCalls(BRICK)).toBe(true);
        expect(await (await service(true)).dm.shouldShowToolCalls(BRICK)).toBe(true);
    });
    it('shows the line when Orbit is down and nothing is known, and keeps an off that Orbit gave before', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const down = await service(false, 'down');
        expect(await down.dm.shouldShowToolCalls(BRICK)).toBe(true);
        const off = await service(false);
        expect(await off.dm.shouldShowToolCalls(BRICK)).toBe(false);
        // Orbit stops answering: the last value stands
        off.getBotConfiguration.mockRejectedValue(new Error('Orbit unavailable'));
        expect(await off.dm.shouldShowToolCalls(BRICK)).toBe(false);
        vi.restoreAllMocks();
    });
    it("applies an owner's edit to the very next reply, though the bot's configuration is cached", async () => {
        const { dm, getBotConfiguration } = await service(true);
        expect(await dm.shouldShowToolCalls(BRICK)).toBe(true);
        // The owner switches it off in Orbit
        getBotConfiguration.mockImplementation(async () => ({ botId: BRICK, name: 'Guide', behaviorConfig: { showToolCalls: false }, brick: { ownerId: 'u1', isDefault: false } }));
        expect(await dm.shouldShowToolCalls(BRICK)).toBe(false);
    });
    it("asks Orbit itself within 2 seconds, not the live bot's copy: a spawned bot's switch edit applies at once", async () => {
        const { dm, getBotConfiguration } = await service(false);
        (dm as unknown as { botManager: { getBot: () => unknown } }).botManager.getBot = () => ({ getFullConfig: () => ({ botId: BRICK, behaviorConfig: { showToolCalls: true } }) });
        expect(await dm.shouldShowToolCalls(BRICK)).toBe(false);
        expect(getBotConfiguration).toHaveBeenCalledWith(BRICK, 2000, { bricks: true });
    });
    it("a switch read at the start of the chat stands in when the read at the tools fails", async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { dm, getBotConfiguration } = await service(false);
        // The first thing a reply does: load the Brick's configuration, which says the line is off
        await (dm as unknown as { getBotConfig(botId: string): Promise<unknown> }).getBotConfig(BRICK);
        // Orbit stops answering when the tools start
        getBotConfiguration.mockRejectedValue(new Error('Orbit unavailable'));
        expect(await dm.shouldShowToolCalls(BRICK)).toBe(false);
        vi.restoreAllMocks();
    });
});
