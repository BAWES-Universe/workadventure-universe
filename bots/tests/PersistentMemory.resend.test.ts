/**
 * A save that fails is tried again. A Forget the bot server applied (and may have reported) in between must end those
 * tries: Orbit would take what they carry for something said since.
 */
import axios from 'axios';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PersistentMemory } from '../memory/PersistentMemory';

const BOT = 'b';
const PLAYER = 7;
const UUID = 'uuid-sara';

describe('PersistentMemory: a save tried again after a Forget', () => {
    let saves: number;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubEnv('BOT_SERVICE_TOKEN', 'service-secret');
        saves = 0;
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
            if (url.endsWith('/forgotten')) return { data: {} };
            saves += 1;
            if (saves === 1) throw new Error('socket hang up');
            return { data: { status: 'saved' } };
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    async function failedSave(immediate: boolean): Promise<PersistentMemory> {
        // One kind of save at a time: the other is off, or waits far beyond the test
        const memory = new PersistentMemory({ adminApiUrl: 'http://orbit.local', debounceInterval: immediate ? 600_000 : 20, immediateSaveEnabled: immediate });
        memory.setUserUuid(BOT, PLAYER, UUID, true);
        memory.addMessage(BOT, PLAYER, 'my old secret', 'person', 'dm', false);
        if (immediate) memory.updateEmotions(BOT, PLAYER, { botEmotion: { anger: 0, happiness: 90, trust: 50, familiarity: 10 } });
        // The first try is under way or failed; the next one waits a second
        await vi.advanceTimersByTimeAsync(50);
        expect(saves).toBe(1);
        return memory;
    }

    const saidSaved = () => vi.mocked(console.log).mock.calls.filter(([line]) => /\[PersistentMemory\] .*saved/i.test(String(line))).length;

    it('does not take a 200 that is not the answer to a save as saved', async () => {
        vi.mocked(axios.post).mockImplementation(async () => ({ data: '<html>gateway</html>', status: 200 }));
        const storage = new PersistentMemory({ adminApiUrl: 'http://orbit.local' }).getMemoryStorage();
        const sent = storage.saveMemory(BOT, { userUuid: UUID, personalInfo: { facts: new Map() }, conversationHistory: [], emotions: {}, relationship: {} } as never, 'periodic');
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(sent).resolves.toBe(false);
    });

    for (const immediate of [false, true]) {
        const kind = immediate ? 'immediate' : 'periodic';
        it(`sends a failed ${kind} save again while nobody was forgotten`, async () => {
            vi.stubEnv('ENABLE_BOT_DEBUG', 'true');
            await failedSave(immediate);
            await vi.advanceTimersByTimeAsync(5000);
            expect(saves).toBe(2);
            expect(saidSaved()).toBe(1);
        });

        for (const [who, notice] of [
            ['the person', { everyone: false, userUuids: [UUID], rows: [{ id: 'f1', userUuid: UUID }] }],
            ['everyone', { everyone: true, userUuids: [], rows: [{ id: 'f1', userUuid: null }] }],
        ] as const) {
            it(`does not send a failed ${kind} save again after a Forget of ${who}`, async () => {
                vi.stubEnv('ENABLE_BOT_DEBUG', 'true');
                const memory = await failedSave(immediate);
                memory.forget(BOT, { ...notice, userUuids: [...notice.userUuids], rows: [...notice.rows] });
                await vi.advanceTimersByTimeAsync(5000);
                expect(saves).toBe(1);
                // Nothing was saved, so the log does not say it was
                expect(saidSaved()).toBe(0);
            });
        }

        it(`still sends a failed ${kind} save again after a Forget of somebody else`, async () => {
            const memory = await failedSave(immediate);
            memory.forget(BOT, { everyone: false, userUuids: ['uuid-omar'], rows: [{ id: 'f2', userUuid: 'uuid-omar' }] });
            await vi.advanceTimersByTimeAsync(5000);
            expect(saves).toBe(2);
        });
    }
});
