/**
 * What a PDF unpacks to when its text is read, counted the way an Office file's parts are (ZipInspector.meterOfficeFile): real
 * bytes, as they come out of the decompressor, stopped when the archive's budget runs out. Used for a PDF inside a ZIP, so the
 * ZIP's size limit covers it like the files beside it.
 *
 * Pictures are passed over: reading text never unpacks them, so a scanned or illustrated PDF counts no more than what is read.
 * Flate streams are measured (also behind ASCII85, as some PDF writers wrap them). Other packings and encrypted streams can't
 * be measured here; the parser process's own memory and time limits contain those.
 */
import { createInflateRaw, constants } from 'node:zlib';
import type { ByteBudget } from './ZipInspector';
import { ReadRefusal } from './types';

/** How far before a `stream` word its own dictionary is looked for. */
const DICTIONARY_WINDOW = 16 * 1024;

const SPACE = /[\0\t\n\f\r ]/;
const OBJECT_START = /\b\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj/g;
const PICTURE = /\/Subtype[\0\t\n\f\r ]*\/Image(?![A-Za-z])/;
const ASCII85 = /\/Filter[\0\t\n\f\r ]*\[?[\0\t\n\f\r ]*\/(?:ASCII85Decode|A85)(?![A-Za-z])/;

/** Where the data of the stream opened by the `stream` word at `at` begins, or -1 when that word opens none. */
function dataStart(data: Buffer, at: number): number {
    // "endstream" closes one
    if (data.toString('latin1', Math.max(0, at - 3), at) === 'end') return -1;
    let i = at + 'stream'.length;
    while (data[i] === 0x20 || data[i] === 0x09) i++;
    if (data[i] === 0x0d) i++;
    if (data[i] === 0x0a) i++;
    return SPACE.test(String.fromCharCode(data[i - 1] ?? 0)) ? i : -1;
}

/** The text of the object that holds the stream at `at`, up to the stream: its dictionary. */
function dictionaryOf(data: Buffer, from: number, at: number): string {
    const text = data.toString('latin1', Math.max(from, at - DICTIONARY_WINDOW), at);
    let start = 0;
    for (const match of text.matchAll(OBJECT_START)) start = match.index + match[0].length;
    return text.slice(start);
}

/** ASCII85 up to its end mark, stopping at the first byte that is not part of it. */
function fromAscii85(data: Buffer, start: number): Buffer {
    const end = data.indexOf('~>', start, 'latin1');
    const stop = end < 0 ? data.length : end;
    const out = Buffer.alloc((stop - start) * 4 + 4);
    let size = 0;
    let value = 0;
    let digits = 0;
    for (let i = start; i < stop; i++) {
        const byte = data[i];
        if (SPACE.test(String.fromCharCode(byte))) continue;
        if (byte === 0x7a && digits === 0) {
            size = out.writeUInt32BE(0, size);
            continue;
        }
        if (byte < 0x21 || byte > 0x75) break;
        value = value * 85 + (byte - 0x21);
        if (++digits === 5) {
            size = out.writeUInt32BE(value >>> 0, size);
            value = 0;
            digits = 0;
        }
    }
    if (digits > 1) {
        for (let i = digits; i < 5; i++) value = value * 85 + 84;
        const tail = Buffer.alloc(4);
        tail.writeUInt32BE(value >>> 0);
        size += tail.copy(out, size, 0, digits - 1);
    }
    return out.subarray(0, size);
}

/** Whether a zlib header starts here (deflate, a valid check value, no preset dictionary). */
function isZlib(data: Buffer): boolean {
    return data.length > 2 && (data[0] & 0x0f) === 8 && data.readUInt16BE(0) % 31 === 0 && (data[1] & 0x20) === 0;
}

/**
 * Unpack one zlib stream only to count it. A damaged stream counts what came out before the damage, as a PDF reader would use
 * it. The header and the closing checksum are not checked, as PDF readers don't.
 */
function countInflated(data: Buffer, budget: ByteBudget, deadline: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const inflate = createInflateRaw({ finishFlush: constants.Z_SYNC_FLUSH });
        let done = false;
        const finish = (error?: Error) => {
            if (done) return;
            done = true;
            inflate.destroy();
            if (error) reject(error);
            else resolve();
        };
        inflate.on('data', (chunk: Buffer) => {
            if (done) return;
            try {
                budget.charge(chunk.length);
            } catch (error) {
                return finish(error as Error);
            }
            if (Date.now() > deadline) finish(new ReadRefusal('timeout', 'it took too long to read'));
        });
        inflate.on('error', () => finish());
        inflate.on('end', () => finish());
        inflate.end(data.subarray(2));
    });
}

/** Charge to `budget` what the PDF's streams unpack to; throws the budget's refusal once it runs out. */
export async function meterPdf(data: Buffer, budget: ByteBudget, deadline: number): Promise<void> {
    let previous = 0;
    for (let at = data.indexOf('stream', 0, 'latin1'); at >= 0; at = data.indexOf('stream', at + 6, 'latin1')) {
        const start = dataStart(data, at);
        if (start < 0) continue;
        if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
        const dictionary = dictionaryOf(data, previous, at);
        previous = start;
        if (PICTURE.test(dictionary)) continue;
        let packed = data.subarray(start);
        if (!isZlib(packed) && ASCII85.test(dictionary)) packed = fromAscii85(data, start);
        if (isZlib(packed)) await countInflated(packed, budget, deadline);
    }
}
