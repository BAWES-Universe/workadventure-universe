/**
 * Looking inside a ZIP without trusting it. Every byte counted here is a byte really unpacked, counted as it comes out of the
 * decompressor and stopped when a bound is crossed: the sizes a ZIP states about itself are only used to refuse early, never to
 * trust. yauzl unpacks through Node's streaming zlib, so a read never blocks the thread it runs on.
 */
import { oneLineName, zipNameText } from '../../../libs/shared-utils/src/ZipNames';
import { ReadRefusal } from './types';

type YauzlModule = typeof import('yauzl');
export type YauzlZip = import('yauzl').ZipFile;
export type YauzlEntry = import('yauzl').Entry;

/** A running total of bytes unpacked: one for a whole archive, so an Office file inside one is charged to the same budget. */
export class ByteBudget {
    private used = 0;
    /** `also` is a bigger budget this one sits inside (an Office file's own limit inside an archive's): every byte counted here is counted there too. */
    constructor(
        public readonly limit: number,
        private readonly also?: ByteBudget
    ) {}

    /** The bytes counted here so far. */
    get spent(): number {
        return this.used;
    }

    get remaining(): number {
        const own = Math.max(0, this.limit - this.used);
        return this.also ? Math.min(own, this.also.remaining) : own;
    }

    /** Count `bytes` more; throws once the total passes the limit (this one's, or the bigger one's). */
    charge(bytes: number): void {
        this.used += bytes;
        // (the bigger budget is charged first: what a refused file unpacked to still counts toward the archive)
        this.also?.charge(bytes);
        if (this.used > this.limit) throw new ReadRefusal('safety_limit', 'it unpacks to more than is safe to read here');
    }
}

export interface ZipBounds {
    /** The most entries looked at. */
    maxEntries: number;
    /** The most any one entry may unpack to. */
    maxEntryBytes: number;
    /** The time the whole read may end by (Date.now() based). */
    deadline: number;
}

export async function openZip(data: Buffer): Promise<YauzlZip> {
    const yauzl: YauzlModule = await import('yauzl');
    nameOf = yauzl.getFileNameLowLevel;
    return new Promise<YauzlZip>((resolve, reject) => {
        yauzl.fromBuffer(
            data,
            // Names are read as bytes and judged here: yauzl's own check would end the whole listing at the first odd name
            { lazyEntries: true, validateEntrySizes: true, strictFileNames: false, decodeStrings: false },
            (err, zip) => (err || !zip ? reject(err || new Error('invalid zip data')) : resolve(zip))
        );
    });
}

/** What the headers of one entry say about it. Nothing here has been unpacked. */
export interface ZipEntryInfo {
    /** 1, 2, 3… in the order the archive lists them. */
    ordinal: number;
    /** The name as a person reads it: one line, no marks that reorder text, never empty. */
    name: string;
    /** The name's path with slashes, for judging it. */
    path: string;
    declaredSize: number;
    directory: boolean;
    encrypted: boolean;
    symlink: boolean;
    /** An absolute path, a `..` step, a drive letter or a null character in it. */
    unsafePath: boolean;
    /** Neither stored nor deflated. */
    oddMethod: boolean;
    entry: YauzlEntry;
}

export { oneLineName };

/** Set by `openZip`: yauzl is loaded only when an archive is opened, and reads the name kept in an extra field. */
let nameOf: YauzlModule['getFileNameLowLevel'];

function decodeName(raw: Buffer | string, flags: number, extra: YauzlEntry['extraFields']): string {
    if (typeof raw === 'string') return raw;
    // The extra UTF-8 name some tools add is taken when it belongs to this name (yauzl checks that); it is then not the plain DOS reading
    if (!(flags & 0x800) && extra.some((field) => field.id === 0x7075)) {
        // Asked as if the archive said UTF-8, so that "the plain name" cannot read the same as the extra one by way of the DOS code page
        const named = nameOf(0x800, raw, extra, true);
        if (named !== nameOf(0x800, raw, [], true)) return named;
    }
    return zipNameText(raw, (flags & 0x800) !== 0);
}

