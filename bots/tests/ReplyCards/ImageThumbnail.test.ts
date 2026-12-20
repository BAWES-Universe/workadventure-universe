import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import {
    Gate,
    MAX_INPUT_PIXELS,
    PictureRefused,
    headerSize,
    makeThumbnail,
    sniffType,
    spawnDecoder,
    canDropRights,
    decoderMode,
    logDecoderModeOnce,
    resetDecoderModeLog,
    DECODER_UID,
    THUMBNAIL_SIDE_PX,
    dropCached,
    dropWorks,
    resetDropProbe,
} from '../../services/ImageThumbnail';

type Format = 'png' | 'jpeg' | 'webp';
function picture(width: number, height: number, format: Format = 'png', paint = '#c04020'): Buffer {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = paint;
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#2040c0';
    context.fillRect(0, 0, Math.ceil(width / 4), Math.ceil(height / 4));
    return canvas.toBuffer(`image/${format}` as 'image/png');
}

/** A JPEG with an EXIF block that says "turn it 90 degrees" (orientation 6), put right after the start marker. */
function withOrientation(jpeg: Buffer, orientation: number): Buffer {
    const tiff = Buffer.concat([
        Buffer.from('MM\0*\0\0\0\b', 'latin1'),
        Buffer.from([0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]),
    ]);
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(body.length + 2);
    return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, body, jpeg.subarray(2)]);
}

function gif(width: number, height: number): Buffer {
    // The smallest valid GIF89a with one pixel of data; the header says the size we want
    const base = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
    base.writeUInt16LE(width, 6);
    base.writeUInt16LE(height, 8);
    return base;
}

const reasonOf = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof PictureRefused ? error.reason : `other:${String(error)}`;
    }
    return 'none';
};

