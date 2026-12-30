/**
 * Turns a picture found on a web page into the small, still thumbnail a card shows, or refuses it.
 *
 * Nothing the page sent is kept as it came: the type is read from the file's own first bytes (never from its name or what
 * the server said) and must match what the server said, SVG and anything else that is not a PNG, JPEG, GIF or WebP is refused,
 * the size is read from the header before anything is decoded (so a small file that unpacks to a huge picture is refused
 * first), the picture is decoded and drawn again onto a fresh white canvas (an animation becomes its first frame, the
 * camera's turn is applied by the decoder, and every piece of metadata is gone), and only a small JPEG is written.
 *
 * The decoding runs in a child process of its own, never in the bot server: a damaged file can crash a native decoder outright
 * (a PNG with a good header and garbage after it ends the whole process with a segmentation fault), and a picture from a web
 * page is the one input here that nobody we know has made. The child has a wall clock and, where the system has `prlimit`, a CPU
 * and a memory limit; it gets an EMPTY environment (none of the bot server's keys or tokens), and only a few decoders run at once
 * for the whole server (the others wait a short time, then the picture is a tile); whatever it does, the server only ever sees "refused".
 */
import { decoderPolicy } from './decoderPolicy';
import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple, type StdioPipe } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { existsSync } from 'node:fs';
import { MAX_PICTURE_SIDE_PX } from '../../libs/shared-utils/src/ReplyCards/limits';

export type PictureRefusal =
    | 'unsupported_type'
    | 'type_mismatch'
    | 'bad_header'
    | 'too_many_pixels'
    | 'too_small'
    | 'banner_shape'
    | 'decode_failed'
    | 'decoder_unavailable'
    | 'busy'
    | 'budget';

export class PictureRefused extends Error {
    constructor(public readonly reason: PictureRefusal) {
        super(reason);
        this.name = 'PictureRefused';
    }
}

/** The longest side of the thumbnail we write, in pixels (the card draws it in a 64 px box, so this is four times that). */
export const THUMBNAIL_SIDE_PX = 256;
if (THUMBNAIL_SIDE_PX > MAX_PICTURE_SIDE_PX) throw new Error('The thumbnail may not pass the card picture limit');
/** A picture taller or wider than this many pixels, or with more than this many in all, is refused before it is decoded. */
export const MAX_INPUT_SIDE_PX = 8192;
export const MAX_INPUT_PIXELS = 12_000_000;
/** Smaller than this on either side is an icon or a tracking pixel, not a product photo. */
export const MIN_INPUT_SIDE_PX = 100;
/** A strip wider than this against its height (or the other way round) is a banner, not a photo. */
export const MAX_ASPECT_RATIO = 3;
const JPEG_QUALITY = 80;
/** The child's wall clock, and its CPU seconds where `prlimit` exists. */
export const DECODE_TIMEOUT_MS = 5_000;
const DECODE_CPU_SECONDS = 5;
/** The child's address space where `prlimit` exists (node and the decoder library reserve about 2 GB of address space by themselves; a 12 MP picture needs about 50 MB more). */
export const DECODE_MEMORY_BYTES = 3 * 1024 * 1024 * 1024;
const PRLIMIT = '/usr/bin/prlimit';
/** Decoders running at once for the whole bot server (every Brick shares it), and how long a picture waits for a place before it is a tile. */
export const MAX_CONCURRENT_DECODES = 3;
export const DECODE_QUEUE_WAIT_MS = 1_500;
/** After a SIGKILL, how long a decoder's place is held for the child to be gone before it is given back anyway (so the cap can never drain). */
export const KILL_GRACE_MS = 2_000;

/** A few places for a job to run at once. Waiters go in order; one that waits too long gives up. */
export class Gate {
    private running = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(private readonly places: number) {}

