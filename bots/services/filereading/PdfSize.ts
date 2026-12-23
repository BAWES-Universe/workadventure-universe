/**
 * What a PDF unpacks to when its text is read, counted the way an Office file's parts are (ZipInspector.meterOfficeFile): real
 * bytes, as they come out of the decompressor. Used for a PDF inside a ZIP, so the ZIP's size limit covers it like the files
 * beside it.
 *
 * Two totals. What reading text unpacks counts in the archive's own. Streams labelled as pictures or attached files are never
 * unpacked by reading, so they count in a second one that only bounds them. A label can't move page text there: a stream a page
 * lists in its /Contents counts in the first, once for each time it is listed.
 *
 * Every Flate layer of a stream is counted, also behind ASCII85 or ASCIIHex, whatever the dictionary calls them. Other packings
 * and encrypted streams can't be measured here; the parser process's own memory and time limits contain those.
 */
import { createInflateRaw, constants } from 'node:zlib';
import { ByteBudget } from './ZipInspector';
import { ReadRefusal } from './types';

/** How far before a `stream` word its own dictionary is looked for. */
const DICTIONARY_WINDOW = 16 * 1024;

/** The most Flate layers one stream is followed through; real files use one, rarely two. */
const MAX_LAYERS = 4;

/** How much of a stream is looked at to tell how it is wrapped. */
const HEAD = 64;

