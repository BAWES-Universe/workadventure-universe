import { describe, expect, it } from 'vitest';
import { KEY_FAILURES_BEFORE_ALERT, KEY_FAILURES_REPEAT_EVERY, KeyFailureRuns } from '../ai/keyFailureRuns';

describe('a key whose replies keep failing (8 Dec)', () => {
    const fail = (status?: number) => ({ failed: true, ...(status !== undefined ? { status } : {}) });

    it('is told on the third failed reply in a row, with the status of the latest', () => {
        const runs = new KeyFailureRuns();
        expect(runs.note('key-a', fail(400))).toBeUndefined();
        expect(runs.note('key-a', fail(400))).toBeUndefined();
        expect(runs.note('key-a', fail(500))).toEqual({ count: KEY_FAILURES_BEFORE_ALERT, status: 500 });
    });

    it('is not told again for the next few, then every 20th, so one broken key is a growing count and not a flood', () => {
        const runs = new KeyFailureRuns();
        const told: number[] = [];
        for (let i = 1; i <= 45; i++) if (runs.note('key-a', fail(400))) told.push(i);
        expect(told).toEqual([3, KEY_FAILURES_REPEAT_EVERY, KEY_FAILURES_REPEAT_EVERY * 2]);
    });

    it('a reply that works clears the run', () => {
        const runs = new KeyFailureRuns();
        runs.note('key-a', fail());
        runs.note('key-a', fail());
        expect(runs.note('key-a', { failed: false })).toBeUndefined();
        expect(runs.note('key-a', fail())).toBeUndefined();
        expect(runs.note('key-a', fail())).toBeUndefined();
        expect(runs.note('key-a', fail())?.count).toBe(3);
    });

    it('counts each key on its own, and ignores a reply with no key', () => {
        const runs = new KeyFailureRuns();
        for (let i = 0; i < 2; i++) {
            runs.note('key-a', fail());
            runs.note('key-b', fail());
        }
        expect(runs.note('key-a', fail())?.count).toBe(3);
        expect(runs.note('key-b', { failed: false })).toBeUndefined();
        expect(runs.note('', fail())).toBeUndefined();
    });

    it('forgets the oldest key when too many are kept', () => {
        const runs = new KeyFailureRuns();
        runs.note('first', fail());
        runs.note('first', fail());
        for (let i = 0; i < 500; i++) runs.note(`other-${i}`, fail());
        // "first" was forgotten: it starts again at one
        expect(runs.note('first', fail())).toBeUndefined();
        expect(runs.note('first', fail())).toBeUndefined();
        expect(runs.note('first', fail())?.count).toBe(3);
    });
});