    /**
     * Resolves true when the caller has a place (and must call `release`), false when none came free in time or `signal` was aborted while
     * waiting (the waiter leaves the line at once and its timer is cleared: a cancelled job is never handed a place it would only give back).
     */
    acquire(waitMs: number, signal?: AbortSignal): Promise<boolean> {
        if (signal?.aborted) return Promise.resolve(false);
        if (this.running < this.places) {
            this.running++;
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            const leave = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                const at = this.waiting.indexOf(turn);
                if (at >= 0) this.waiting.splice(at, 1);
            };
            const turn = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                resolve(true);
            };
            const onAbort = () => {
                leave();
                resolve(false);
            };
            const timer = setTimeout(onAbort, waitMs);
            signal?.addEventListener('abort', onAbort, { once: true });
            this.waiting.push(turn);
        });
    }

    release(): void {
        const next = this.waiting.shift();
        // The place passes straight to the next in line
        if (next) next();
        else this.running = Math.max(0, this.running - 1);
    }
}

const decoders = new Gate(MAX_CONCURRENT_DECODES);

/** Where the decoder child is given up its rights, when this server runs as root (a container's usual case). */
const SETPRIV = '/usr/bin/setpriv';
/** The unprivileged account the child runs as (`nobody`): not the bot server's own, so it can read none of the server's private files. */
export const DECODER_UID = 65534;

/** The arguments that give the child its new account: `nobody`, no extra groups, no way to gain rights back. One place, so the try and the real start cannot differ. */
function dropArgs(command: string[]): string[] {
    return [`--reuid=${DECODER_UID}`, `--regid=${DECODER_UID}`, '--clear-groups', '--no-new-privs', '--', ...command];
}

/** How the decoder child runs, for the one line the server logs about it. */
export type DecoderMode = 'nobody_via_setpriv' | 'same_user_not_root' | 'same_user_no_setpriv' | 'drop_refused';

/** Which way the decoder child will run: as `nobody` when this process is root and `setpriv` is there, otherwise as the server's own account (and why). */
export function decoderMode(
    setpriv: string | null = existsSync(SETPRIV) ? SETPRIV : null,
    uid: number | null = typeof process.getuid === 'function' ? process.getuid() : null
): DecoderMode {
    if (uid !== 0) return 'same_user_not_root';
    return setpriv === null ? 'same_user_no_setpriv' : 'nobody_via_setpriv';
}

/**
 * Whether a picture can be decoded at all here (the same test the decode makes): asked BEFORE a picture is looked for, so no outside site is
 * contacted for a picture that could only stay a tile. The account change is tried by a child process the server does not wait for on its
 * event loop; the answer is kept, and a caller whose signal ends first gets "not ready" for itself (nothing is kept from that).
 */
export async function decoderReady(signal?: AbortSignal): Promise<boolean> {
    return decoderPolicy.sameAccountAllowed || (await decoderSetup.canDrop(signal));
}

/** Whether the decoder child can be run as another account: this process is root and `setpriv` is there. */
export function canDropRights(): boolean {
    return decoderMode() === 'nobody_via_setpriv';
}

/** How long a failed try of the account change is believed (a runtime that refuses it today may allow it after a redeploy; a working one is kept). */
const DROP_PROBE_FAILED_TTL_MS = 60_000;
const DROP_PROBE_TIMEOUT_MS = 3_000;
let dropProbe: { works: boolean; at: number } | null = null;
let dropProbing: Promise<boolean> | null = null;
/** For tests: forget the answer. */
export function resetDropProbe(): void {
    dropProbe = null;
    dropProbing = null;
}
/** The kept answer of the account change, or undefined where there is none (never tried, or a failed try is old). */
export function dropCached(now: number = Date.now()): boolean | undefined {
    if (dropProbe && (dropProbe.works || now - dropProbe.at < DROP_PROBE_FAILED_TTL_MS)) return dropProbe.works;
    return undefined;
}
/** Runs the same account change the decoder child gets, on a program that does nothing, WITHOUT holding the event loop; true only if it ended cleanly. */
function tryDroppedStart(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        try {
            const child = spawn(SETPRIV, dropArgs([process.execPath, '-e', '0']), { env: {}, stdio: 'ignore', timeout: DROP_PROBE_TIMEOUT_MS });
            child.once('error', () => resolve(false));
            child.once('exit', (code) => resolve(code === 0));
        } catch {
            resolve(false);
        }
    });
}
/**
 * Whether the account change really works here (a runtime can start the server as root and still refuse the change, or `nobody` may be unable to
 * run node): tried once with a harmless program, one try for all who ask at the same time, and remembered, so a picture is not looked for at a
 * site where the decode could never run. The try runs in a child process: nothing here stops the server's other work while it runs. A caller whose
 * signal ends before the answer gets false for itself.
 */
