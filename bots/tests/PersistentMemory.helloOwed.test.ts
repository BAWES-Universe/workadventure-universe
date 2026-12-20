/**
 * A Brick's chat that still owes its saved greeting (the look-up failed) keeps owing it across a restart, and stops the moment it is
 * answered: the restore done at every turn must not hand the old answer back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';

const BOT = 'brick-1';
const UUID = 'owner-uuid';
const DM = -1;
const ROOM = '!room:matrix.test';

describe('PersistentMemory: the greeting a chat still owes', () => {
    let memory: PersistentMemory;

    beforeEach(() => {
        vi.useFakeTimers();
        memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        vi.spyOn(memory.getMemoryStorage(), 'saveMemory').mockResolvedValue(undefined as never);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** What Orbit hands back after a restart: a chat whose first turn could not look up its greeting. */
    function restartedWithAnOwedGreeting(): void {
        const before = new PersistentMemory({ adminApiUrl: 'http://orbit.local', immediateSaveEnabled: false });
        before.setUserUuid(BOT, DM, UUID, true);
        before.addMessage(BOT, DM, 'hello there', 'person', 'matrix-dm');
        before.setOpening(BOT, DM, ROOM, 'owed');
        const saved = before.getMemory(BOT, DM);
        (memory as unknown as { loadedMemoriesByUuid: Map<string, unknown> }).loadedMemoriesByUuid.set(`${BOT}_${UUID}`, structuredClone(saved));
    }

    it('still owes it after a restart, and stops owing it once it was answered, for every later turn', () => {
        restartedWithAnOwedGreeting();
        memory.setUserUuid(BOT, DM, UUID, true);
        expect(memory.helloOwedIn(BOT, DM, ROOM)).toBe(true);
        // The look-up now succeeds: cleared
        memory.setOpening(BOT, DM, ROOM, 'settled');
        expect(memory.helloOwedIn(BOT, DM, ROOM)).toBe(false);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
        // Every turn sets the person again; the old snapshot must not bring the debt back
        for (let turn = 0; turn < 3; turn++) {
            vi.advanceTimersByTime(1000);
            memory.setUserUuid(BOT, DM, UUID, true);
            expect(memory.helloOwedIn(BOT, DM, ROOM)).toBe(false);
            expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
        }
    });

    it('owes it again only when a later look-up fails', () => {
        restartedWithAnOwedGreeting();
        memory.setUserUuid(BOT, DM, UUID, true);
        memory.setOpening(BOT, DM, ROOM, 'settled');
        memory.setOpening(BOT, DM, '!other:matrix.test', 'owed');
        memory.setUserUuid(BOT, DM, UUID, true);
        expect(memory.helloOwedIn(BOT, DM, '!other:matrix.test')).toBe(true);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
    });
});