function describeEntry(entry: YauzlEntry, ordinal: number): ZipEntryInfo {
    const flags = entry.generalPurposeBitFlag;
    const rawName = decodeName(entry.fileName as unknown as Buffer | string, flags, entry.extraFields);
    const path = rawName.replace(/\\/g, '/');
    const segments = path.split('/');
    const unsafePath = path.startsWith('/') || /^[a-z]:/i.test(path) || segments.includes('..') || path.includes('\u0000');
    // The Unix mode sits in the top half of the external attributes when the archive was made on Unix (version made by: 3)
    const madeOnUnix = (entry.versionMadeBy >> 8) === 3;
    const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
    const symlink = madeOnUnix && (mode & 0o170000) === 0o120000;
    const directory = path.endsWith('/') || (madeOnUnix && (mode & 0o170000) === 0o040000);
    return {
        ordinal,
        name: oneLineName(path),
        path,
        declaredSize: entry.uncompressedSize,
        directory,
        encrypted: (flags & 0x1) !== 0,
        symlink,
        unsafePath,
        oddMethod: entry.compressionMethod !== 0 && entry.compressionMethod !== 8,
        entry,
    };
}

export interface ZipListing {
    /** How many entries the archive says it holds. */
    total: number;
    /** The entries looked at, in the archive's order, up to the bound. */
    entries: ZipEntryInfo[];
    /** The listing stopped before the end: more entries exist than are shown. */
    more: boolean;
    /** Why it stopped: the entry limit, or the time. Null when it listed them all. */
    stoppedBy: 'entries' | 'time' | null;
}

/** The entries of an archive from its central directory, up to a bound. Nothing is unpacked. */
export function listEntries(zip: YauzlZip, bounds: Pick<ZipBounds, 'maxEntries' | 'deadline'>): Promise<ZipListing> {
    return new Promise<ZipListing>((resolve, reject) => {
        const entries: ZipEntryInfo[] = [];
        const total = zip.entryCount;
        if (total === 0) {
            resolve({ total: 0, entries, more: false, stoppedBy: null });
            return;
        }
        let settled = false;
        const finish = (more: boolean, stoppedBy: 'entries' | 'time' | null = null) => {
            if (settled) return;
            settled = true;
            resolve({ total, entries, more, stoppedBy: more ? stoppedBy : null });
        };
        zip.on('error', (error: Error) => {
            if (settled) return;
            settled = true;
            reject(error);
        });
        zip.on('end', () => finish(false));
        zip.on('entry', (entry: YauzlEntry) => {
            if (settled) return;
            entries.push(describeEntry(entry, entries.length + 1));
            if (entries.length >= bounds.maxEntries) {
                finish(total > entries.length, 'entries');
                return;
            }
            if (Date.now() > bounds.deadline) {
                finish(true, 'time');
                return;
            }
            zip.readEntry();
        });
        zip.readEntry();
    });
}

/**
 * Unpack one entry, counting what really comes out. It stops (and throws) the moment the entry passes its own bound or the
 * budget runs out, however small the headers said it was.
 */
export function readEntryBytes(
    zip: YauzlZip,
    entry: YauzlEntry,
    bounds: { maxEntryBytes: number; deadline: number },
    budget?: ByteBudget
): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        if (entry.uncompressedSize > bounds.maxEntryBytes) {
            reject(new ReadRefusal('safety_limit', 'a part of it unpacks to more than is safe to read here'));
            return;
        }
        zip.openReadStream(entry, (err, stream) => {
            if (err || !stream) {
                reject(err || new Error('could not open a part of the file'));
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            let done = false;
            const fail = (error: Error) => {
                if (done) return;
                done = true;
                stream.destroy();
                reject(error);
            };
            stream.on('data', (chunk: Buffer) => {
                if (done) return;
                size += chunk.length;
                if (size > bounds.maxEntryBytes) return fail(new ReadRefusal('safety_limit', 'a part of it unpacks to more than is safe to read here'));
                try {
                    budget?.charge(chunk.length);
                } catch (error) {
                    return fail(error as Error);
                }
                if (Date.now() > bounds.deadline) return fail(new ReadRefusal('timeout', 'it took too long to read'));
                chunks.push(chunk);
            });
            stream.on('error', (error: Error) => fail(error));
            stream.on('end', () => {
                if (done) return;
                done = true;
                resolve(Buffer.concat(chunks));
            });
        });
    });
}