export async function dropWorks(signal?: AbortSignal, attempt: () => Promise<boolean> = () => decoderSetup.tryDrop(), now: number = Date.now()): Promise<boolean> {
    const cached = dropCached(now);
    if (cached !== undefined) return cached;
    if (signal?.aborted) return false;
    if (!dropProbing) {
        const probing: Promise<boolean> = (async () => {
            let works = false;
            try {
                works = await attempt();
            } catch {
                works = false;
            }
            dropProbe = { works, at: Date.now() };
            return works;
        })().finally(() => {
            if (dropProbing === probing) dropProbing = null;
        });
        dropProbing = probing;
    }
    const answer = dropProbing;
    if (!signal) return answer;
    let onAbort: (() => void) | undefined;
    try {
        return await Promise.race([
            answer,
            new Promise<boolean>((resolve) => {
                onAbort = () => resolve(false);
                signal.addEventListener('abort', onAbort, { once: true });
            }),
        ]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

/** The mode, with the kept answer of the account change: a runtime that starts as root but refuses the change is `drop_refused`. */
function decoderModeTried(): DecoderMode {
    const mode = decoderMode();
    return mode === 'nobody_via_setpriv' && dropCached() === false ? 'drop_refused' : mode;
}

let modeLogged = false;
/** For tests: say the mode again. */
export function resetDecoderModeLog(): void {
    modeLogged = false;
}
/** Says once, in one line, how the decoder runs (a reason code, nothing else), so a deployment where it is the server's own account is seen. */
export function logDecoderModeOnce(mode: DecoderMode = decoderModeTried()): void {
    if (modeLogged) return;
    modeLogged = true;
    console.log(`[ReplyCards] decoder_mode:${mode}`);
}

/**
 * Starts the decoder child. It gets an empty environment, and, when the server runs as root (a container's usual case), it also runs as
 * `nobody` with no extra groups and no way to gain rights back (`setpriv`): it cannot read the bot server's own environment under
 * /proc or its private files. `prlimit` (where there is one) caps its CPU time and its memory. What this does NOT do: cut the child's
 * network. That needs a network namespace (`unshare -n`), which a container does not allow without extra rights (CAP_SYS_ADMIN), so it
 * can still open a connection; an exploit of the native decoder would get a connection but no key and no file of the server's.
 * `dropRights` is for tests: false never drops them, true drops them where possible.
 */
export function spawnDecoder(
    args: string[],
    prlimit: string | undefined = existsSync(PRLIMIT) ? PRLIMIT : undefined,
    dropRights: boolean = canDropRights()
): ChildProcessByStdio<Writable, Readable, null> {
    const options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, 'ignore'> = { stdio: ['pipe', 'pipe', 'ignore'], env: {} };
    const run = prlimit ? [prlimit, `--cpu=${DECODE_CPU_SECONDS}`, `--as=${DECODE_MEMORY_BYTES}`, '--', process.execPath, ...args] : [process.execPath, ...args];
    const command = dropRights ? [SETPRIV, ...dropArgs(run)] : run;
    return spawn(command[0], command.slice(1), options);
}

/**
 * What the child runs: the picture on its input, a thumbnail on its output (8 bytes first: width and height, 32 bits each). It
 * is plain JavaScript given with `-e`, so it needs no file of ours at a path that differs between a build and a source run.
 */
const CHILD_SOURCE = `
const { createCanvas, loadImage } = require(process.argv[1]);
const side = Number(process.argv[2]);
const quality = Number(process.argv[3]);
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', async () => {
  try {
    const decoded = await loadImage(Buffer.concat(chunks));
    const scale = Math.min(1, side / Math.max(decoded.width, decoded.height));
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(decoded, 0, 0, width, height);
    const jpeg = canvas.toBuffer('image/jpeg', quality);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    process.stdout.write(Buffer.concat([head, jpeg]), () => process.exit(0));
  } catch (error) {
    process.exit(2);
  }
});
`;

/** Where the decoder package is found: a property so that a test can make the lookup fail. */
export const decoderSetup = {
    canvasEntry: (): string => require.resolve('@napi-rs/canvas'),
    canDrop: async (signal?: AbortSignal): Promise<boolean> => canDropRights() && (await dropWorks(signal)),
    tryDrop: tryDroppedStart,
};

/**
 * Decodes and redraws in a child process. Anything but a clean answer (a crash, a signal, a hang, too much output) is
 * `decode_failed`, and it is said at once. `release` gives the decoder's place back: when the child is really gone (a killed
 * child still counts until it has exited, so no more than the cap run at the same time), or `KILL_GRACE_MS` after the kill
 * when it does not go. It is called exactly once, whatever happens.
 */
function decodeInChild(input: Buffer, timeoutMs: number, release: () => void, side: number, signal?: AbortSignal): Promise<Thumbnail> {
    return new Promise((resolve, reject) => {
        const fail = () => reject(new PictureRefused('decode_failed'));
        let released = false;
        let grace: NodeJS.Timeout | undefined;
        const giveBack = () => {
            if (released) return;
            released = true;
            if (grace) clearTimeout(grace);
            release();
        };
        // Stopped before it began (the run ended while this waited for a place): nothing is started, and the place goes back at once
        if (signal?.aborted) {
            giveBack();
            return reject(new PictureRefused('decode_failed'));
        }
        let child: ChildProcessByStdio<Writable, Readable, null>;
        try {
            // Looking the decoder package up can fail too (the package missing): the place is given back and the picture is `decode_failed`, as for a spawn that fails
            const args = ['-e', CHILD_SOURCE, decoderSetup.canvasEntry(), String(side), String(JPEG_QUALITY)];
            logDecoderModeOnce();
            child = spawnDecoder(args);
        } catch {
            giveBack();
            return fail();
        }
        const kill = () => {
            child.kill('SIGKILL');
            grace = setTimeout(giveBack, KILL_GRACE_MS);
        };
        child.on('exit', giveBack);
        const out: Buffer[] = [];
        let size = 0;
        let done = false;
        const end = (action: () => void) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onStop);
            action();
        };
        // The caller's run ending (its budget spent) ends the child too: the place stays taken until the child is really gone (giveBack on exit)
        function onStop() {
            kill();
            end(fail);
        }
        const timer = setTimeout(() => {
            kill();
            end(fail);
        }, timeoutMs);
        child.on('error', () => {
            // The child could not be started, or could not be killed: either way there is nothing more to wait for
            giveBack();
            end(fail);
        });
        child.stdin.on('error', () => undefined);
        child.stdout.on('data', (chunk: Buffer) => {
            size += chunk.length;
            // A thumbnail is a few kilobytes; much more is not ours
            if (size > 2_000_000) {
                kill();
                end(fail);
                return;
            }
            out.push(chunk);
        });
        child.on('close', (code, signal) =>
            end(() => {
                const data = Buffer.concat(out);
                if (code !== 0 || signal || data.length <= 8) return fail();
                const width = data.readUInt32BE(0);
                const height = data.readUInt32BE(4);
                const jpeg = data.subarray(8);
                if (sniffType(jpeg) !== 'jpeg' || width < 1 || height < 1 || Math.max(width, height) > side) return fail();
                resolve({ data: jpeg, mime: 'image/jpeg', width, height });
            })
        );
        if (signal?.aborted) return onStop();
        signal?.addEventListener('abort', onStop, { once: true });
        child.stdin.end(input);
    });
}

export type PictureType = 'png' | 'jpeg' | 'gif' | 'webp';

const DECLARED: Record<string, PictureType> = {
    'image/png': 'png',
    'image/jpeg': 'jpeg',
    'image/jpg': 'jpeg',
    'image/pjpeg': 'jpeg',
    'image/gif': 'gif',
    'image/webp': 'webp',
};

/** The type the file's own bytes say it is, or undefined. */
export function sniffType(data: Buffer): PictureType | undefined {
    if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
    if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1'))) return 'gif';
    if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    return undefined;
}

/** The picture's width and height as its header says, without decoding it. */
export function headerSize(data: Buffer, type: PictureType): { width: number; height: number } | undefined {
    try {
        if (type === 'png') {
            if (data.subarray(12, 16).toString('latin1') !== 'IHDR') return undefined;
            return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
        }
        if (type === 'gif') return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
        if (type === 'jpeg') {
            let offset = 2;
            while (offset + 9 < data.length) {
                if (data[offset] !== 0xff) return undefined;
                const marker = data[offset + 1];
                if (marker === 0xff) {
                    offset += 1;
                    continue;
                }
                // Start of frame (baseline, extended, progressive, lossless), but not DHT (c4), JPG (c8) or DAC (cc)
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
                }
                if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
                    offset += 2;
                    continue;
                }
                offset += 2 + data.readUInt16BE(offset + 2);
            }
            return undefined;
        }
        // WebP: lossy ("VP8 "), lossless ("VP8L") or extended ("VP8X")
        const chunk = data.subarray(12, 16).toString('latin1');
        if (chunk === 'VP8X') return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
        if (chunk === 'VP8L') {
            const bits = data.readUInt32LE(21);
            return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
        }
        if (chunk === 'VP8 ') return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
        return undefined;
    } catch {
        return undefined;
    }
}

