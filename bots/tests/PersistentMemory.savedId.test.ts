import { describe, expect, it } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';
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
