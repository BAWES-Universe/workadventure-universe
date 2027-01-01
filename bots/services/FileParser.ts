/**
 * FileParser — fetches URLs and extracts content by mimeType.
 *
 * Extracted text is injected into AI context so the bot can reason
 * about uploaded files. Works with every model type — no vision or
 * STT dependency.
 *
 * SSRF prevention: validates all URLs before fetching (scheme check,
 * hostname pattern check, DNS resolution check, redirect following
 * with per-hop revalidation).
 *
 * Currently handles:
 *  - text/* files: fetch and return inline content (10K char cap)
 *  - application/pdf: extract text via pdf-parse
 *  - Word documents (.docx): text with link addresses via mammoth; legacy .doc is declined
 *  - Spreadsheets (.xlsx/.xls): tab index, rows with row numbers, links via xlsx
 *  - Presentations (.pptx): slide text, tables and speaker notes via
 *    yauzl (streaming unzip) + linkedom (XML); legacy binary .ppt is declined
 *  - ZIP archives: contents list and the text of the files inside that can be read
 *  - Saved emails (.eml, message/rfc822): the headers, the message and the text of its attachments
 *  Word, spreadsheets, presentations, ZIP archives, emails and PDFs are read in a process of
 *  their own through the parser pool (filereading/ParserPool), never on this thread.
 *  - text/html: extract clean markdown via Readability + Turndown
 *  - image/*: note URL, no content extraction
 *  - audio/*: note type only
 *  - video/*: note type only
 *  - unknown: note filename and type
 */
import { botFileLimits, MiB } from './FileLimits';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve4, resolve6 } from 'dns/promises';
import { extractWebContent } from './WebPageExtractor';
import { fileTypeOf, namesNoKind } from './filereading/fileType';
import { READ_LIMITS, isZipType, sheetPreview, zipReadingOn, zipSizesForRead } from './filereading/limits';
import type { ZipSizeLimits } from './filereading/types';
import { DOWNLOAD_CAP_BYTES, ParserPool, PoolRefusal, type Priority, type Ticket } from './filereading/ParserPool';
import { READER_LABEL, ReadRefusal, type ReadOutcome, type ReaderKind } from './filereading/types';
import type { SheetCheckOp, SheetCheckResult, SheetOp, SheetOpResult } from './filereading/sheetOpTypes';

/** How much of a file or page is read when the caller does not say: the recommended "Reads from a page or file" (Orbit #666). */
const MAX_FILE_CHARS = 50_000;
const FILE_PARSER_TIMEOUT_MS = 10_000;

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const PPSX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.slideshow';
const PPT_MIME = 'application/vnd.ms-powerpoint';
/** How much of a file is asked for to tell its kind, when its server does not say. */
const SNIFF_BYTES = 4096;

/** The name a link gives its file: what the answer says it is saved as, else what the address says. */
function fileNameOf(url: string, response: Response): string {
    let parsed: URL | null = null;
    try {
        parsed = new URL(url);
    } catch {
        return '';
    }
    const disposition = response.headers.get('content-disposition') ?? parsed.searchParams.get('response-content-disposition') ?? '';
    const named = disposition.match(/filename\*=[\w-]+''([^;]+)/i)?.[1] ?? disposition.match(/filename="?([^";]+)/i)?.[1];
    const raw = named ?? parsed.pathname.slice(parsed.pathname.lastIndexOf('/') + 1);
    try {
        return decodeURIComponent(raw).trim();
    } catch {
        return raw.trim();
    }
}

export interface ParsedFile {
    type: 'text' | 'image' | 'audio' | 'video' | 'document' | 'webpage' | 'unknown';
    text?: string;
    url?: string;
    summary: string;
    mimeType: string;
    truncated?: boolean;
    metadata?: {
        title?: string | null;
        excerpt?: string | null;
        byline?: string | null;
        pageCount?: number;
        rowCount?: number;
        sheetCount?: number;
        slideCount?: number;
        /** A ZIP archive: how many entries it holds, and from how many the text was extracted. */
        entryCount?: number;
        entriesRead?: number;
    };
    /** Why a read did not give text, when it did not: busy, timeout, safety_limit, crashed, unsupported, invalid or cancelled. */
    outcome?: ReadOutcome;
}

/** Who a read is for and how soon it is wanted, so one person's files can't starve everyone else's. */
export interface ParseOptions {
    /** The person or bot the read is for: each holds a limited number of reads at once. */
    owner?: string;
    /** A reply someone is waiting for ('interactive', the default), or keeping a file for later ('background'). */
    priority?: Priority;
    /** Ends the read (a Forget): its process is stopped and nothing is kept. */
    signal?: AbortSignal;
    /** The bot the read is for: Orbit is asked by it for the ZIP sizes before a ZIP is opened. */
    botId?: string;
}

