/**
 * A renamed Brick's chat account takes the new name, so chat search, "is typing" and notifications stop saying the old one.
 */

import { describe, it, expect, vi } from 'vitest';
import { MatrixDmBridge } from '../matrix/MatrixDmBridge';
import { DmReplyService } from '../server/DmReplyService';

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

function onMap(location: 'home' | 'visiting') {
    const live = { botId: BOT, name: 'Before', behaviorConfig: {}, brick: { ownerId: 'owner', [location]: { ownerUuid: 'person' } } };
    const saved = { botId: BOT, name: 'Before', brick: { ownerId: 'owner', deleted: false } };
    const admin = { isConfigured: () => true, getBotConfiguration: vi.fn(async () => ({ ...saved, brick: { ...saved.brick } })) };
    const service = Object.create(DmReplyService.prototype) as DmReplyService;
    Object.assign(service, {
        botManager: { getBot: () => ({ getFullConfig: () => live }), getAdminApiService: () => admin },
        configCache: new Map(),
        missingCache: new Map(),
    });
    const client = { ensureRegistered: vi.fn(), setDisplayName: vi.fn<(user: string, name: string) => Promise<void>>().mockResolvedValue(undefined) };
    const bridge = new MatrixDmBridge({ domain: 'matrix.test' } as never, client as never, {
        getBotConfig: (id: string, fresh?: boolean) => service.getBotConfig(id, fresh),
        getChatProfile: (id: string, fresh?: boolean) => service.getChatProfile(id, fresh),
    } as never);
    return { bridge, service, live, saved, admin, names: () => client.setDisplayName.mock.calls.map(([, name]) => name) };
}

describe('MatrixDmBridge: a renamed Brick', () => {
    it.each(['home', 'visiting'] as const)('keeps the saved chat name while the map still has its old one (%s)', async (place) => {
        const { bridge, service, live, saved, names } = onMap(place);
        await ensureAccount(bridge);
        saved.name = 'Midas';
        expect(service.forgetBrickOf(BOT, 'owner')).toBe(true);
        await bridge.refreshProfile(BOT, 'owner');
        await ensureAccount(bridge);
        expect(names()).toEqual(['Before', 'Midas']);
        // The map still needs its original configuration to detect the rename and reconnect.
        expect(await service.getBotConfig(BOT)).toBe(live);
        expect(live.name).toBe('Before');
        // A second rename reaches this server via the shared change notification.
        saved.name = 'ميداس';
        service.forgetBrickOf(BOT, 'owner');
        await ensureAccount(bridge);
        expect(names()).toEqual(['Before', 'Midas', 'ميداس']);
    });

    it('leaves the chat profile alone when the saved Brick cannot be read, was deleted or belongs to someone else', async () => {
        const { bridge, service, saved, admin, names } = onMap('home');
        saved.name = 'Midas';
        admin.getBotConfiguration.mockRejectedValueOnce(new Error('Unavailable'));
        await ensureAccount(bridge);
        expect(names()).toEqual([]);
        await ensureAccount(bridge);
        expect(names()).toEqual(['Midas']);
        saved.name = 'Other';
        saved.brick.deleted = true;
        service.forgetBrickOf(BOT, 'owner');
        await ensureAccount(bridge);
        saved.brick.deleted = false;
        saved.brick.ownerId = 'other';
        service.forgetBrickOf(BOT, 'owner');
        await ensureAccount(bridge);
        expect(names()).toEqual(['Midas']);
    });

    it('discards a profile read that was in flight when another server announced the rename', async () => {
        const { bridge, service, saved, admin, names } = onMap('visiting');
        const before = { ...saved };
        let finish = () => {};
        admin.getBotConfiguration.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(before))));
        const writing = ensureAccount(bridge);
        await vi.waitFor(() => expect(admin.getBotConfiguration).toHaveBeenCalledOnce());
        saved.name = 'Midas';
        service.forgetBrickOf(BOT, 'owner');
        finish();
        await writing;
        expect(names()).toEqual([]);
        await ensureAccount(bridge);
        expect(names()).toEqual(['Midas']);
    });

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
