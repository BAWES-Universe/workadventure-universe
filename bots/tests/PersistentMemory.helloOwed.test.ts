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

    it('keeps what a chat’s look came to when a fresher memory of the person (their chat on the map) is restored into it', () => {
        const MAP = 7;
        memory.setUserUuid(BOT, MAP, UUID, true);
        memory.addMessage(BOT, MAP, 'on the map', 'person', 'world');
        memory.setUserUuid(BOT, DM, UUID, true);
        memory.addMessage(BOT, DM, 'hello there', 'person', 'matrix-dm');
        // The map memory was there before the chat's greeting was settled, and is the fresher of the two afterwards
        vi.advanceTimersByTime(1000);
        memory.setOpening(BOT, DM, ROOM, 'settled');
        memory.setOpening(BOT, DM, '!owed:matrix.test', 'owed');
        vi.advanceTimersByTime(1000);
        memory.addMessage(BOT, MAP, 'still on the map', 'person', 'world');
        memory.setUserUuid(BOT, DM, UUID, true);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
        expect(memory.helloOwedIn(BOT, DM, '!owed:matrix.test')).toBe(true);
        // The map chat's copy knows it too, so saving that one does not lose it
        expect(memory.openingSettled(BOT, MAP, ROOM)).toBe(true);
    });

    it('keeps it when the only copy that knows is the one being restored into', () => {
        const MAP = 7;
        memory.setUserUuid(BOT, DM, UUID, true);
        memory.addMessage(BOT, DM, 'hello there', 'person', 'matrix-dm');
        memory.setOpening(BOT, DM, ROOM, 'settled');
        vi.advanceTimersByTime(1000);
        memory.setUserUuid(BOT, MAP, UUID, true);
        memory.addMessage(BOT, MAP, 'on the map', 'person', 'world');
        // A map copy and a snapshot that never heard of it
        delete memory.getMemory(BOT, MAP)!.relationship.openings;
        (memory as unknown as { loadedMemoriesByUuid: Map<string, unknown> }).loadedMemoriesByUuid.clear();
        memory.setUserUuid(BOT, DM, UUID, true);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
    });

    it('looks the greeting up again when the only chat holding it is gone and an older copy is restored', () => {
        const MAP = 7;
        memory.setUserUuid(BOT, MAP, UUID, true);
        memory.addMessage(BOT, MAP, 'on the map', 'person', 'world');
        // The snapshot of the person is taken here, before the greeting is put in
        memory.setUserUuid(BOT, DM, UUID, true);
        memory.restoreOpening(BOT, DM, 'Hi, I am your Brick.', 'matrix-dm', 0, ROOM);
        memory.setOpening(BOT, DM, ROOM, 'settled', 0);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(true);
        expect(memory.openingSettled(BOT, MAP, ROOM)).toBe(false);
        memory.clearMemory(BOT, DM);
        memory.setUserUuid(BOT, DM, UUID, true);
        expect(memory.getMemory(BOT, DM)!.conversationHistory.some((line) => line.openingOf === ROOM)).toBe(false);
        expect(memory.openingSettled(BOT, DM, ROOM)).toBe(false);
        expect(memory.helloOwedIn(BOT, DM, ROOM)).toBe(true);
    });
});