describe('sniffType / headerSize', () => {
    it('reads the type from the first bytes and the size from the header', () => {
        expect(sniffType(picture(300, 200, 'png'))).toBe('png');
        expect(sniffType(picture(300, 200, 'jpeg'))).toBe('jpeg');
        expect(sniffType(picture(300, 200, 'webp'))).toBe('webp');
        expect(sniffType(gif(10, 10))).toBe('gif');
        expect(headerSize(picture(300, 200, 'png'), 'png')).toEqual({ width: 300, height: 200 });
        expect(headerSize(picture(300, 200, 'jpeg'), 'jpeg')).toEqual({ width: 300, height: 200 });
        expect(headerSize(picture(300, 200, 'webp'), 'webp')).toEqual({ width: 300, height: 200 });
        expect(headerSize(gif(321, 123), 'gif')).toEqual({ width: 321, height: 123 });
    });

    it('does not take a name or text for a picture', () => {
        expect(sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeUndefined();
        expect(sniffType(Buffer.from('GIF89'))).toBeUndefined();
        expect(sniffType(Buffer.alloc(0))).toBeUndefined();
    });

    it('does not throw on a cut header', () => {
        expect(headerSize(Buffer.from([0xff, 0xd8, 0xff]), 'jpeg')).toBeUndefined();
        expect(headerSize(picture(300, 200, 'png').subarray(0, 14), 'png')).toBeUndefined();
    });
});

describe('makeThumbnail', () => {
    it('makes a small JPEG with the longest side at most the thumbnail side', async () => {
        const thumb = await makeThumbnail(picture(1200, 900), 'image/png');
        expect(thumb.mime).toBe('image/jpeg');
        expect(sniffType(thumb.data)).toBe('jpeg');
        expect(Math.max(thumb.width, thumb.height)).toBe(THUMBNAIL_SIDE_PX);
        expect(thumb.width).toBe(256);
        expect(thumb.height).toBe(192);
        const read = await loadImage(thumb.data);
        expect([read.width, read.height]).toEqual([256, 192]);
    });

    it('starts no decoder when the time given by the caller is already spent, and still decodes inside it', async () => {
        await expect(makeThumbnail(picture(600, 400), 'image/png', Date.now() - 1)).rejects.toMatchObject({ reason: 'budget' });
        const thumb = await makeThumbnail(picture(600, 400), 'image/png', Date.now() + 10_000);
        expect(thumb.mime).toBe('image/jpeg');
    });

    it('does not make a small picture bigger', async () => {
        const thumb = await makeThumbnail(picture(200, 150, 'jpeg'), 'image/jpeg');
        expect([thumb.width, thumb.height]).toEqual([200, 150]);
    });

    it.each<[Format, string]>([
        ['png', 'image/png'],
        ['jpeg', 'image/jpeg'],
        ['webp', 'image/webp'],
    ])('takes a %s', async (format, declared) => {
        const thumb = await makeThumbnail(picture(400, 400, format), declared);
        expect(thumb.width).toBe(256);
    });

    it('turns a photo the camera held sideways, so the sides it is sized by are the right ones', async () => {
        // 400 wide, 200 high on disk, orientation 6 = shown 200 wide, 400 high
        const sideways = withOrientation(picture(400, 200, 'jpeg'), 6);
        const thumb = await makeThumbnail(sideways, 'image/jpeg');
        expect(thumb.height).toBe(256);
        expect(thumb.width).toBe(128);
    });

    it('keeps no metadata: no EXIF block and no text in what is written', async () => {
        const thumb = await makeThumbnail(withOrientation(picture(400, 400, 'jpeg'), 1), 'image/jpeg');
        expect(thumb.data.includes(Buffer.from('Exif'))).toBe(false);
        expect(thumb.data.includes(Buffer.from('Photoshop'))).toBe(false);
    });

    it('lays a transparent picture on white', async () => {
        const canvas = createCanvas(300, 300);
        const context = canvas.getContext('2d');
        context.clearRect(0, 0, 300, 300);
        const thumb = await makeThumbnail(canvas.toBuffer('image/png'), 'image/png');
        const read = await loadImage(thumb.data);
        const probe = createCanvas(read.width, read.height);
        const probeContext = probe.getContext('2d');
        probeContext.drawImage(read, 0, 0);
        const [r, g, b] = probeContext.getImageData(10, 10, 1, 1).data;
        expect(r).toBeGreaterThan(240);
        expect(g).toBeGreaterThan(240);
        expect(b).toBeGreaterThan(240);
    });

    it('refuses an SVG, text and an unknown file', async () => {
        expect(await reasonOf(makeThumbnail(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"></svg>'), 'image/svg+xml'))).toBe(
            'unsupported_type'
        );
        expect(await reasonOf(makeThumbnail(Buffer.from('hello'), 'image/png'))).toBe('unsupported_type');
    });

    it('refuses a file whose bytes are not what the server said', async () => {
        expect(await reasonOf(makeThumbnail(picture(300, 300, 'png'), 'image/jpeg'))).toBe('type_mismatch');
        expect(await reasonOf(makeThumbnail(picture(300, 300, 'png'), 'text/html'))).toBe('type_mismatch');
    });

    it('refuses an icon-sized picture and a banner strip', async () => {
        expect(await reasonOf(makeThumbnail(picture(64, 64), 'image/png'))).toBe('too_small');
        expect(await reasonOf(makeThumbnail(picture(1200, 150), 'image/png'))).toBe('banner_shape');
        expect(await reasonOf(makeThumbnail(picture(150, 1200), 'image/png'))).toBe('banner_shape');
    });

    it('reads the size from the header and refuses a huge picture before decoding anything', async () => {
        // A real 300x300 PNG whose header claims 30000 x 30000: it is refused on the header alone
        const lying = picture(300, 300);
        lying.writeUInt32BE(30000, 16);
        lying.writeUInt32BE(30000, 20);
        expect(await reasonOf(makeThumbnail(lying, 'image/png'))).toBe('too_many_pixels');
        expect(await reasonOf(makeThumbnail(gif(60000, 60000), 'image/gif'))).toBe('too_many_pixels');
        const wide = picture(300, 300);
        wide.writeUInt32BE(5000, 16);
        wide.writeUInt32BE(5000, 20);
        expect(await reasonOf(makeThumbnail(wide, 'image/png'))).toBe('too_many_pixels');
    });

    it('refuses a file that has a good header and cannot be decoded', async () => {
        const broken = Buffer.concat([picture(300, 300).subarray(0, 40), Buffer.alloc(40, 7)]);
        expect(await reasonOf(makeThumbnail(broken, 'image/png'))).toBe('decode_failed');
    });
});

describe('the decoder child', () => {
    const run = (args: string[], prlimit?: string, dropRights?: boolean) =>
        new Promise<string>((resolve) => {
            const child = spawnDecoder(args, prlimit, dropRights);
            let out = '';
            child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
            child.on('close', () => resolve(out));
            child.stdin.end();
        });

    it('has none of the bot server environment: no key, no token', async () => {
        process.env.BOT_TEST_SECRET_KEY = 'must-not-reach-the-child';
        process.env.OPENAI_API_KEY = 'must-not-reach-the-child';
        try {
            const seen = await run(['-e', 'process.stdout.write(JSON.stringify(process.env))']);
            expect(JSON.parse(seen)).toEqual({});
            expect(seen).not.toContain('must-not-reach-the-child');
        } finally {
            delete process.env.BOT_TEST_SECRET_KEY;
            delete process.env.OPENAI_API_KEY;
        }
    });

    it.skipIf(!canDropRights())('runs as nobody, with no extra groups, and cannot read the bot server\'s environment under /proc or its files', async () => {
        process.env.BOT_TEST_SECRET_KEY = 'must-not-reach-the-child';
        try {
            const script = `
              const fs = require('fs');
              const seen = { uid: process.getuid(), gid: process.getgid(), groups: process.getgroups() };
              try { fs.readFileSync('/proc/${process.pid}/environ'); seen.environ = 'read'; } catch (e) { seen.environ = e.code; }
              try { fs.readFileSync('/proc/${process.pid}/cmdline'); seen.cmdline = 'read'; } catch (e) { seen.cmdline = e.code; }
              process.stdout.write(JSON.stringify(seen));`;
            const seen = JSON.parse(await run(['-e', script], undefined, true)) as Record<string, unknown>;
            expect(seen.uid).toBe(DECODER_UID);
            expect(seen.gid).toBe(DECODER_UID);
            expect(seen.groups).toEqual([DECODER_UID]);
            expect(seen.environ).toBe('EACCES');
            // The same read as the bot server's own account works, so the refusal above is the account change and nothing else
            expect(() => readFileSync(`/proc/${process.pid}/environ`)).not.toThrow();
        } finally {
            delete process.env.BOT_TEST_SECRET_KEY;
        }
    });

    it.skipIf(!canDropRights())('still decodes a picture as nobody (the decoder library and node are readable by that account)', async () => {
        const thumbnail = await makeThumbnail(picture(400, 300, 'png'), 'image/png');
        expect(Math.max(thumbnail.width, thumbnail.height)).toBe(THUMBNAIL_SIDE_PX);
    });

    it.skipIf(!existsSync('/usr/bin/prlimit'))('has a memory cap, and still decodes the biggest picture we accept', async () => {
        // Asking for far more memory than the cap fails inside the child
        const greedy = await run(
            ['-e', "try { const a = []; for (let i = 0; i < 64; i++) a.push(Buffer.alloc(100 * 1024 * 1024, 1)); process.stdout.write('allowed'); } catch (e) { process.stdout.write('refused'); }"],
            '/usr/bin/prlimit'
        );
        expect(greedy).toBe('refused');
        const side = Math.floor(Math.sqrt(MAX_INPUT_PIXELS));
        const thumbnail = await makeThumbnail(picture(side, side, 'png'), 'image/png');
        expect(Math.max(thumbnail.width, thumbnail.height)).toBe(THUMBNAIL_SIDE_PX);
    });
});

describe('a decoder that cannot run as another account', () => {
    it('does not decode: the picture stays a tile (decoder_unavailable) and no child is started', async () => {
        const { decoderSetup } = await import('../../services/ImageThumbnail');
        const { decoderPolicy } = await import('../../services/decoderPolicy');
        decoderPolicy.sameAccountAllowed = false;
        const lookup = vi.spyOn(decoderSetup, 'canvasEntry');
        const cannotDrop = vi.spyOn(decoderSetup, 'canDrop').mockResolvedValue(false);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            expect(await reasonOf(makeThumbnail(picture(600, 400), 'image/png'))).toBe('decoder_unavailable');
            expect(lookup).not.toHaveBeenCalled();
        } finally {
            decoderPolicy.sameAccountAllowed = true;
            lookup.mockRestore();
            cannotDrop.mockRestore();
            log.mockRestore();
        }
    });
});

describe('trying the account change before a picture is looked for', () => {
    it('is false where the change is refused, and the refusal is believed for a minute only', async () => {
        resetDropProbe();
        const refused = vi.fn(async () => false);
        expect(await dropWorks(undefined, refused, 1_000)).toBe(false);
        expect(dropCached(Date.now())).toBe(false);
        expect(await dropWorks(undefined, refused, Date.now())).toBe(false);
        expect(refused).toHaveBeenCalledTimes(1);
        // A minute later the refusal is not believed any more: the change is tried again
        expect(dropCached(Date.now() + 61_000)).toBeUndefined();
        resetDropProbe();
    });

    it('keeps a working change without trying again, and counts a throwing or rejected try as refused', async () => {
        resetDropProbe();
        const allowed = vi.fn(async () => true);
        expect(await dropWorks(undefined, allowed)).toBe(true);
        expect(await dropWorks(undefined, allowed)).toBe(true);
        expect(dropCached(Date.now() + 10_000_000)).toBe(true);
        expect(allowed).toHaveBeenCalledTimes(1);
        resetDropProbe();
        expect(
            await dropWorks(undefined, async () => {
                throw new Error('spawn failed');
            })
        ).toBe(false);
        resetDropProbe();
    });

    it('does not hold the event loop while the change is tried, shares one try between askers, and lets a caller whose signal ends go on', async () => {
        resetDropProbe();
        let finish: (works: boolean) => void = () => undefined;
        const slow = vi.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    finish = resolve;
                })
        );
        let timerFired = false;
        const timer = setTimeout(() => {
            timerFired = true;
        }, 10);
        const first = dropWorks(undefined, slow);
        const second = dropWorks(undefined, slow);
        // Nothing waits on the loop: a timer set before the call still fires while the try is not answered
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(timerFired).toBe(true);
        expect(slow).toHaveBeenCalledTimes(1);
        // A caller whose own signal ends is told "no" for itself, at once; the try goes on
        const stopped = new AbortController();
        const third = dropWorks(stopped.signal, slow);
        stopped.abort();
        expect(await third).toBe(false);
        finish(true);
        expect(await first).toBe(true);
        expect(await second).toBe(true);
        // What the try found was kept although the third caller left
        expect(dropCached()).toBe(true);
        clearTimeout(timer);
        resetDropProbe();
    });

    it.skipIf(!canDropRights())('makes the decoder not ready (and the mode drop_refused in the log) where root cannot change account', async () => {
        const { decoderSetup, decoderReady } = await import('../../services/ImageThumbnail');
        const { decoderPolicy } = await import('../../services/decoderPolicy');
        decoderPolicy.sameAccountAllowed = false;
        resetDropProbe();
        resetDecoderModeLog();
        const refused = vi.spyOn(decoderSetup, 'tryDrop').mockResolvedValue(false);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        try {
            expect(await decoderReady()).toBe(false);
            logDecoderModeOnce();
            expect(log).toHaveBeenCalledWith('[ReplyCards] decoder_mode:drop_refused');
        } finally {
            decoderPolicy.sameAccountAllowed = true;
            refused.mockRestore();
            log.mockRestore();
            resetDropProbe();
            resetDecoderModeLog();
        }
    });

    it.skipIf(!canDropRights())('runs the real try in a child: a timer set before it fires while the child is still running', async () => {
        const { decoderSetup } = await import('../../services/ImageThumbnail');
        let fired = false;
        const timer = setTimeout(() => {
            fired = true;
        }, 1);
        const works = await decoderSetup.tryDrop();
        clearTimeout(timer);
        expect(works).toBe(true);
        expect(fired).toBe(true);
    });

    it.skipIf(!canDropRights())('really works here when this server is root with setpriv (the same arguments as the decoder child)', async () => {
        resetDropProbe();
        expect(await dropWorks()).toBe(true);
        resetDropProbe();
    });
});

