/**
 * The try of an app before it is kept (apps contract, A10): the device's engine in a thread of its own, ended from outside
 * when it does not finish. For quality only; what keeps a device safe is the engine on it (A1).
 *
 * The engine is version 1 until version 2's sources exist (engine/build.sh): an app that uses a function only version 2 has
 * fails here, and what is kept says engine 1.
 */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { AppTried } from '../../ai/DeviceAppTools';

/** How long one try may take. The device ends an app that spends 50 ms on a picture; this server is many times faster. */
export const TRY_TIMEOUT_MS = 8_000;
/** Tries running at once; the rest wait their turn. */
const AT_ONCE = 2;
let running = 0;
const waiting: Array<() => void> = [];

async function turn(): Promise<() => void> {
    if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    return () => {
        // The place is handed on, so that a newcomer can't take it before the one who waited
        const next = waiting.shift();
        if (next) next();
        else running--;
    };
}

export async function tryDeviceApp(source: string, _uses: string[], timeoutMs: number = TRY_TIMEOUT_MS): Promise<AppTried> {
    const done = await turn();
    const worker = new Worker(join(__dirname, 'tryWorker.cjs'), {
        workerData: { source, seed: 1 + Math.floor(Math.random() * 0x7fffffff) },
        resourceLimits: { maxOldGenerationSizeMb: 128 },
        execArgv: [],
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        return await new Promise<AppTried>((resolve, reject) => {
            timer = setTimeout(() => resolve({ ok: false, error: 'it did not finish: a loop that never ends, or far too much work in each picture', line: 0 }), timeoutMs);
            worker.once('message', (result: AppTried & { broken?: string }) => (result.broken ? reject(new Error(`The try could not be made (${result.broken})`)) : resolve(result)));
            worker.once('error', () => reject(new Error('The try could not be made')));
            worker.once('exit', () => reject(new Error('The try ended without an answer')));
        });
    } finally {
        clearTimeout(timer);
        void worker.terminate();
        done();
    }
}
