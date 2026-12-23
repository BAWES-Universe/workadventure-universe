/**
 * What a PDF unpacks to while its text is read, counted the way an Office file's parts are (ZipInspector.meterOfficeFile): real
 * bytes, as they come out of the decompressor. Used for a PDF inside a ZIP, so the ZIP's size limit covers it like the files
 * beside it.
 *
 * The counting is done inside the PDF library that reads the pages (pdf.js, as pdf-parse ships it), where every stream it unpacks
 * is filled. So it counts what reading really unpacks, however the file labels or writes it: a drawing used fifteen times counts
 * fifteen times, and pictures, attached files and old saved copies, which reading text never unpacks, count nothing. Pictures are
 * refused outright where the count is on, so none is unpacked unseen.
 *
 * The library does not offer this, so its worker file is loaded here with the class all its decoders share handed out. The tests
 * fail if an upgrade changes the file's shape.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { ByteBudget } from './ZipInspector';
import { ReadRefusal } from './types';

/** Streams that only copy bytes another stream holds or has unpacked, so counting them would count those bytes twice. */
const COPIES = new Set(['StreamsSequenceStream', 'DecryptStream']);

/** How far past the budget a buffer may be asked for before the count refuses it ahead of the unpacking. */
const SLACK = 64 * 1024;

const FILLED = Symbol('bytes filled');
const BEYOND = Symbol('bytes written past the source');
const JOINED = Symbol('parts joined so far');

/** What the count needs of one of the library's decoders. */
interface Decoder {
    [FILLED]?: number;
    [BEYOND]?: number;
    buffer: Uint8Array;
    /** Where it reads from. */
    str?: Decoder;
}

interface Methods {
    ensureBuffer(this: Decoder, size: number): Uint8Array;
    readBlock(this: Decoder): void;
    getImageData(): Promise<never>;
    asyncGetBytes(): Promise<never>;
}

/** The decoder that joins a page's parts into one. */
interface Joiner extends Decoder {
    [JOINED]?: Set<number>;
    /** The parts still to be joined. */
    streams: Array<{ constructor: { name: string }; str?: unknown }>;
}

/** Bytes the file holds as they are. */
interface Stored {
    start: number;
    length: number;
}

interface Library {
    DecodeStream: { prototype: Methods };
    FlateStream: { prototype: Methods; new (source: unknown): { getBytes(): Uint8Array } };
    PredictorStream: { new (...args: never[]): unknown };
    StreamsSequenceStream: { prototype: { readBlock(this: Joiner): void } };
    Stream: { new (bytes: Uint8Array): unknown };
    JpegStream: { prototype: Methods };
    JpxStream: { prototype: Methods };
    Jbig2Stream: { prototype: Methods };
}

/** The count of the PDF being read now. A parser process reads one file, and the PDFs in it one at a time. */
let count: ByteBudget | null = null;
let installed = false;

