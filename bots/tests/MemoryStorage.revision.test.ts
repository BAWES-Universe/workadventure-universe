import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../memory/MemoryStorage';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

const NOW = 1_800_000_000_000;

const memory = (userUuid = 'anna') =>
    ({ userUuid, conversationHistory: [], personalInfo: { facts: new Map() }, emotions: {}, lastUpdated: 5 } as unknown as BotPlayerMemory);

describe('MemoryStorage: the number each save goes out under', () => {
    const sent: number[] = [];
    let answer: Record<string, unknown>;

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        sent.length = 0;
        answer = { status: 'saved' };
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            for (const entry of (body as { memories: Array<{ memories: { revision: number } }> }).memories) sent.push(entry.memories.revision);
            return { status: 200, data: answer };
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const storage = () => new MemoryStorage({ adminApiUrl: 'http://orbit.test', botServiceToken: 'token', saveInterval: 1000, maxRetries: 1 });

    it('rises with every save, also within one millisecond and with a time of change that did not move', async () => {
        const one = storage();
        await one.saveMemories('bot-1', [memory(), memory('ben')]);
        await one.saveMemory('bot-1', memory(), 'immediate');
        expect(sent[1]).toBeGreaterThan(sent[0]);
        expect(sent[2]).toBeGreaterThan(sent[1]);
        expect(sent[0]).toBeGreaterThanOrEqual(NOW);
    });

    it('goes above a newer number Orbit holds, told by a save it did not write or by what it loads', async () => {
        const one = storage();
        answer = { status: 'saved', rows: [{ userUuid: 'anna', revision: 1, committed: false, stored: NOW + 60_000 }] };
        await one.saveMemory('bot-1', memory());
        answer = { status: 'saved' };
        await one.saveMemory('bot-1', memory());
        expect(sent[1]).toBeGreaterThan(NOW + 60_000);

        vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { memories: [{ userUuid: 'anna', memories: { revision: NOW + 120_000 } }] } });
        await one.loadMemories('bot-1');
        await one.saveMemory('bot-1', memory());
        expect(sent[2]).toBeGreaterThan(NOW + 120_000);
    });

    it('tries one save again under the number it first had', async () => {
        vi.mocked(axios.post).mockImplementationOnce(async (_url, body) => {
            sent.push((body as { memories: Array<{ memories: { revision: number } }> }).memories[0].memories.revision);
            throw new Error('the answer was lost');
        });
        const saving = new MemoryStorage({ adminApiUrl: 'http://orbit.test', botServiceToken: 'token', saveInterval: 1000, maxRetries: 2 }).saveMemory('bot-1', memory());
        await vi.advanceTimersByTimeAsync(5_000);
        await saving;
        expect(sent).toEqual([sent[0], sent[0]]);
    });

    it('does not follow a number no clock has reached', async () => {
        const one = storage();
        answer = { status: 'saved', rows: [{ userUuid: 'anna', revision: 1, committed: false, stored: NOW + 24 * 60 * 60 * 1000 }] };
        await one.saveMemory('bot-1', memory());
        await one.saveMemory('bot-1', memory());
        expect(sent[1]).toBeLessThan(NOW + 10 * 60 * 1000);
    });

    const row = (more: Record<string, unknown>) => (body: { memories: Array<{ userUuid: string; memories: { revision: number } }> }) => ({
        status: 'saved',
        rows: [{ userUuid: body.memories[0].userUuid, revision: body.memories[0].memories.revision, ...more }],
    });
    const answering = (make: (body: never) => Record<string, unknown>) => vi.mocked(axios.post).mockImplementation(async (_url, body) => ({ status: 200, data: make(body as never) }));

    it.each([
        ['wrote it', row({ committed: true }), true, 0],
        ['holds a copy it does not come after', row({ committed: false, stored: NOW + 1 }), false, 1],
        ['did not write it and names no other copy', row({ committed: false }), false, 0],
        ['says nothing about this person', () => ({ status: 'saved', rows: [] }), false, 0],
        ['answers for an earlier save of theirs only', () => ({ status: 'saved', rows: [{ userUuid: 'anna', revision: 1, committed: true }] }), false, 0],
        ['has deleted the Brick for good', () => ({ status: 'saved', gone: true }), true, 0],
        ['is from before the numbers', () => ({ status: 'saved' }), true, 0],
    ])('counts a save as taken by what Orbit answers for it: Orbit %s', async (_name, make, taken, refusals) => {
        answering(make);
        const refused = vi.fn();
        expect(await storage().saveMemory('bot-1', memory(), 'periodic', undefined, refused)).toBe(taken);
        expect(refused).toHaveBeenCalledTimes(refusals);
    });
});
