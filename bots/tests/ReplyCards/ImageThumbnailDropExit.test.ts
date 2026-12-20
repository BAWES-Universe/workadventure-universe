import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The child the account-change try starts: it ends the way the test says (no real setpriv is needed, so this runs as any user). */
const ends: { how: 'exit' | 'error'; code: number | null }[] = [];
const started: { command: string; args: string[] }[] = [];
vi.mock('node:child_process', () => ({
    spawn: (command: string, args: string[]) => {
        started.push({ command, args });
        const child = new EventEmitter();
        const next = ends.shift() ?? { how: 'exit' as const, code: 0 };
        queueMicrotask(() => {
            if (next.how === 'error') child.emit('error', new Error('spawn failed'));
            else child.emit('exit', next.code, null);
        });
        return child;
    },
}));

import { decoderSetup, dropCached, dropWorks, resetDropProbe } from '../../services/ImageThumbnail';

describe('the account-change try believes only a clean end', () => {
    beforeEach(() => {
        ends.length = 0;
        started.length = 0;
        resetDropProbe();
    });

    it('a runtime that refuses the change (the program ends with a failure code) does not look ready', async () => {
        ends.push({ how: 'exit', code: 1 });
        expect(await decoderSetup.tryDrop()).toBe(false);
        // Ended by a signal or the try's own time limit: no code at all, also not ready
        ends.push({ how: 'exit', code: null });
        expect(await decoderSetup.tryDrop()).toBe(false);
        // A program that cannot even be started
        ends.push({ how: 'error', code: null });
        expect(await decoderSetup.tryDrop()).toBe(false);
    });

    it('a clean end (code 0) is ready, and the try runs a harmless program with the same account change as the decoder child', async () => {
        ends.push({ how: 'exit', code: 0 });
        expect(await decoderSetup.tryDrop()).toBe(true);
        expect(started).toHaveLength(1);
        expect(started[0].command).toBe('/usr/bin/setpriv');
        expect(started[0].args).toContain(process.execPath);
    });

    it('dropWorks (the default try) is false and remembered as refused when the program ends with a failure code', async () => {
        ends.push({ how: 'exit', code: 1 });
        expect(await dropWorks()).toBe(false);
        expect(dropCached()).toBe(false);
        // Remembered: no second child is started within the minute
        expect(await dropWorks()).toBe(false);
        expect(started).toHaveLength(1);
    });
});
