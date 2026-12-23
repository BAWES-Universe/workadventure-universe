/**
 * What a PDF unpacks to while its text is read, counted the way an Office file's parts are (ZipInspector.meterOfficeFile): real
 * bytes, as they come out of the decompressor. Used for a PDF inside a ZIP, so the ZIP's size limit covers it like the files
 * beside it.
 *
 * The counting is done inside the PDF library that reads the pages (pdf.js, as pdf-parse ships it), where every stream it unpacks
 * is filled. So it counts what reading really unpacks, however the file labels or writes it: a drawing used fifteen times counts
 * fifteen times, and pictures, attached files and old saved copies, which reading text never unpacks, count nothing.
 *
 * The library does not offer this, so its worker file is loaded here with the class all its decoders share handed out. The tests
 * fail if an upgrade changes the file's shape.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ByteBudget } from './ZipInspector';
import { ReadRefusal } from './types';

/** Streams that only copy bytes another stream holds or has unpacked, so counting them would count those bytes twice. */
const COPIES = new Set(['StreamsSequenceStream', 'PredictorStream', 'DecryptStream']);

const FILLED = Symbol('bytes filled');

interface Decoder {
    [FILLED]?: number;
}

/** The count of the PDF being read now. A parser process reads one file, and the PDFs in it one at a time. */
let count: ByteBudget | null = null;
let installed = false;

/** Load the library's worker with the count in it. The library uses a worker that is already loaded over loading its own. */
function install(): void {
    if (installed) return;
    const worker = join(dirname(require.resolve('pdf-parse')), 'pdf.worker.mjs');
    const source = readFileSync(worker, 'utf8');
    const exported = /export\s*\{\s*WorkerMessageHandler\s*\};?\s*$/;
    if (!exported.test(source)) throw new Error('the PDF library is not in the shape the size count knows');
    const body = source
        .replace(exported, 'return DecodeStream;')
        .replace(/\bimport\.meta\.url\b/g, JSON.stringify(pathToFileURL(worker).href));
    // Running it also sets globalThis.pdfjsWorker, which is where the library looks
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
    const DecodeStream = new Function(`'use strict';\n${body}`)() as {
        prototype: object;
    };
    // Every decoder writes how far it has filled here, so this sees each byte as it is unpacked
    Object.defineProperty(DecodeStream.prototype, 'bufferLength', {
        configurable: true,
        get(this: Decoder) {
            return this[FILLED];
        },
        set(this: Decoder, length: number) {
            const more = length - (this[FILLED] ?? 0);
            this[FILLED] = length;
            // Past the budget this throws, which stops the stream being unpacked
            if (count && more > 0 && !COPIES.has(this.constructor.name)) count.charge(more);
        },
    });
    installed = true;
}

/** Run `read` on one PDF and charge `total` what it unpacked. One that unpacks past what is left is refused and takes nothing. */
export async function meterPdf<T>(total: ByteBudget, read: () => Promise<T>): Promise<T> {
    install();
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