export interface Thumbnail {
    /** A JPEG within the side limit of the requested output. */
    data: Buffer;
    mime: 'image/jpeg';
    width: number;
    height: number;
}

/**
 * The thumbnail of a picture, or a `PictureRefused` saying why not. `declaredType` is the content type the server gave:
 * it must agree with the file's own bytes.
 */
export async function makeThumbnail(input: Buffer, declaredType: string, deadline?: number, signal?: AbortSignal): Promise<Thumbnail> {
    return renderJpeg(input, declaredType, THUMBNAIL_SIDE_PX, deadline, signal);
}

/** The approved photo, without metadata or cropping. Reuse the isolated decoder and the same resource limits. */
export async function makePostImage(input: Buffer, declaredType: string): Promise<Thumbnail> {
    return renderJpeg(input, declaredType, 1440);
}

async function renderJpeg(input: Buffer, declaredType: string, side: number, deadline?: number, signal?: AbortSignal): Promise<Thumbnail> {
    const type = sniffType(input);
    if (!type) throw new PictureRefused('unsupported_type');
    if (DECLARED[declaredType.toLowerCase()] !== type) throw new PictureRefused('type_mismatch');
    const size = headerSize(input, type);
    if (!size || size.width < 1 || size.height < 1) throw new PictureRefused('bad_header');
    if (size.width > MAX_INPUT_SIDE_PX || size.height > MAX_INPUT_SIDE_PX || size.width * size.height > MAX_INPUT_PIXELS) {
        throw new PictureRefused('too_many_pixels');
    }
    if (size.width < MIN_INPUT_SIDE_PX || size.height < MIN_INPUT_SIDE_PX) throw new PictureRefused('too_small');
    if (size.width / size.height > MAX_ASPECT_RATIO || size.height / size.width > MAX_ASPECT_RATIO) {
        throw new PictureRefused('banner_shape');
    }
    // The native decoder reads a file nobody we know has made: it runs only as another account than the server's own (its files, its keys). Where
    // that cannot be (not root, no setpriv) the picture stays a tile
    if (!(await decoderReady(signal))) {
        logDecoderModeOnce();
        throw new PictureRefused(signal?.aborted ? 'budget' : 'decoder_unavailable');
    }
    // One set of places for the whole server: a picture that finds none free soon is a tile, not a wait for the words
    const wait = deadline === undefined ? DECODE_QUEUE_WAIT_MS : Math.min(DECODE_QUEUE_WAIT_MS, deadline - Date.now());
    if (wait <= 0) throw new PictureRefused('budget');
    if (!(await decoders.acquire(wait, signal))) throw new PictureRefused(signal?.aborted ? 'decode_failed' : 'busy');
    // The caller's time ran out while this waited for a place: no decoder is started, the place goes back
    if (deadline !== undefined && Date.now() >= deadline) {
        decoders.release();
        throw new PictureRefused('budget');
    }
    // The child gets what is left of the caller's time, not a fresh allowance, and ends with the caller's run. The place goes back when the
    // child is gone, not when the answer is: decodeInChild gives it back
    const allowance = deadline === undefined ? DECODE_TIMEOUT_MS : Math.min(DECODE_TIMEOUT_MS, deadline - Date.now());
    return decodeInChild(input, allowance, () => decoders.release(), side, signal);
}
