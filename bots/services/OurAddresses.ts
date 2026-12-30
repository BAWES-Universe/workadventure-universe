/**
 * One rulebook for two questions the bot server asks about a web address before it touches it:
 *
 * 1. "Is this file already ours?" (`isOurFileAddress`). A file that is already in our storage is sent as it is; any other
 *    address is fetched and copied into storage first, so nobody's app loads it from an outside site. The answer comes
 *    from the parsed address, never from part of the text: the scheme, host and port must equal those of one of our
 *    uploader addresses and the path must sit under its path, or the whole address must be one we stored ourselves.
 *    An address with a user name or password in it is never ours.
 *
 * 2. "Fetch it, but only from where we checked" (`pinnedFetch`). The name is looked up once, every address it gives
 *    must be public, and the connection goes to exactly those addresses. The name is never looked up a second time,
 *    so it can't switch to a private address between the check and the call. For https the certificate is still
 *    checked against the name. Redirects are handed back to the caller, never followed here.
 *
 * The reply-card picture fetch and the picture server use these same two functions (agreed rules v4, D5 and D10).
 */

import http from 'http';
import https from 'https';
import { lookup as dnsLookup } from 'dns/promises';
import { Readable } from 'stream';
import { isPublicAddress } from '../ai/ownComputerFetch';

/**
 * The address to send for a file already in our storage, or null when it is not ours. A link `isStored` knows is given
 * back exactly as it was stored. A link under one of `bases` is given back as the parser wrote it, never as the raw
 * text: the text another, stricter parser reads could name a different host (a backslash, for one).
 */
export function ourFileAddress(raw: string, bases: Iterable<string | undefined>, isStored: (address: string) => boolean = () => false): string | null {
    if (isStored(raw)) return raw;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    for (const base of bases) {
        if (base && isUnder(url, base)) return url.href;
    }
    return null;
}

/** Whether `raw` is a file already in our storage: under one of `bases` (exactly), or a link `isStored` knows as ours. */
export function isOurFileAddress(raw: string, bases: Iterable<string | undefined>, isStored: (address: string) => boolean = () => false): boolean {
    return ourFileAddress(raw, bases, isStored) !== null;
}

/** Same scheme, host and port as `base`, and a path inside `base`'s path (the parser has already resolved any dot segments). */
function isUnder(url: URL, base: string): boolean {
    let root: URL;
    try {
        root = new URL(base);
    } catch {
        // A relative base such as "/uploader" names no host, so nothing can be proven to be under it
        return false;
    }
    if (root.protocol !== url.protocol || root.host !== url.host) return false;
    if (root.username || root.password) return false;
    const prefix = `${root.pathname.replace(/\/+$/, '')}/`;
    return url.pathname.startsWith(prefix) && url.pathname.length > prefix.length;
}

/**
 * The uploader's own base for a file link it gave back, such as `https://example.com/uploader` for
 * `https://example.com/uploader/upload-file/7f3a.png`. Null for any other shape (a bucket link, for one).
 */
export function uploaderBaseOf(location: string): string | null {
    let url: URL;
    try {
        url = new URL(location);
    } catch {
        return null;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    const match = /^(.*)\/upload-file\/[^/]+$/.exec(url.pathname);
    if (!match) return null;
    return `${url.origin}${match[1]}`;
}

export class RefusedAddressError extends Error {
    constructor(public readonly problem: 'scheme' | 'credentials' | 'private' | 'unresolved') {
        super(`[OurAddresses] Address refused: ${problem}`);
    }
}

type LookedUp = { address: string; family: number };

export interface PinnedFetchDeps {
    lookup?: (hostname: string) => Promise<LookedUp[]>;
    isAllowed?: (address: string) => boolean;
    /** Tests only (a local server with its own certificate). Production never gives it. */
    ca?: string | Buffer;
}

const defaultLookup = (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true });

/** The same name the bot server already gives when it reads a page, so sites that refuse a request with no name still answer */
export const BOT_USER_AGENT = 'Mozilla/5.0 (compatible; BAWESBot/1.0; +https://bawes.net)';
/** Used when a caller passes none (a caller may ask for at most four times these): the whole call, connecting to the last byte, and the size of the answer */
export const PINNED_TIMEOUT_MS = 30_000;
export const PINNED_MAX_BYTES = 25 * 1024 * 1024;

