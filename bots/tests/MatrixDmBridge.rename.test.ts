/**
 * A renamed Brick's chat account takes the new name, so chat search, "is typing" and notifications stop saying the old one.
 */

import { describe, it, expect, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';

const BOT = 'bot-1';

function setup(brick: { name: string; ownerId?: string; deleted?: boolean }) {
    const client = {
        ensureRegistered: vi.fn(async () => undefined),
        setDisplayName: vi.fn(async () => undefined),
    };
    const config = { botId: BOT, name: brick.name, enabled: true, brick: { ownerId: brick.ownerId ?? 'owner', deleted: brick.deleted } };
    const getBotConfig = vi.fn(async () => config as never);
    const bridge = new MatrixDmBridge({ domain: 'matrix.test' } as never, client as never, { getBotConfig } as never);
    return { bridge, client, config, getBotConfig };
}

/** What a message does before it is answered. */
const ensureAccount = (bridge: MatrixDmBridge) => (bridge as unknown as { ensureBotAccount(botId: string): Promise<void> }).ensureBotAccount(BOT);

describe('MatrixDmBridge: a renamed Brick', () => {
    it("takes its new name in chat as soon as the owner's change arrives", async () => {
        const { bridge, client, config, getBotConfig } = setup({ name: 'Tech Bro' });
        await bridge.refreshProfile(BOT, 'owner');
        config.name = 'Midas';
        await bridge.refreshProfile(BOT, 'owner');
        expect(getBotConfig).toHaveBeenCalledWith(BOT, true);
        expect(client.setDisplayName.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['Tech Bro', 'Midas']);
    });

    it('does not take the old name back from a message that read the Brick before the rename', async () => {
        const { bridge, client, config } = setup({ name: 'Tech Bro' });
        config.name = 'Midas';
        await bridge.refreshProfile(BOT, 'owner');
        await ensureAccount(bridge);
        expect(client.setDisplayName.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['Midas']);
    });

    it('writes no name when the Brick cannot be read at the moment of writing', async () => {
        const { bridge, client, getBotConfig } = setup({ name: 'Tech Bro' });
        getBotConfig.mockRejectedValueOnce(new Error('Orbit is away'));
        await ensureAccount(bridge);
        getBotConfig.mockResolvedValueOnce(null as never);
        await ensureAccount(bridge);
        expect(client.setDisplayName).not.toHaveBeenCalled();
    });

    it('ends on the new name when the rename arrives while the old one is still being written', async () => {
        const { bridge, client, config } = setup({ name: 'Tech Bro' });
        const written: string[] = [];
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        client.setDisplayName.mockImplementation((async (_user: string, name: string) => {
            if (name === 'Tech Bro') await held;
            written.push(name);
        }) as never);
        const first = bridge.refreshProfile(BOT, 'owner');
        await vi.waitFor(() => expect(client.setDisplayName).toHaveBeenCalledTimes(1));
        config.name = 'Midas';
        const second = bridge.refreshProfile(BOT, 'owner');
        release();
        await Promise.all([first, second]);
        expect(written).toEqual(['Tech Bro', 'Midas']);
    });

    it("writes nothing for someone else's Brick or a deleted one", async () => {
        const other = setup({ name: 'Midas' });
        await other.bridge.refreshProfile(BOT, 'a-stranger');
        const gone = setup({ name: 'Midas', deleted: true });
        await gone.bridge.refreshProfile(BOT, 'owner');
        expect(other.client.setDisplayName).not.toHaveBeenCalled();
        expect(gone.client.setDisplayName).not.toHaveBeenCalled();
    });

    it('never throws when the Brick cannot be read', async () => {
        const { bridge, getBotConfig } = setup({ name: 'Midas' });
        getBotConfig.mockRejectedValueOnce(new Error('Orbit is away'));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(bridge.refreshProfile(BOT, 'owner')).resolves.toBeUndefined();
        vi.restoreAllMocks();
    });
});
