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

/** Whether `raw` is a file already in our storage: under one of `bases` (exactly), or a link `isStored` knows as ours. */
export function isOurFileAddress(raw: string, bases: Iterable<string | undefined>, isStored: (address: string) => boolean = () => false): boolean {
    if (isStored(raw)) return true;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return false;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    for (const base of bases) {
        if (base && isUnder(url, base)) return true;
    }
    return false;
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

/** A GET to `raw`, connected only to the public addresses its name was checked to have. Redirects come back as they are. */
export async function pinnedFetch(raw: string, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}, deps: PinnedFetchDeps = {}): Promise<Response> {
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
    let found: LookedUp[];
    try {
        found = await (deps.lookup ?? defaultLookup)(host);
    } catch {
        throw new RefusedAddressError('unresolved');
    }
    if (found.length === 0) throw new RefusedAddressError('unresolved');
    // Any private answer refuses the call: the connection may fall back from one address to the next
    if (found.some((entry) => !isAllowed(entry.address))) throw new RefusedAddressError('private');
    const addresses = found.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));
    const secure = url.protocol === 'https:';

    return new Promise<Response>((resolve, reject) => {
        const signal = init.signal;
        if (signal?.aborted) {
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
            return;
        }
        const options: https.RequestOptions = {
            method: 'GET',
            hostname: url.hostname,
            port: url.port || (secure ? 443 : 80),
            path: `${url.pathname}${url.search}`,
            headers: { ...init.headers },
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
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(response.headers)) {
                if (Array.isArray(value)) value.forEach((entry) => responseHeaders.append(key, entry));
                else if (value !== undefined) responseHeaders.set(key, value);
            }
            const status = response.statusCode && response.statusCode >= 200 && response.statusCode <= 599 ? response.statusCode : 502;
            const noBody = [101, 204, 205, 304].includes(status) || (status >= 300 && status < 400);
            if (noBody) response.resume();
            resolve(
                new Response(noBody ? null : (Readable.toWeb(response) as unknown as ReadableStream), {
                    status,
                    statusText: response.statusMessage,
                    headers: responseHeaders,
                })
            );
        });
        const onAbort = () => request.destroy(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        signal?.addEventListener('abort', onAbort, { once: true });
        request.on('error', (error) => {
            signal?.removeEventListener('abort', onAbort);
            reject(error);
        });
        request.on('close', () => signal?.removeEventListener('abort', onAbort));
        request.end();
    });
}