/** Unpack an entry only to count it: the bytes are dropped as they come. */
export function meterEntry(zip: YauzlZip, entry: YauzlEntry, bounds: { maxEntryBytes: number; deadline: number }, budget: ByteBudget): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        if (entry.uncompressedSize > bounds.maxEntryBytes) {
            reject(new ReadRefusal('safety_limit', 'a part of it unpacks to more than is safe to read here'));
            return;
        }
        zip.openReadStream(entry, (err, stream) => {
            if (err || !stream) {
                reject(err || new Error('could not open a part of the file'));
                return;
            }
            let size = 0;
            let done = false;
            const fail = (error: Error) => {
                if (done) return;
                done = true;
                stream.destroy();
                reject(error);
            };
            stream.on('data', (chunk: Buffer) => {
                if (done) return;
                size += chunk.length;
                if (size > bounds.maxEntryBytes) return fail(new ReadRefusal('safety_limit', 'a part of it unpacks to more than is safe to read here'));
                try {
                    budget.charge(chunk.length);
                } catch (error) {
                    return fail(error as Error);
                }
                if (Date.now() > bounds.deadline) fail(new ReadRefusal('timeout', 'it took too long to read'));
            });
            stream.on('error', (error: Error) => fail(error));
            stream.on('end', () => {
                if (done) return;
                done = true;
                resolve();
            });
        });
    });
}

/**
 * The libraries that unpack an Office file for themselves (SheetJS, JSZip) read its central directory differently from yauzl: one
 * goes by the count "on this disk", another by the records it finds. A file is only checked here if every reader would see the same
 * entries, so a file whose end record disagrees with its own central directory is refused.
 */
export function assertOneReading(data: Buffer): void {
    const refuse = () => new ReadRefusal('invalid', 'its list of parts does not agree with itself');
    const min = 22;
    if (data.length < min) throw refuse();
    let eocd = -1;
    for (let i = data.length - min; i >= Math.max(0, data.length - min - 0xffff); i--) {
        if (data.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw refuse();
    let onDisk = data.readUInt16LE(eocd + 8);
    let total = data.readUInt16LE(eocd + 10);
    let size = data.readUInt32LE(eocd + 12);
    let offset = data.readUInt32LE(eocd + 16);
    let end = eocd;
    if (total === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
        // ZIP64: the real numbers are in the ZIP64 end record, which the locator just before the end record points to. They are read
        // here the same way, so a file whose ZIP64 numbers disagree with its own list is refused like any other
        if (eocd < 20 || data.readUInt32LE(eocd - 20) !== 0x07064b50) throw refuse();
        const recordAt = Number(data.readBigUInt64LE(eocd - 20 + 8));
        if (!Number.isSafeInteger(recordAt) || recordAt + 56 > data.length || data.readUInt32LE(recordAt) !== 0x06064b50) throw refuse();
        const big = (at: number) => {
            const value = data.readBigUInt64LE(at);
            if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw refuse();
            return Number(value);
        };
        onDisk = big(recordAt + 24);
        total = big(recordAt + 32);
        size = big(recordAt + 40);
        offset = big(recordAt + 48);
        end = recordAt;
    }
    if (onDisk !== total) throw refuse();
    if (offset + size > end) throw refuse();
    let at = offset;
    let count = 0;
    while (at < offset + size) {
        if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw refuse();
        at += 46 + data.readUInt16LE(at + 28) + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
        count++;
        if (count > total) throw refuse();
    }
    if (at !== offset + size || count !== total) throw refuse();
}

/**
 * Check an Office file (a .docx or .xlsx) before a library that unpacks it for itself is given it: every part is unpacked and
 * counted against the bounds, so a small file that expands past them is refused here and never reaches the library. What the
 * parts unpack to is charged to `budget`, which an archive shares with the files inside it.
 */
export async function meterOfficeFile(
    data: Buffer,
    bounds: { maxEntries: number; maxEntryBytes: number; deadline: number },
    budget: ByteBudget
): Promise<{ parts: number }> {
    assertOneReading(data);
    const zip = await openZip(data);
    try {
        if (zip.entryCount > bounds.maxEntries) throw new ReadRefusal('safety_limit', 'it holds more parts than is safe to read here');
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const fail = (error: Error) => {
                if (settled) return;
                settled = true;
                reject(error);
            };
            zip.on('error', fail);
            zip.on('end', () => {
                if (settled) return;
                settled = true;
                resolve();
            });
            zip.on('entry', (entry: YauzlEntry) => {
                if (settled) return;
                // Only an entry with nothing in it is passed over: SheetJS unpacks an entry before it looks at its name, so a "folder" that holds
                // data is counted like any other part
                if (entry.fileName.toString().endsWith('/') && entry.uncompressedSize === 0 && entry.compressedSize === 0) {
                    zip.readEntry();
                    return;
                }
                meterEntry(zip, entry, bounds, budget).then(() => zip.readEntry(), fail);
            });
            if (zip.entryCount === 0) {
                settled = true;
                resolve();
                return;
            }
            zip.readEntry();
        });
        return { parts: zip.entryCount };
    } finally {
        zip.close();
    }
}
