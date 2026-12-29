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

describe('MatrixDmBridge: a renamed Brick', () => {
    it("takes its new name in chat as soon as the owner's change arrives", async () => {
        const { bridge, client, config, getBotConfig } = setup({ name: 'Tech Bro' });
        await bridge.refreshProfile(BOT, 'owner');
        config.name = 'Midas';
        await bridge.refreshProfile(BOT, 'owner');
        expect(getBotConfig).toHaveBeenLastCalledWith(BOT, true);
        expect(client.setDisplayName.mock.calls.map((call) => (call as unknown[])[1])).toEqual(['Tech Bro', 'Midas']);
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