describe('how the decoder child runs', () => {
    it('is nobody via setpriv when the server is root and setpriv is there', () => {
        expect(decoderMode('/usr/bin/setpriv', 0)).toBe('nobody_via_setpriv');
    });

    it('is the server\'s own account when it is not root (nothing to give up), and says so', () => {
        expect(decoderMode('/usr/bin/setpriv', 1000)).toBe('same_user_not_root');
        expect(decoderMode(null, 1000)).toBe('same_user_not_root');
        expect(decoderMode('/usr/bin/setpriv', null)).toBe('same_user_not_root');
    });

    it('is the server\'s own account when setpriv is missing, and says so', () => {
        expect(decoderMode(null, 0)).toBe('same_user_no_setpriv');
    });

    it('never drops rights when told not to, whatever the account (the child then runs as the server\'s own account, with an empty environment)', async () => {
        const out = await new Promise<string>((resolve) => {
            const child = spawnDecoder(['-e', 'process.stdout.write(String(process.getuid()))'], undefined, false);
            let seen = '';
            child.stdout.on('data', (chunk: Buffer) => (seen += chunk.toString()));
            child.on('close', () => resolve(seen));
            child.stdin.end();
        });
        expect(out).toBe(String(process.getuid?.()));
    });

    it('logs the mode once, as one line with a reason code and nothing else', () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        resetDecoderModeLog();
        try {
            logDecoderModeOnce('same_user_no_setpriv');
            logDecoderModeOnce('nobody_via_setpriv');
            const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('decoder_mode'));
            expect(lines).toEqual(['[ReplyCards] decoder_mode:same_user_no_setpriv']);
        } finally {
            log.mockRestore();
        }
    });
});