/** Files whose bytes were already read and checked, by their link: inside `FileParser.withLoadedFiles`, the only ones that can be read. */
export type LoadedFiles = ReadonlyMap<string, { bytes: ArrayBuffer; type: string }>;

export class FileParser {
    private static readonly loaded = new AsyncLocalStorage<LoadedFiles>();

    /**
     * Runs `work` (the same reading every bot does) on files whose bytes were read and checked already, a guest's uploads for
     * instance: their links read from those bytes, and nothing else can be fetched while it runs, so a document that names other
     * addresses never reaches the network.
     */
    static withLoadedFiles<T>(files: LoadedFiles, work: () => Promise<T>): Promise<T> {
        return FileParser.loaded.run(files, work);
    }

    // Short-lived URL-keyed memo for sniffContentType: coalesces in-flight
    // requests and caches results briefly (see sniffContentType).
    private static sniffCache = new Map<
        string,
        { promise: Promise<string | null>; expiresAt: number }
    >();
    private static readonly SNIFF_CACHE_TTL_MS = 30_000;

    static readonly MAX_FILE_CHARS = MAX_FILE_CHARS;

    /**
     * Parse a file from a URL by its mime type. `maxChars` is how much of its text is kept: the bot's "Reads from a page
     * or file" (Orbit #666).
     */
    static async parseFile(url: string, mimeType: string, maxChars: number = MAX_FILE_CHARS, options: ParseOptions = {}): Promise<ParsedFile> {
        const base = { url, mimeType };
        const mt = mimeType.toLowerCase();

        // Image files — no fetch, just note the URL
        if (mt.startsWith('image/')) {
            return {
                ...base,
                type: 'image',
                summary: `Image at ${url}`,
            };
        }

        // Audio files — note type only (STT not implemented)
        if (mt.startsWith('audio/')) {
            return {
                ...base,
                type: 'audio',
                summary: 'Audio file — content not extracted',
            };
        }

        // Video files — note type only
        if (mt.startsWith('video/')) {
            return {
                ...base,
                type: 'video',
                summary: 'Video file — content not extracted',
            };
        }

        // PDF documents
        if (mt === 'application/pdf') {
            return FileParser.readWithPool('pdf', url, base, maxChars, options);
        }

        // Word documents (.docx, and legacy .doc which says to convert it)
        if (
            mt === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
            mt === 'application/msword'
        ) {
            return FileParser.readWithPool('word', url, base, maxChars, options);
        }

        // Spreadsheets (.xlsx and .xls)
        if (
            mt === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
            mt === 'application/vnd.ms-excel'
        ) {
            return FileParser.readWithPool('spreadsheet', url, base, maxChars, options);
        }

        // Presentations (.pptx/.ppsx, and legacy .ppt which is declined)
        if (mt === PPTX_MIME || mt === PPSX_MIME || mt === PPT_MIME) {
            return FileParser.readWithPool('presentation', url, base, maxChars, options);
        }

        // ZIP archives: switchable on their own (BOT_ZIP_READING=off), and never read on this thread
        if (isZipType(mt)) {
            if (!zipReadingOn()) {
                return {
                    ...base,
                    type: 'document',
                    text: "[Couldn't read this ZIP file: reading ZIP files is switched off for now. Ask them to send the files one by one]",
                    summary: 'ZIP file — reading is switched off',
                    outcome: 'unsupported',
                };
            }
            const zip = await zipSizesForRead(options.botId);
            // Not opened under sizes that may not be Orbit's; only the model is told
            if (!zip) return { ...base, type: 'document', summary: 'ZIP file not read: it could not be read just now', outcome: 'cancelled' };
            return FileParser.readWithPool('archive', url, base, maxChars, options, zip);
        }

        // A saved email: its message and the files attached to it, read like an archive's
        if (mt === 'message/rfc822') {
            return FileParser.readWithPool('email', url, base, maxChars, options);
        }

        // Web pages (HTML) — extract with Readability + Turndown
        if (mt === 'text/html' || mt === 'application/xhtml+xml') {
            return FileParser.parseWebPage(url, base, maxChars, options.signal);
        }

        // Text-like files — fetch and return inline content
        if (
            mt.startsWith('text/') ||
            mt === 'application/json' ||
            mt === 'application/xml' ||
            mt === 'application/javascript' ||
            mt.endsWith('+xml') ||
            mt.endsWith('+json')
        ) {
            return FileParser.fetchTextFile(url, mimeType, base, maxChars, options.signal);
        }

        // Everything else — not supported
        return {
            ...base,
            type: 'unknown',
            summary: `File type ${mimeType} — content not extracted`,
        };
    }