const SPACE = /[\0\t\n\f\r ]/;
const OBJECT_START = /\b(\d+)[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj/g;
const PICTURE = /\/Subtype[\0\t\n\f\r ]*\/Image(?![A-Za-z])/;
const ATTACHED_FILE = /\/Type[\0\t\n\f\r ]*\/EmbeddedFile(?![A-Za-z])/;
const OBJECT_STREAM = /\/Type[\0\t\n\f\r ]*\/ObjStm(?![A-Za-z])/;
const REFERENCE = /\b(\d+)[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R(?![A-Za-z])/g;
const CONTENTS = /\/Contents[\0\t\n\f\r ]*(\[[^[\]/<>]*\]|\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R)/g;
const ARRAY_OBJECT = /\b(\d+)[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj[\0\t\n\f\r ]*(\[[^[\]/<>]*\])/g;

interface PdfStream {
    /** The number of the object that holds it. */
    object: number;
    dictionary: string;
    /** Where its data begins. */
    start: number;
}

/** A name can be written with any of its letters as #xx. */
const plainNames = (text: string): string => text.replace(/#([0-9A-Fa-f]{2})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

const referencesIn = (text: string): number[] => Array.from(text.matchAll(REFERENCE), (match) => Number(match[1]));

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

function findStreams(data: Buffer): PdfStream[] {
    const streams: PdfStream[] = [];
    let previous = 0;
    for (let at = data.indexOf('stream', 0, 'latin1'); at >= 0; at = data.indexOf('stream', at + 6, 'latin1')) {
        const start = dataStart(data, at);
        if (start < 0) continue;
        const text = data.toString('latin1', Math.max(previous, at - DICTIONARY_WINDOW), at);
        let object = -1;
        let from = 0;
        for (const match of text.matchAll(OBJECT_START)) {
            object = Number(match[1]);
            from = match.index + match[0].length;
        }
        // (comments are dropped, so words in one can't label the stream)
        streams.push({ object, dictionary: plainNames(text.slice(from).replace(/%[^\r\n]*/g, '')), start });
        previous = start;
    }
    return streams;
}

/** ASCII85 up to its end mark, stopping at the first byte that is not part of it. */
function fromAscii85(data: Buffer): Buffer {
    // A `z` stands for four bytes; five other characters do
    const out = Buffer.alloc(data.length * 4 + 4);
    let size = 0;
    let value = 0;
    let digits = 0;
    for (const byte of data) {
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

/** ASCIIHex up to its end mark. */
function fromHex(data: Buffer): Buffer {
    const digits = (/^[0-9A-Fa-f\0\t\n\f\r ]*/.exec(data.toString('latin1'))?.[0] ?? '').replace(/[\0\t\n\f\r ]/g, '');
    return Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex');
}

/** Whether a zlib header starts here (deflate, a valid check value, no preset dictionary). */
function isZlib(data: Buffer): boolean {
    return data.length > 2 && (data[0] & 0x0f) === 8 && data.readUInt16BE(0) % 31 === 0 && (data[1] & 0x20) === 0;
}

/** The zlib data that starts here, as it is or behind a text wrapping; null when there is none. */
function zlibIn(data: Buffer): Buffer | null {
    if (isZlib(data)) return data;
    for (const unwrap of [fromHex, fromAscii85]) {
        if (!isZlib(unwrap(data.subarray(0, HEAD)))) continue;
        const end = data.indexOf('endstream', 0, 'latin1');
        return unwrap(end < 0 ? data : data.subarray(0, end));
    }
    return null;
}

/**
 * Unpack one zlib layer, charging what comes out `times` over. What came out is returned when it is asked for, or when it is
 * itself packed. A damaged stream counts what came out before the damage, as a PDF reader would use it. The header and the
 * closing checksum are not checked, as PDF readers don't.
 */
function inflateCounted(data: Buffer, budget: ByteBudget, times: number, keep: boolean, deadline: number): Promise<{ size: number; kept: Buffer | null }> {
    return new Promise((resolve, reject) => {
        const inflate = createInflateRaw({ finishFlush: constants.Z_SYNC_FLUSH });
        const chunks: Buffer[] = [];
        let size = 0;
        let keeping = keep;
        let done = false;
        const finish = (error?: Error) => {
            if (done) return;
            done = true;
            inflate.destroy();
            if (error) reject(error);
            else resolve({ size, kept: keeping ? Buffer.concat(chunks) : null });
        };
        inflate.on('data', (chunk: Buffer) => {
            if (done) return;
            if (size === 0 && zlibIn(chunk.subarray(0, HEAD))) keeping = true;
            size += chunk.length;
            try {
                budget.charge(chunk.length * times);
            } catch (error) {
                return finish(error as Error);
            }
            if (keeping) chunks.push(chunk);
            if (Date.now() > deadline) finish(new ReadRefusal('timeout', 'it took too long to read'));
        });
        inflate.on('error', () => finish());
        inflate.on('end', () => finish());
        inflate.end(data.subarray(2));
    });
}

/** Count every layer of one stream; returns the last one unpacked when `keep` asks for it. */
async function measureStream(data: Buffer, budget: ByteBudget, times: number, keep: boolean, deadline: number): Promise<Buffer | null> {
    let packed = zlibIn(data);
    let last: Buffer | null = null;
    for (let layer = 0; packed; layer++) {
        if (layer === MAX_LAYERS) throw new ReadRefusal('safety_limit', 'it is packed too many times over to measure');
        const out = await inflateCounted(packed, budget, times, keep, deadline);
        if (out.size === 0) break;
        last = out.kept;
        packed = out.kept ? zlibIn(out.kept) : null;
    }
    return last;
}

/** The arrays kept in an object stream, by object number: a page's /Contents can be one of them. */
function arraysIn(text: string, dictionary: string, arrays: Map<number, string>): void {
    const count = Number(/\/N[\0\t\n\f\r ]+(\d+)/.exec(dictionary)?.[1] ?? 0);
    const first = Number(/\/First[\0\t\n\f\r ]+(\d+)/.exec(dictionary)?.[1] ?? 0);
    const pairs = text.slice(0, first).trim().split(/[\0\t\n\f\r ]+/).map(Number);
    const objects = Math.min(count, Math.floor(pairs.length / 2));
    for (let i = 0; i < objects; i++) {
        const end = i + 1 < objects ? first + pairs[i * 2 + 3] : text.length;
        const body = text.slice(first + pairs[i * 2 + 1], end).trim();
        if (body.startsWith('[')) arrays.set(pairs[i * 2], body);
    }
}

/** How many times the pages' /Contents list each object, from the dictionaries in `texts`. */
function listings(texts: string[], arrays: Map<number, string>): Map<number, number> {
    const times = new Map<number, number>();
    for (const text of texts) {
        for (const match of text.matchAll(CONTENTS)) {
            for (const reference of referencesIn(match[1])) {
                const array = arrays.get(reference);
                for (const object of array === undefined ? [reference] : referencesIn(array)) times.set(object, (times.get(object) ?? 0) + 1);
            }
        }
    }
    return times;
}

/**
 * Charge to the archive's `total` what reading this PDF unpacks, and to `unread` what its pictures and attached files hold.
 * Throws the budget's refusal when either runs out, and then charges neither: a PDF that doesn't fit takes nothing from the
 * files after it.
 */
export async function meterPdf(data: Buffer, total: ByteBudget, unread: ByteBudget, deadline: number): Promise<void> {
    const counted = new ByteBudget(total.remaining);
    const passedOver = new ByteBudget(unread.remaining);
    const streams = findStreams(data);
    const inTime = () => {
        if (Date.now() > deadline) throw new ReadRefusal('timeout', 'it took too long to read');
    };

    // Object streams first: they hold the page dictionaries of many PDFs
    const file = plainNames(data.toString('latin1'));
    const texts = [file];
    const arrays = new Map<number, string>(Array.from(file.matchAll(ARRAY_OBJECT), (match) => [Number(match[1]), match[2]]));
    for (const stream of streams) {
        if (!OBJECT_STREAM.test(stream.dictionary)) continue;
        inTime();
        const raw = data.subarray(stream.start);
        const unpacked = await measureStream(raw, counted, 1, true, deadline);
        // One that isn't packed is already in the file's own text
        const text = plainNames((unpacked ?? raw).toString('latin1'));
        if (unpacked) texts.push(text);
        arraysIn(text, stream.dictionary, arrays);
    }

    const listed = listings(texts, arrays);
    for (const stream of streams) {
        if (OBJECT_STREAM.test(stream.dictionary)) continue;
        inTime();
        const times = listed.get(stream.object);
        const neverRead = times === undefined && (PICTURE.test(stream.dictionary) || ATTACHED_FILE.test(stream.dictionary));
        await measureStream(data.subarray(stream.start), neverRead ? passedOver : counted, times ?? 1, false, deadline);
    }
    total.charge(counted.spent);
    unread.charge(passedOver.spent);
}