/** Put the count into the library's decoders, taken from its worker file. */
function load(): void {
    // A worker loaded before this one is the one the library goes on using, and nothing it unpacks would be counted
    if ((globalThis as { pdfjsWorker?: unknown }).pdfjsWorker) throw new Error('the PDF library was already started');
    const worker = join(dirname(require.resolve('pdf-parse')), 'pdf.worker.mjs');
    const source = readFileSync(worker, 'utf8');
    const exported = /export\s*\{\s*WorkerMessageHandler\s*\};?\s*$/;
    if (!exported.test(source)) throw new Error('the PDF library is not in the shape the size count knows');
    const body = source
        .replace(
            exported,
            'return { DecodeStream, FlateStream, PredictorStream, StreamsSequenceStream, Stream, JpegStream, JpxStream, Jbig2Stream };'
        )
        .replace(/\bimport\.meta\.url\b/g, JSON.stringify(pathToFileURL(worker).href));
    // Running it also sets globalThis.pdfjsWorker, which is where the library looks
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    const library = new Function(`'use strict';\n${body}`)() as Library;
    const { DecodeStream, FlateStream, PredictorStream, StreamsSequenceStream, Stream } = library;

    // Every decoder writes how far it has filled here, so this sees each byte as it is unpacked
    Object.defineProperty(DecodeStream.prototype, 'bufferLength', {
        configurable: true,
        get(this: Decoder) {
            return this[FILLED];
        },
        set(this: Decoder, length: number) {
            let more = length - (this[FILLED] ?? 0);
            this[FILLED] = length;
            // A predictor writes whole rows, however few bytes it was given: what it writes past its source is its own
            if (this instanceof PredictorStream) {
                const beyond = Math.max(0, length - (this.str?.[FILLED] ?? 0));
                more = beyond - (this[BEYOND] ?? 0);
                if (more > 0) this[BEYOND] = beyond;
            }
            // Past the budget this throws, which stops the stream being unpacked
            if (count && more > 0 && !COPIES.has(this.constructor.name)) count.charge(more);
        },
    });

    // A block has no size limit and is counted when it ends, so the room for it is checked before it is taken
    const { ensureBuffer } = DecodeStream.prototype;
    DecodeStream.prototype.ensureBuffer = function (this: Decoder, size: number) {
        if (count) {
            // The library goes on to the next stream after a refusal: once refused, none unpacks anything
            if (count.spent > count.limit) count.charge(1);
            if (!COPIES.has(this.constructor.name)) {
                const held = Math.max(this[FILLED] ?? 0, this instanceof PredictorStream ? this.str?.[FILLED] ?? 0 : 0);
                if (size - held > count.remaining + SLACK) count.charge(size - held);
            }
        }
        try {
            return ensureBuffer.call(this, size);
        } catch (error) {
            // No room for it in this process (a buffer is taken in doubling steps): past what is safe, whatever is left to count
            if (count && error instanceof RangeError) count.charge(count.remaining + 1);
            throw error;
        }
    };

    // Joining a page's parts copies them. A part that was unpacked is counted already, but one the file holds as it is was not,
    // so naming it again and again is counted from the second time
    const { readBlock: joinNext } = StreamsSequenceStream.prototype;
    StreamsSequenceStream.prototype.readBlock = function (this: Joiner) {
        const next = this.streams[0];
        const stored = next?.constructor.name === 'DecryptStream' ? next.str : next;
        if (count && stored instanceof Stream) {
            const part = stored as Stored;
            const joined = (this[JOINED] ??= new Set());
            if (joined.has(part.start)) count.charge(part.length);
            joined.add(part.start);
        }
        joinNext.call(this);
    };

    // A block that ends in an error has still unpacked what it wrote
    const { readBlock } = FlateStream.prototype;
    FlateStream.prototype.readBlock = function (this: Decoder) {
        try {
            readBlock.call(this);
        } catch (error) {
            if (count && !(error instanceof ReadRefusal))
                count.charge(Math.max(0, this.buffer.length - (this[FILLED] ?? 0)));
            throw error;
        }
    };

    // Reading text needs no picture, and some pictures (a font that draws its letters) are unpacked where the count can't see
    const noPictures = async (): Promise<never> => {
        throw new Error('pictures are not read');
    };
    DecodeStream.prototype.getImageData = noPictures;
    FlateStream.prototype.getImageData = noPictures;
    FlateStream.prototype.asyncGetBytes = noPictures;
    // Nor is a picture format unpacked when a PDF passes it off as page text: it would be decoded whole before it is counted
    for (const decoder of [library.JpegStream, library.JpxStream, library.Jbig2Stream]) {
        decoder.prototype.readBlock = () => {
            throw new Error('pictures are not read');
        };
    }

    // A known stream must count exactly, or an upgrade has moved what is watched here
    const probe = new ByteBudget(SLACK);
    count = probe;
    try {
        new FlateStream(new Stream(new Uint8Array(deflateSync(Buffer.alloc(1000))))).getBytes();
    } finally {
        count = null;
    }
    if (probe.spent !== 1000) throw new Error('the size count does not count');
}

/** Ready the count, before anything in this process has read a PDF. Failing here is the server's fault and not the file's. */
export function installPdfMeter(): void {
    if (installed) return;
    try {
        load();
    } catch (error) {
        throw new ReadRefusal('crashed', `the PDF size count could not start: ${(error as Error).message}`);
    }
    installed = true;
}

/** Run `read` on one PDF and charge `total` what it unpacked. One that unpacks past what is left is refused and takes nothing. */
export async function meterPdf<T>(total: ByteBudget, read: () => Promise<T>): Promise<T> {
    if (count) throw new Error('one PDF is counted at a time');
    installPdfMeter();
    const unpacked = new ByteBudget(total.remaining);
    // (the library may swallow the refusal and hand back part of the text, so the count itself decides)
    const fits = () => {
        if (unpacked.spent > unpacked.limit)
            throw new ReadRefusal('safety_limit', 'it unpacks to more than is safe to read here');
        total.charge(unpacked.spent);
    };
    count = unpacked;
    let result: T;
    try {
        result = await read();
    } catch (error) {
        fits();
        throw error;
    } finally {
        count = null;
    }
    fits();
    return result;
}
