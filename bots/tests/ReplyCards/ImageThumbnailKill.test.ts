/** The decoder's place is kept until its child has really exited: a killed child is not yet gone, and no more than the cap may run. */
import { createCanvas } from '@napi-rs/canvas';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeChild extends EventEmitter {
    stdin = new PassThrough();
    stdout = new PassThrough();
    killed: string[] = [];
    kill(signal: string) {
        this.killed.push(signal);
        return true;
    }
}

const spawned: FakeChild[] = [];
vi.mock('node:child_process', () => ({
    spawn: () => {
        const child = new FakeChild();
        spawned.push(child);
        return child;
    },
}));

import { DECODE_TIMEOUT_MS, KILL_GRACE_MS, MAX_CONCURRENT_DECODES, PictureRefused, decoderSetup, makeThumbnail } from '../../services/ImageThumbnail';

function png(): Buffer {
    const canvas = createCanvas(300, 300);
    canvas.getContext('2d').fillRect(0, 0, 300, 300);
    return canvas.toBuffer('image/png');
}

const reasonOf = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof PictureRefused ? error.reason : `other:${String(error)}`;
    }
    return 'none';
};

describe('a decoder that is killed keeps its place until it has exited', () => {
    beforeEach(() => {
        spawned.length = 0;
        vi.useFakeTimers();
    });
    afterEach(() => {
        // let every place go back so the next test starts with all of them free
        for (const child of spawned) child.emit('exit', null, 'SIGKILL');
        vi.useRealTimers();
    });

    it('does not start a replacement while the killed child is still running, and does when it exits', async () => {
        const picture = png();
        const first = Array.from({ length: MAX_CONCURRENT_DECODES }, () => reasonOf(makeThumbnail(picture, 'image/png')));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        // a fourth waits for a place, a little before the others time out
        await vi.advanceTimersByTimeAsync(DECODE_TIMEOUT_MS - 100);
        const fourth = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(100);
        // they time out: the answer is given at once and the children are killed...
        expect(await Promise.all(first)).toEqual(Array(MAX_CONCURRENT_DECODES).fill('decode_failed'));
        expect(spawned.every((child) => child.killed.includes('SIGKILL'))).toBe(true);
        // ...but none has exited yet, so the fourth has no place and starts nothing
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        // one exits: its place goes to the fourth
        spawned[0].emit('exit', null, 'SIGKILL');
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES + 1);
        spawned[3].emit('exit', null, 'SIGKILL');
        spawned[3].emit('close', null, 'SIGKILL');
        expect(await fourth).toBe('decode_failed');
    });

    it('gives a place back after a grace time when a killed child never exits, so the places cannot drain', async () => {
        const picture = png();
        const first = Array.from({ length: MAX_CONCURRENT_DECODES }, () => reasonOf(makeThumbnail(picture, 'image/png')));
        await vi.advanceTimersByTimeAsync(DECODE_TIMEOUT_MS - 100);
        const next = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(100);
        await Promise.all(first);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        // the waiter's own wait ends first (busy); after the grace the places are free again for a new picture
        await vi.advanceTimersByTimeAsync(KILL_GRACE_MS + 10);
        expect(await next).toBe('busy');
        const again = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES + 1);
        spawned[MAX_CONCURRENT_DECODES].emit('exit', 0, null);
        spawned[MAX_CONCURRENT_DECODES].emit('close', 1, null);
        expect(await again).toBe('decode_failed');
    });

    it('gives the child only what is left of the caller\'s time, not a fresh allowance', async () => {
        const picture = png();
        const result = reasonOf(makeThumbnail(picture, 'image/png', Date.now() + 1500));
        await vi.advanceTimersByTimeAsync(1400);
        expect(spawned).toHaveLength(1);
        expect(spawned[0].killed).toEqual([]);
        await vi.advanceTimersByTimeAsync(100);
        // killed at the caller's deadline, long before the five seconds of a fresh allowance
        expect(spawned[0].killed).toContain('SIGKILL');
        expect(await result).toBe('decode_failed');
        spawned[0].emit('exit', null, 'SIGKILL');
    });

    it('ends the child when the caller\'s run ends, and keeps the place until the child has exited', async () => {
        const picture = png();
        const run = new AbortController();
        const first = Array.from({ length: MAX_CONCURRENT_DECODES }, () => reasonOf(makeThumbnail(picture, 'image/png', undefined, run.signal)));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        run.abort();
        expect(await Promise.all(first)).toEqual(Array(MAX_CONCURRENT_DECODES).fill('decode_failed'));
        expect(spawned.every((child) => child.killed.includes('SIGKILL'))).toBe(true);
        // the places are still taken (no child has exited yet): a new picture finds none free
        const waiting = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        spawned[0].emit('exit', null, 'SIGKILL');
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES + 1);
        // a run that already ended starts no child at all
        spawned[MAX_CONCURRENT_DECODES].emit('exit', 0, null);
        spawned[MAX_CONCURRENT_DECODES].emit('close', 1, null);
        expect(await waiting).toBe('decode_failed');
        const before = spawned.length;
        expect(await reasonOf(makeThumbnail(picture, 'image/png', undefined, run.signal))).toBe('decode_failed');
        // ... and not even one started and killed again: the count of children is the same as before
        expect(spawned).toHaveLength(before);
    });

    it('starts no child for a picture whose run ended while it waited for a place, and gives that place back', async () => {
        const picture = png();
        const run = new AbortController();
        const first = Array.from({ length: MAX_CONCURRENT_DECODES }, () => reasonOf(makeThumbnail(picture, 'image/png')));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        const waiting = reasonOf(makeThumbnail(picture, 'image/png', undefined, run.signal));
        await vi.advanceTimersByTimeAsync(0);
        run.abort();
        // the run ended: the picture leaves the line at once (no place had to free up for it), and starts nothing
        await vi.advanceTimersByTimeAsync(0);
        expect(await waiting).toBe('decode_failed');
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES);
        // a place frees up: nobody is waiting for it any more, so the next picture gets it
        spawned[0].emit('exit', 0, null);
        spawned[0].emit('close', 1, null);
        await vi.advanceTimersByTimeAsync(0);
        // its place is free again: the next picture gets a decoder
        const next = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(MAX_CONCURRENT_DECODES + 1);
        for (const child of spawned.slice(1)) {
            child.emit('exit', 0, null);
            child.emit('close', 1, null);
        }
        await next;
        await Promise.all(first);
    });

    it('gives the place back when the decoder package cannot be found, so later pictures are not turned away as busy', async () => {
        const picture = png();
        const lookup = decoderSetup.canvasEntry;
        decoderSetup.canvasEntry = () => {
            throw new Error("Cannot find module '@napi-rs/canvas'");
        };
        try {
            // more failures than there are places: every one is `decode_failed`, none is `busy`
            for (let i = 0; i < MAX_CONCURRENT_DECODES + 2; i++) {
                expect(await reasonOf(makeThumbnail(picture, 'image/png'))).toBe('decode_failed');
            }
            expect(spawned).toHaveLength(0);
        } finally {
            decoderSetup.canvasEntry = lookup;
        }
        // the lookup works again: the next picture starts a decoder
        const next = reasonOf(makeThumbnail(picture, 'image/png'));
        await vi.advanceTimersByTimeAsync(0);
        expect(spawned).toHaveLength(1);
        spawned[0].emit('exit', 0, null);
        spawned[0].emit('close', 1, null);
        expect(await next).toBe('decode_failed');
    });
});
