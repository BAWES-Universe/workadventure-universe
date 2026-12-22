import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
import { AdminApiService } from '../server/AdminApiService';
import { playerIdOf } from '../utils/playerId';

const BOT = 'bot-1';
const SARA = 7;
const EMAIL = 'sara@example.com';

/** Orbit hands back a saved person under the id that is never their email, while this server may know them by it (#505). */
describe('a saved memory of a person known here by their email', () => {
    const restored = async () => {
        // Typed loosely on purpose: the storage is swapped for one that answers as Orbit does
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        const source: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        source.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        const saved = source.cloneMemory(source.getMemory(BOT, SARA));
        saved.userUuid = playerIdOf(EMAIL);
        memory.memoryStorage.loadMemories = async () => [saved];
        await memory.loadMemories(BOT);
        return memory;
    };

    it('is found when they join, and they keep the id the game gave for what needs their account', async () => {
        const memory = await restored();
        expect(memory.getMemoryByUserUuid(BOT, EMAIL)).not.toBeNull();
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        expect(memory.getMemory(BOT, SARA).conversationHistory.map((line: { message: string }) => line.message)).toEqual(['I love lo-fi']);
        expect(memory.getMemory(BOT, SARA).userUuid).toBe(EMAIL);
    });

    it('is forgotten when Orbit names them by the saved id', async () => {
        const memory = await restored();
        memory.setUserUuid(BOT, SARA, EMAIL, true);
        memory.forget(BOT, { everyone: false, userUuids: [playerIdOf(EMAIL)] });
        expect(memory.getMemory(BOT, SARA)?.conversationHistory ?? []).toEqual([]);
        expect(memory.getMemoryByUserUuid(BOT, EMAIL)).toBeNull();
    });
});

/** Orbit only names a person by their saved id to a bot server that says it matches them so (#505). */
describe('what Orbit is told when it is asked for Forgets', () => {
    it('says this server matches saved ids, on a save and on the privacy check', async () => {
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { hidden: false } });
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        const memory: any = new PersistentMemory({ adminApiUrl: 'http://orbit.local' });
        memory.addMessage(BOT, SARA, 'I love lo-fi', 'person', 'dm', false);
        memory.setUserUuid(BOT, SARA, 'uuid-sara', true);
        await memory.memoryStorage.saveMemories(BOT, [memory.getMemory(BOT, SARA)]);
        const admin: any = new AdminApiService('http://orbit.local', 'service-secret');
        await admin.fetchBotPrivacy(BOT, undefined);
        for (const call of [post.mock.calls[0][2], get.mock.calls[0][1]]) expect(call?.headers).toMatchObject({ 'x-player-ids': 'saved' });
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });
});