export interface PinnedFetchInit {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    /** The whole call, from connecting to the last byte of the answer */
    timeoutMs?: number;
    /** The answer is failed once it grows past this */
    maxBytes?: number;
}

/** Room for a coding's own bytes (headers, checksums) on top of the cap, when the packed answer is counted */
const PACKED_OVERHEAD_BYTES = 64 * 1024;
/** The same code axios gives for "too big", so callers that treat it as final (chatRefusedForGood) keep doing so */
const tooLarge = (maxBytes: number) => Object.assign(new Error(`[OurAddresses] Answer is larger than ${maxBytes} bytes`), { code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
const timeoutError = () => Object.assign(new Error('[OurAddresses] Timed out'), { name: 'TimeoutError' });
const abortError = () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });

/** `work`, unless the time runs out or the signal fires first; a late answer is dropped. */
function withinLimits<T>(work: Promise<T>, timeoutMs: number, signal: AbortSignal | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => finish(() => reject(timeoutError())), timeoutMs);
        const onAbort = () => finish(() => reject(abortError()));
        let done = false;
        function finish(then: () => void) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            then();
        }
        // The work is always followed, so its late failure is never left unhandled
        work.then(
            (value) => finish(() => resolve(value)),
            (error: unknown) => finish(() => reject(error))
        );
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
    });
}

/**
 * A GET to `raw`, connected only to the public addresses its name was checked to have. Redirects come back with no
 * body (their connection is closed at once). The call has its own time limit and size cap, so no caller can forget them.
 */