describe('Gate (decoders for the whole server)', () => {
    it('lets in only as many as it has places, in order, and passes a freed place to the next', async () => {
        const gate = new Gate(2);
        expect(await gate.acquire(10)).toBe(true);
        expect(await gate.acquire(10)).toBe(true);
        const third = gate.acquire(1000);
        let thirdIn = false;
        void third.then((got) => (thirdIn = got));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(thirdIn).toBe(false);
        gate.release();
        expect(await third).toBe(true);
    });

    it('gives up a place that does not come free in time, and that waiter takes none later', async () => {
        const gate = new Gate(1);
        expect(await gate.acquire(10)).toBe(true);
        expect(await gate.acquire(20)).toBe(false);
        gate.release();
        // The place is free again, not held for the one that gave up
        expect(await gate.acquire(10)).toBe(true);
    });

    it('takes a waiter out of the line when its run is cancelled: no place is handed to it, and its timer is gone', async () => {
        const gate = new Gate(1);
        expect(await gate.acquire(10)).toBe(true);
        const run = new AbortController();
        const cancelled = gate.acquire(60_000, run.signal);
        const live = gate.acquire(60_000);
        const waiting = () => (gate as unknown as { waiting: unknown[] }).waiting.length;
        expect(waiting()).toBe(2);
        run.abort();
        expect(await cancelled).toBe(false);
        expect(waiting()).toBe(1);
        // the place goes to the one still waiting, not to the cancelled job
        gate.release();
        expect(await live).toBe(true);
        expect(waiting()).toBe(0);
    });

    it('turns away a waiter whose run already ended without taking a place', async () => {
        const gate = new Gate(1);
        const run = new AbortController();
        run.abort();
        expect(await gate.acquire(10, run.signal)).toBe(false);
        expect(await gate.acquire(10)).toBe(true);
    });
});