    /**
     * Read a document through the parser pool (ParserPool): Word, spreadsheets, presentations, ZIP archives and PDFs are never
     * read on this thread. A ticket is taken before the file is downloaded, the bytes go to a process of its own that is ended
     * afterwards, and the answer comes back as the same text a reader always gave, or as a plain line saying why it could not.
     */
    private static async readWithPool(
        kind: ReaderKind,
        url: string,
        base: { url: string; mimeType: string },
        maxChars: number,
        options: ParseOptions,
        /** The ZIP sizes this read was let in under: what Orbit says while the file downloads is for the next one. */
        zip?: ZipSizeLimits
    ): Promise<ParsedFile> {
        const limits = botFileLimits();
        const pool = ParserPool.shared();
        let ticket: Ticket | null = null;
        try {
            if (options.signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
            await FileParser.validateUrl(url);
            // Taken before the download: a full pool refuses here and nothing is held in memory for it
            ticket = pool.admit({ owner: options.owner ?? 'shared', priority: options.priority ?? 'interactive' });
            const buffer = await FileParser.fetchBuffer(url, limits.brickReadMb * MiB, options.signal, (arrived) => ticket?.setBytes(arrived));
            ticket.setBytes(buffer.byteLength);
            const output = await ticket.run(
                { kind, mimeType: base.mimeType, maxChars, sheet: sheetPreview(limits), timeLimitMs: Math.floor(pool.config.timeoutMs * 0.8), ...(zip ? { zip } : {}) },
                new Uint8Array(buffer),
                options.signal
            );
            return { ...base, ...output };
        } catch (error: any) {
            return FileParser.unread(kind, error, base);
        } finally {
            ticket?.release();
        }
    }

    /**
     * Copy, split or change a workbook (#2200) through the same pool: the file is fetched once, and one run of the parser
     * process does the whole operation on those bytes. Room is held for the file, what is made from it and the copy of that
     * opened again to be checked, before anything is downloaded. Throws `PoolRefusal`; there is no other way to run it.
     */
    static async runSheetOp(url: string, op: SheetOp, options: ParseOptions = {}): Promise<SheetOpResult> {
        const pool = ParserPool.shared();
        // A split answers with many files at once, up to what a reader may write back; a copy or a change with one
        const limits = botFileLimits();
        const make = { maxBytes: limits.brickMakeMb * MiB, maxCells: limits.brickMakeCells, maxTabs: limits.brickMakeTabs };
        const made = op.op === 'split' ? READ_LIMITS.maxOutputBytes : 2 * make.maxBytes;
        let ticket: Ticket | null = null;
        try {
            if (options.signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
            await FileParser.validateUrl(url);
            ticket = pool.admit({ owner: options.owner ?? 'shared', priority: options.priority ?? 'interactive', reserveBytes: DOWNLOAD_CAP_BYTES + made });
            const buffer = await FileParser.fetchBuffer(url, limits.brickReadMb * MiB, options.signal, (arrived) => ticket?.setBytes(arrived + made));
            ticket.setBytes(buffer.byteLength + made);
            const output = await ticket.run(
                { kind: 'spreadsheet', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', maxChars: 0, timeLimitMs: Math.floor(pool.config.timeoutMs * 0.8), op, make },
                new Uint8Array(buffer),
                options.signal
            );
            if (!output.op) throw new PoolRefusal('crashed', 'the file reader gave no usable answer');
            return output.op;
        } finally {
            ticket?.release();
        }
    }

    /**
     * Count a workbook, or compare it with a second one (#2200), in one run of the parser process on the bytes fetched here.
     * Room is held for every file before anything is downloaded. Throws `PoolRefusal`; there is no other way to run it.
     */
    static async runSheetCheck(urls: readonly string[], check: SheetCheckOp, options: ParseOptions = {}): Promise<SheetCheckResult> {
        const pool = ParserPool.shared();
        const maxBytes = botFileLimits().brickReadMb * MiB;
        let ticket: Ticket | null = null;
        try {
            if (options.signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
            for (const url of urls) await FileParser.validateUrl(url);
            ticket = pool.admit({ owner: options.owner ?? 'shared', priority: options.priority ?? 'interactive', reserveBytes: DOWNLOAD_CAP_BYTES * urls.length });
            const files: Uint8Array[] = [];
            let held = 0;
            for (const url of urls) {
                const buffer = await FileParser.fetchBuffer(url, maxBytes, options.signal, (arrived) => ticket?.setBytes(held + arrived));
                files.push(new Uint8Array(buffer));
                held += buffer.byteLength;
                ticket.setBytes(held);
            }
            const output = await ticket.run(
                {
                    kind: 'spreadsheet',
                    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    maxChars: 0,
                    timeLimitMs: Math.floor(pool.config.timeoutMs * 0.8),
                    check: { ...check, ...(files.length > 1 ? { secondAt: files[0].byteLength } : {}) },
                },
                files.length > 1 ? Buffer.concat(files) : files[0],
                options.signal
            );
            if (!output.check) throw new PoolRefusal('crashed', 'the file reader gave no usable answer');
            return output.check;
        } finally {
            ticket?.release();
        }
    }

    /** What a read that did not give text becomes: a plain line the bot can pass on, and why, never a guess. */
    private static unread(kind: ReaderKind, error: unknown, base: { url: string; mimeType: string }): ParsedFile {
        const label = READER_LABEL[kind];
        const line = (outcome: ReadOutcome, text: string, summary: string): ParsedFile => ({ ...base, type: 'document', text: `[Couldn't read this ${label}: ${text}]`, summary, outcome });
        if (error instanceof PoolRefusal || error instanceof ReadRefusal) {
            switch (error.outcome) {
                case 'busy':
                    return line('busy', 'the file reader is busy just now. Say so, and offer to try again in a moment', `Not read: the file reader is busy (${label})`);
                case 'timeout':
                    return line('timeout', 'reading it took longer than the time allowed. That is not a sign the file is too big. Offer to try again, or ask for a simpler copy', `Not read: ran out of time (${label})`);
                case 'safety_limit':
                    return line('safety_limit', 'it needs more memory than is safe to use here. Ask them to send it in smaller parts', `Not read: over a safety limit (${label})`);
                case 'cancelled':
                    return line('cancelled', 'the read was cancelled', `Not read: cancelled (${label})`);
                case 'crashed':
                    return line('crashed', 'the file reader stopped unexpectedly. Say so, and offer to try again', `Not read: the file reader stopped (${label})`);
                default:
                    return line(error.outcome, error.message, `Failed to parse ${label}`);
            }
        }
        const message = (error as { message?: string })?.message || 'Unknown error';
        if (kind === 'presentation') {
            return { ...base, type: 'document', text: `[Couldn't read this PowerPoint file: ${message}]`, summary: 'Failed to parse PowerPoint presentation', outcome: 'invalid' };
        }
        const name = kind === 'pdf' ? 'PDF' : kind === 'word' ? 'Word document' : kind === 'spreadsheet' ? 'spreadsheet' : kind === 'archive' ? 'ZIP file' : kind === 'email' ? 'email' : 'PowerPoint presentation';
        return { ...base, type: 'document', text: `[Failed to extract ${name} content: ${message}]`, summary: `Failed to parse ${name}`, outcome: 'invalid' };
    }

    /**
     * Parse a web page HTML, extracting clean markdown via Readability + Turndown.
     */
    private static async parseWebPage(
        url: string,
        base: { url: string; mimeType: string },
        maxChars: number,
        signal?: AbortSignal
    ): Promise<ParsedFile> {
        try {
            const maxBytes = botFileLimits().brickReadMb * MiB;
            await FileParser.validateUrl(url);

            const buffer = await FileParser.fetchBuffer(url, maxBytes, signal);
            const html = new TextDecoder().decode(buffer);
            if (!html || html.length < 50) {
                return {
                    ...base,
                    type: 'webpage',
                    text: '[Web page — empty or minimal content]',
                    summary: 'Web page returned no meaningful content',
                };
            }

            const extracted = extractWebContent(html, url);
            if (!extracted.content || extracted.content.trim().length < 20) {
                return {
                    ...base,
                    type: 'webpage',
                    text: `[Web page at ${url} — no extractable article content]`,
                    summary: 'Web page without extractable content',
                    metadata: {
                        title: extracted.title,
                    },
                };
            }

            const headerParts: string[] = [];
            if (extracted.title) headerParts.push(`# ${extracted.title}`);
            if (extracted.byline) headerParts.push(`*By ${extracted.byline}*`);
            if (extracted.excerpt && !extracted.content.startsWith(extracted.excerpt)) {
                headerParts.push(`> ${extracted.excerpt}`);
            }
            if (headerParts.length > 0) headerParts.push('');

            const fullContent = headerParts.join('\n') + extracted.content;
            const truncated = fullContent.length > maxChars;

            return {
                ...base,
                type: 'webpage',
                text: truncated ? fullContent.slice(0, maxChars) : fullContent,
                summary: `Web page: ${extracted.title || 'Untitled'} (${fullContent.length} chars${truncated ? ', truncated' : ''})`,
                truncated,
                metadata: {
                    title: extracted.title,
                    excerpt: extracted.excerpt,
                    byline: extracted.byline,
                },
            };
        } catch (error: any) {
            if (error instanceof PoolRefusal && error.outcome === 'cancelled') return { ...base, type: 'webpage', text: "[Couldn't read this web page: the read was cancelled]", summary: 'Not read: cancelled (web page)', outcome: 'cancelled' };
            return {
                ...base,
                type: 'webpage',
                text: `[Failed to fetch web page content: ${error.message || 'Unknown error'}]`,
                summary: 'Failed to fetch web page',
                metadata: { title: null, excerpt: null, byline: null },
            };
        }
    }

    /**
     * Fetch a file buffer from a URL with SSRF-safe redirect validation.
     * Uses redirect: 'manual' and validates each hop to prevent redirect
     * chains from pivoting to internal or private addresses.
     */
    private static async fetchBuffer(url: string, maxBytes = botFileLimits().brickReadMb * MiB, signal?: AbortSignal, onBytes?: (total: number) => void): Promise<ArrayBuffer> {
        const loaded = FileParser.loaded.getStore();
        if (loaded) {
            const file = loaded.get(url);
            if (!file) throw new Error('Only the files already read can be read here');
            if (file.bytes.byteLength > maxBytes) throw new Error(`File too large (over ${maxBytes / 1024 / 1024}MB)`);
            return file.bytes;
        }
        const MAX_REDIRECTS = 5;
        const MAX_BYTES = maxBytes;
        let currentUrl = url;
        for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
            // A caller that no longer wants the file (Forget) ends the download, and what it holds in the pool is given back
            if (signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
            await FileParser.validateUrl(currentUrl);
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), FILE_PARSER_TIMEOUT_MS);
            const onCallerAbort = () => controller.abort();
            signal?.addEventListener('abort', onCallerAbort, { once: true });
            try {
                // An abort that came while the address was being checked ran before the listener above: the download does not start
                if (signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
                const response = await fetch(currentUrl, {
                    redirect: 'manual',
                    signal: controller.signal,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (compatible; BAWESBot/1.0; +https://bawes.net)',
                    },
                });
                if (response.status >= 300 && response.status < 400) {
                    const location = response.headers.get('location');
                    if (!location) {
                        throw new Error(`Redirect ${response.status} with no Location header`);
                    }
                    currentUrl = new URL(location, currentUrl).href;
                    continue; // validate next hop
                }
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status} fetching ${currentUrl}`);
                }
                // Stream body with size cap — prevents OOM on large files
                const reader = response.body?.getReader();
                if (!reader) throw new Error('No response body');
                const chunks: Uint8Array[] = [];
                // A size the server states is allocated once and filled as the file arrives: the chunks are never held next to a second full copy
                const declared = Number(response.headers.get('content-length'));
                // The pool is told the stated size BEFORE it is allocated (it may refuse: nothing is allocated then), and keeps being told at least that while the buffer is held, so
                // a server that states 25 MB and then stalls is counted at 25 MB for as long as it holds that memory (Sentry on #2209)
                const stated = Number.isInteger(declared) && declared > 0 && declared <= MAX_BYTES ? declared : 0;
                if (stated) {
                    try {
                        onBytes?.(stated);
                    } catch (refused) {
                        await reader.cancel().catch(() => undefined);
                        throw refused;
                    }
                }
                let whole: Uint8Array | null = stated ? new Uint8Array(stated) : null;
                // The size of the buffer that stays referenced until the file is put together (a view of it kept in `chunks` keeps all of it alive), so it stays counted until then
                const retained = stated;
                let total = 0;
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const before = total;
                    total += value.byteLength;
                    // The pool is told as the file arrives, and may refuse it part way (the download then stops)
                    try {
                        onBytes?.(Math.max(total, retained));
                    } catch (refused) {
                        await reader.cancel().catch(() => undefined);
                        throw refused;
                    }
                    if (total > MAX_BYTES) {
                        await reader.cancel();
                        throw new Error(`File too large (over ${MAX_BYTES / 1024 / 1024}MB)`);
                    }
                    if (whole && total <= whole.length) {
                        whole.set(value, before);
                    } else {
                        // The server said another size: what came in so far joins the chunks, and the file is put together at the end.
                        // What came in is COPIED, so the allocation made for the stated size is let go (a view of it would keep all of it alive, even an empty one).
                        // Nothing more needs counting for it: the file has passed the stated size, so what is held is at least what the pool is told already
                        if (whole) {
                            if (before > 0) chunks.push(whole.slice(0, before));
                            whole = null;
                        }
                        chunks.push(value);
                    }
                }
                if (whole && total === whole.length) return whole.buffer as ArrayBuffer;
                if (whole) chunks.push(whole.subarray(0, total));
                // Putting the chunks together holds the file twice for a moment: the pool is told so first, and may refuse (it is told the file's own size again right after)
                onBytes?.(Math.min(total + Math.max(total, retained), DOWNLOAD_CAP_BYTES * 2));
                const combined = new Uint8Array(total);
                let offset = 0;
                for (const chunk of chunks) {
                    combined.set(chunk, offset);
                    offset += chunk.byteLength;
                }
                return combined.buffer as ArrayBuffer;
            } catch (error) {
                if (signal?.aborted) throw new PoolRefusal('cancelled', 'the read was cancelled');
                throw error;
            } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', onCallerAbort);
            }
        }
        throw new Error(`Too many redirects (${MAX_REDIRECTS}) fetching ${url}`);
    }

    /** A file's bytes by the same SSRF-safe fetch the parser uses, with its own size cap (a voice note's clip is read this way). */
    static fetchBytes(url: string, maxBytes: number): Promise<ArrayBuffer> {
        return FileParser.fetchBuffer(url, maxBytes);
    }

    /**
     * SSRF guard: validate a URL before fetching.
     * Public so other modules (e.g. vision image-URL collection) can apply the
     * same safe-destination check to URLs they hand off to external providers.
     */
    static async validateUrl(url: string): Promise<void> {
        const loaded = FileParser.loaded.getStore();
        if (loaded) {
            if (loaded.has(url)) return;
            throw new Error('Only the files already read can be read here');
        }
        let parsedUrl: URL;
        try {
            parsedUrl = new URL(url);
        } catch {
            throw new Error(`Invalid URL: ${url}`);
        }

        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            throw new Error(`Unsupported URL scheme: ${parsedUrl.protocol}`);
        }

        const hostname = parsedUrl.hostname;

        if (FileParser.isPrivateHost(hostname)) {
            throw new Error(`URL hostname '${hostname}' is a private or reserved address`);
        }

        const hostnameSafe = await FileParser.resolveIsExternal(hostname);
        if (!hostnameSafe) {
            throw new Error(`URL hostname '${hostname}' resolves to a private/internal IP address`);
        }
    }

    private static isPrivateHost(hostname: string): boolean {
        const raw = hostname.replace(/^\[|\]$/g, '');

        if (raw === 'localhost' || raw === '::1' || /^127\.\d+\.\d+\.\d+$/.test(raw)) return true;
        if (/^10\./.test(raw)) return true;
        if (/^172\.(1[6-9]|2\d|3[01])\./.test(raw)) return true;
        if (/^192\.168\./.test(raw)) return true;
        if (/^169\.254\./.test(raw)) return true;
        if (raw === '0.0.0.0') return true;
        if (raw === '::') return true;
        if (/^fc00:/i.test(raw) || /^fd00:/i.test(raw)) return true;
        if (/^fe80:/i.test(raw)) return true;
        if (raw.endsWith('.internal') || raw === 'host.docker.internal') return true;
        if (raw === 'metadata.google.internal' || raw === 'metadata.internal') return true;
        if (raw.endsWith('.local')) return true;
        return false;
    }

    private static isPrivateIp(ip: string): boolean {
        // IPv4-mapped IPv6 (RFC 4291 §2.2.3) — ::ffff:a.b.c.d and its canonical
        // hex form ::ffff:xxxx:xxxx (e.g. ::ffff:7f00:1 = 127.0.0.1) embed an
        // IPv4 address that must be evaluated with the same private-range
        // checks below. WHATWG URL parsing canonicalizes the dotted form into
        // hex groups, so both shapes must be decoded before the existing tests.
        const mapped = ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[0-9a-f]{1,4}:[0-9a-f]{1,4})$/i);
        if (mapped) {
            let embedded: string;
            if (mapped[1].includes('.')) {
                embedded = mapped[1];
            } else {
                const [hi, lo] = mapped[1].split(':').map((h) => parseInt(h, 16));
                embedded = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
            }
            return FileParser.isPrivateIp(embedded);
        }
        if (/^127\.\d+\.\d+\.\d+$/.test(ip)) return true;
        if (ip === '0.0.0.0' || ip === '::1' || /^::$/.test(ip)) return true;
        if (/^10\.\d+\.\d+\.\d+$/.test(ip)) return true;
        if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(ip)) return true;
        if (/^192\.168\.\d+\.\d+$/.test(ip)) return true;
        if (/^169\.254\.\d+\.\d+$/.test(ip)) return true;
        if (ip === '169.254.169.254') return true;
        // Carrier-grade NAT (RFC 6598)
        if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(ip)) return true;
        // Multicast (224.0.0.0/4)
        if (/^22[4-9]\./.test(ip) || /^23[0-9]\./.test(ip)) return true;
        // Reserved (240.0.0.0/4) including limited broadcast
        if (/^24[0-9]\./.test(ip) || /^25[0-5]\./.test(ip)) return true;
        // Benchmarking (198.18.0.0/15, RFC 2544)
        if (/^198\.(1[8-9])\.\d+\.\d+$/.test(ip)) return true;
        // IPv6 unique-local and link-local
        if (/^f[cd][0-9a-f]{0,3}:/i.test(ip)) return true;
        if (/^fe[89a-b][0-9a-f]:/i.test(ip)) return true;
        return false;
    }

    private static async resolveIsExternal(hostname: string): Promise<boolean> {
        // Numeric and bracketed literals — parse and pass through isPrivateIp
        if (/^[\d.]+$/.test(hostname)) {
            return !FileParser.isPrivateIp(hostname);
        }
        if (/^[0-9a-f:]+$/i.test(hostname) && hostname.includes(':')) {
            // Strip IPv4-mapped prefix (::ffff:x.x.x.x) for isPrivateIp check
            const stripped = hostname.replace(/^::ffff:/i, '');
            if (/^\d+\.\d+\.\d+\.\d+$/.test(stripped)) {
                return !FileParser.isPrivateIp(stripped);
            }
            return !FileParser.isPrivateIp(hostname);
        }
        if (hostname.startsWith('[')) {
            const inner = hostname.slice(1, -1);
            return !FileParser.isPrivateIp(inner);
        }
        let safe = true;
        let resolved = false;
        let notNow: string | undefined;
        try {
            const v4 = await resolve4(hostname);
            resolved = true;
            if (v4.some(ip => FileParser.isPrivateIp(ip))) safe = false;
        } catch (error) { notNow ??= FileParser.dnsNotNow(error); /* no A record */ }
        try {
            const v6 = await resolve6(hostname);
            resolved = true;
            if (v6.some(ip => FileParser.isPrivateIp(ip))) safe = false;
        } catch (error) { notNow ??= FileParser.dnsNotNow(error); /* no AAAA record */ }
        // A resolver that did not answer just now is said as such (to ask again later), never as a private address; still fail-closed
        if (!resolved && notNow) throw new Error(`DNS not answered for '${hostname}' just now (${notNow})`);
        // Fail-closed: if neither A nor AAAA resolved, we can't verify safety
        return resolved ? safe : false;
    }

    /** The code of a DNS failure that may pass on its own (a timeout, a resolver that failed or refused), or undefined. */
    private static dnsNotNow(error: unknown): string | undefined {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'string' && /^(ETIMEOUT|ESERVFAIL|EREFUSED|ECONNREFUSED|EAI_AGAIN|ECANCELLED|ETIMEDOUT)$/.test(code) ? code : undefined;
    }

    /**
     * Sniff a URL's Content-Type via HEAD (5s cap), behind the SSRF guard.
     *
     * Extension inference happens at the call site; this is the extension
     * fallback for URLs without a recognizable extension (Unsplash, signed
     * S3/CDN URLs, `photo?id=123`). Returns null when undetermined (validation
     * failure, network error, missing header) so callers can fall back.
     *
     * Results are memoized briefly per URL: the same extension-less URL is
     * sniffed twice per message cycle (collectImageUrls for vision,
     * formatParsedAttachment for text classification). In-flight requests are
     * coalesced; cached results expire after SNIFF_CACHE_TTL_MS.
     */
    static sniffContentType(url: string): Promise<string | null> {
        const loaded = FileParser.loaded.getStore();
        if (loaded) return Promise.resolve(loaded.get(url)?.type ?? null);
        const cached = FileParser.sniffCache.get(url);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.promise;
        }
        const promise = FileParser.doSniffContentType(url);
        FileParser.sniffCache.set(url, {
            promise,
            expiresAt: Date.now() + FileParser.SNIFF_CACHE_TTL_MS,
        });
        // Evict after the TTL elapses, NOT when the promise settles — the sniff
        // itself is capped at ~5s, far short of the 30s TTL, so checking expiry
        // at settle time could never delete anything (single-use URLs would
        // accumulate in the cache for the life of the process).
        setTimeout(() => {
            const entry = FileParser.sniffCache.get(url);
            if (entry && entry.promise === promise) {
                FileParser.sniffCache.delete(url);
            }
        }, FileParser.SNIFF_CACHE_TTL_MS);
        return promise;
    }

    private static async doSniffContentType(url: string): Promise<string | null> {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            try {
                // DNS resolution inside validateUrl does not observe the abort
                // signal, so race it against the same 5s deadline — slow lookups
                // must not extend the documented cap.
                const abortRace = new Promise<never>((_, reject) => {
                    controller.signal.addEventListener(
                        'abort',
                        () => reject(new Error('sniff aborted')),
                        { once: true }
                    );
                });
                // SSRF guard: same hop-validated redirect handling as fetchBuffer —
                // validate the initial URL AND every redirect target, so a
                // public attacker URL cannot 302 the request into an internal
                // or private endpoint (localhost, 169.254.169.254, 10.x, ...).
                const request = async (init: RequestInit): Promise<{ response: Response; url: string } | null> => {
                    const MAX_REDIRECTS = 5;
                    let currentUrl = url;
                    for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
                        await Promise.race([FileParser.validateUrl(currentUrl), abortRace]);
                        const response = await fetch(currentUrl, { ...init, redirect: 'manual', signal: controller.signal });
                        if (response.status >= 300 && response.status < 400) {
                            const location = response.headers.get('location');
                            if (!location) return null;
                            currentUrl = new URL(location, currentUrl).href;
                            continue; // validate next hop
                        }
                        return { response, url: currentUrl };
                    }
                    return null; // redirect chain exceeded MAX_REDIRECTS
                };
                const typeOf = (response: Response): string | null => response.headers.get('content-type')?.split(';')[0].trim() || null;

                const head = await request({ method: 'HEAD' });
                if (!head) return null;
                // An error answer's type is the error page's, never the file's: a link signed for reading only refuses HEAD
                // (an email attachment an App hands over is one), and its PDF was then read as XML text
                const refused = head.response.status >= 400;
                const headType = refused ? null : typeOf(head.response);
                if (!namesNoKind(headType)) return headType;

                // The server did not say: the first bytes are asked for, as the reader itself would (GET)
                const get = await request({ method: 'GET', headers: { Range: `bytes=0-${SNIFF_BYTES - 1}` } });
                if (!get) return headType;
                if (!get.response.ok) {
                    // The error page is not read: let it go so its connection is not held
                    await get.response.body?.cancel().catch(() => undefined);
                    return headType;
                }
                const start = await FileParser.firstBytes(get.response, SNIFF_BYTES);
                return fileTypeOf(start, typeOf(get.response), fileNameOf(get.url, get.response)) ?? headType;
            } finally {
                clearTimeout(timeoutId);
            }
        } catch {
            // Fail soft: caller falls back to its existing mime/octet-stream default
            return null;
        }
    }

    /** The first bytes of an answer; the rest is let go (a server may ignore Range and send the whole file). */
    private static async firstBytes(response: Response, count: number): Promise<Uint8Array> {
        const reader = response.body?.getReader();
        if (!reader) return new Uint8Array(0);
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            while (total < count) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);
                total += value.byteLength;
            }
        } finally {
            await reader.cancel().catch(() => undefined);
        }
        return Buffer.concat(chunks).subarray(0, count);
    }

    /**
     * Fetch a text file from a URL and return its content.
     */
    private static async fetchTextFile(
        url: string,
        mimeType: string,
        base: { url: string; mimeType: string },
        maxChars: number,
        signal?: AbortSignal
    ): Promise<ParsedFile> {
        try {
            const maxBytes = botFileLimits().brickReadMb * MiB;
            await FileParser.validateUrl(url);

            const buffer = await FileParser.fetchBuffer(url, maxBytes, signal);
            const text = new TextDecoder().decode(buffer);
            if (text.length > maxChars) {
                return {
                    ...base,
                    type: 'text',
                    text: text.slice(0, maxChars),
                    summary: `Text file (${text.length} chars, truncated to ${maxChars})`,
                    truncated: true,
                };
            }
            return {
                ...base,
                type: 'text',
                text,
                summary: `Text file (${text.length} chars)`,
            };
        } catch (error: any) {
            if (error instanceof PoolRefusal && error.outcome === 'cancelled') return { ...base, type: 'text', text: "[Couldn't read this file: the read was cancelled]", summary: 'Not read: cancelled (text file)', outcome: 'cancelled' };
            return {
                ...base,
                type: 'text',
                text: `[Failed to fetch file content: ${error.message || 'Unknown error'}]`,
                summary: 'Failed to fetch file',
            };
        }
    }

    /**
     * Extract file extension from a URL.
     */
    static getExtension(url: string): string {
        try {
            const pathname = new URL(url).pathname;
            const dotIndex = pathname.lastIndexOf('.');
            if (dotIndex === -1) return '';
            return pathname.slice(dotIndex + 1).toLowerCase();
        } catch {
            const queryStripped = url.split('?')[0];
            const dotIndex = queryStripped.lastIndexOf('.');
            if (dotIndex === -1) return '';
            return queryStripped.slice(dotIndex + 1).toLowerCase();
        }
    }
}