export async function pinnedFetch(raw: string, init: PinnedFetchInit = {}, deps: PinnedFetchDeps = {}): Promise<Response> {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new RefusedAddressError('scheme');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RefusedAddressError('scheme');
    if (url.username || url.password) throw new RefusedAddressError('credentials');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const isAllowed = deps.isAllowed ?? isPublicAddress;
    const signal = init.signal;
    const timeoutMs = Math.min(init.timeoutMs ?? PINNED_TIMEOUT_MS, PINNED_TIMEOUT_MS * 4);
    const maxBytes = Math.min(init.maxBytes ?? PINNED_MAX_BYTES, PINNED_MAX_BYTES * 4);
    // One clock for the whole call, the lookup included: a slow lookup can't stretch it, and a late answer opens nothing
    const deadline = Date.now() + timeoutMs;
    // A call cancelled before it starts looks nothing up
    if (signal?.aborted) throw abortError();
    const found = await withinLimits((deps.lookup ?? defaultLookup)(host), timeoutMs, signal).catch((error: unknown) => {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw error;
        throw new RefusedAddressError('unresolved');
    });
    if (found.length === 0) throw new RefusedAddressError('unresolved');
    // Any private answer refuses the call: the connection may fall back from one address to the next
    if (found.some((entry) => !isAllowed(entry.address))) throw new RefusedAddressError('private');
    const addresses = found.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));
    const secure = url.protocol === 'https:';

    return new Promise<Response>((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError());
            return;
        }
        const left = deadline - Date.now();
        if (left <= 0) {
            reject(timeoutError());
            return;
        }
        const options: https.RequestOptions = {
            method: 'GET',
            hostname: url.hostname,
            port: url.port || (secure ? 443 : 80),
            path: `${url.pathname}${url.search}`,
            // Only the codings decoded below are asked for; any other one that comes anyway is refused
            headers: { 'user-agent': BOT_USER_AGENT, 'accept-encoding': 'gzip, deflate', ...init.headers },
            // A socket of its own: a pooled one opened without this check is never reused
            agent: false,
            // The name is never looked up again: the socket gets the addresses that were checked
            lookup: ((_host: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
                if (lookupOptions && lookupOptions.all) callback(null, addresses);
                else callback(null, addresses[0].address, addresses[0].family);
            }) as never,
        };
        // The certificate is checked against the name, not the address connected to
        if (secure) options.servername = host;
        if (secure && deps.ca) options.ca = deps.ca;
        const request = (secure ? https : http).request(options, (response) => {
            // Anything about this answer that can't be turned into a Response (an odd status line or header, an unknown
            // coding) fails this call, never the bot server
            try {
                const responseHeaders = new Headers();
                for (const [key, value] of Object.entries(response.headers)) {
                    if (Array.isArray(value)) value.forEach((entry) => responseHeaders.append(key, entry));
                    else if (value !== undefined) responseHeaders.set(key, value);
                }
                const status = response.statusCode && response.statusCode >= 200 && response.statusCode <= 599 ? response.statusCode : 502;
                const noBody = [101, 204, 205, 304].includes(status) || (status >= 300 && status < 400);
                // The status text is never passed on: a server can send one that Response refuses
                if (noBody) {
                    // Nothing of a redirect's body is read: its connection is closed now, so an endless body can't keep it busy
                    clearTimeout(timer);
                    response.destroy();
                    resolve(new Response(null, { status, headers: responseHeaders }));
                    return;
                }
                const coding = (response.headers['content-encoding'] ?? '').trim().toLowerCase();
                const decoder = coding === '' || coding === 'identity' ? null : coding === 'gzip' || coding === 'x-gzip' ? 'gzip' : coding === 'deflate' ? 'deflate' : undefined;
                if (decoder === undefined) {
                    // An error answer keeps its status (its body is not read); a file in a coding we can't decode is refused
                    if (status < 200 || status >= 300) {
                        clearTimeout(timer);
                        response.destroy();
                        resolve(new Response(null, { status, headers: responseHeaders }));
                        return;
                    }
                    throw new Error(`[OurAddresses] Unsupported content coding: ${coding.slice(0, 40)}`);
                }
                // The end of the answer, a reader that cancels, or an error stops the clock
                response.on('close', () => clearTimeout(timer));
                // The bytes on the wire are counted as they arrive, before the web stream adapter queues any of them: past the cap
                // (plus a little for a coding's own bytes, when there is one) the connection is closed. Otherwise the adapter could
                // hold unchecked data, and a flood that unpacks to nothing (empty gzip members) would be stopped only by the clock.
                let packed = 0;
                const packedCap = decoder ? maxBytes + PACKED_OVERHEAD_BYTES : maxBytes;
                response.on('data', (chunk: Buffer) => {
                    packed += chunk.length;
                    if (packed > packedCap) response.destroy(tooLarge(maxBytes));
                });
                // Converted only after the counter is in place, so the counter sees each chunk first
                let stream = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
                if (decoder) {
                    // The bytes kept are the real file: decoded here, and the cap below counts the decoded bytes
                    stream = stream.pipeThrough(new DecompressionStream(decoder) as unknown as TransformStream<Uint8Array, Uint8Array>);
                    responseHeaders.delete('content-encoding');
                    responseHeaders.delete('content-length');
                }
                // The size cap is a web stream step, so a reader that cancels while data is still on its way is an ordinary
                // cancel (it reaches the connection and closes it), never an error thrown outside any caller
                let read = 0;
                const body = stream.pipeThrough(
                    new TransformStream<Uint8Array, Uint8Array>({
                        transform(chunk, controller) {
                            read += chunk.byteLength;
                            if (read > maxBytes) {
                                response.destroy();
                                controller.error(tooLarge(maxBytes));
                                return;
                            }
                            controller.enqueue(chunk);
                        },
                        flush() {
                            clearTimeout(timer);
                        },
                    })
                );
                resolve(new Response(body, { status, headers: responseHeaders }));
            } catch (error) {
                clearTimeout(timer);
                response.destroy();
                reject(error);
            }
        });
        const timer = setTimeout(() => request.destroy(timeoutError()), left);
        const onAbort = () => request.destroy(abortError());
        signal?.addEventListener('abort', onAbort, { once: true });
        request.on('error', (error) => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(error);
        });
        request.on('close', () => signal?.removeEventListener('abort', onAbort));
        request.end();
    });
}

/**
 * The whole file at `raw`, read through `pinnedFetch` without following redirects (a redirect is refused, like any
 * answer that is not 2xx). For a caller that sends the bytes on, such as a file a Brick attaches to a chat.
 */
async function pinnedRead(raw: string, init: PinnedFetchInit = {}, deps: PinnedFetchDeps = {}): Promise<{ data: Buffer; contentType: string | null }> {
    const response = await pinnedFetch(raw, init, deps);
    if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        // The status where axios kept it, so callers that read `error.response.status` keep working
        throw Object.assign(new Error(`[OurAddresses] Answer ${response.status}`), { response: { status: response.status } });
    }
    return { data: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') };
}

/** Calls through this object, so a test can stand in for the network. */
export const ourFetch = { read: pinnedRead };
