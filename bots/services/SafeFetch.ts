/**
 * A fetch a Brick makes of a page or a picture on someone's behalf, built so a link cannot be turned against our own network.
 *
 * - `https:` only, no sign-in part in the address, no cookies and no credentials of any member: the request carries nothing
 *   but a generic client name.
 * - The address the connection really goes to is checked when it is made (the lookup that opens the socket, not a lookup done
 *   before), so a name whose answer changes between a check and the fetch cannot get through. Every redirect is followed by
 *   hand, and each hop is checked the same way.
 * - Bounded in time and in bytes (the decoded bytes too: a compressed bomb is stopped at the same cap).
 * - Nothing about the request or the answer is ever logged: the caller gets a reason code.
 */
import { lookup as dnsLookup } from 'dns';
import { isIP } from 'net';
import { request as httpsRequest } from 'https';
import type { LookupAddress } from 'dns';
import { createBrotliDecompress, createGunzip, createInflate } from 'zlib';
import { isPublicAddress } from './PublicAddress';

export type FetchRefusal =
    | 'bad_url'
    | 'not_https'
    | 'private_address'
    | 'dns_failed'
    | 'too_many_redirects'
    | 'bad_redirect'
    | 'refused_url'
    | 'status'
    | 'too_big'
    | 'timeout'
    | 'wrong_type'
    | 'network';

/** What a packed (gzip, deflate, br) body may be over the size limit of what it unpacks to: its own overhead. */
const PACKED_ALLOWANCE_BYTES = 65_536;

export class SafeFetchError extends Error {
    constructor(public readonly reason: FetchRefusal) {
        super(reason);
        this.name = 'SafeFetchError';
    }
}

export interface SafeFetchOptions {
    /** The most bytes of the (decoded) body. More ends the fetch with `too_big`. */
    maxBytes: number;
    /** The whole fetch, redirects included. */
    timeoutMs: number;
    /** Content types that are taken (the part before `;`, lower case). Anything else ends the fetch with `wrong_type`. */
    accept: readonly string[];
    /** The `Accept` header. */
    acceptHeader?: string;
    /** Redirects followed by hand. */
    maxRedirects?: number;
    /** More than `maxBytes` ends the body there instead of refusing it (a page's tags come first). */
    truncate?: boolean;
    /**
     * Asked about every address before it is requested, the first one and each redirect's destination (a hop's address is
     * judged before the request goes out, not after the answer). A `false` ends the fetch with `refused_url`.
     */
    allowUrl?: (url: string) => boolean;
}

export interface SafeFetchResult {
    body: Buffer;
    contentType: string;
    /** The address the last hop was fetched from (after redirects). */
    finalUrl: string;
}

/** Which addresses may be connected to. Tests give a different one; production never does. */
export type AddressRule = (address: string) => boolean;

/** The client name every fetch here carries: nothing about the person or the chat. Also how Sentry's breadcrumb for it is recognised and dropped. */
export const SAFE_FETCH_CLIENT_NAME = 'UniverseBrick/1.0 (link preview)';

export class SafeFetcher {
    /** `ca` is for tests only (a local server with its own certificate); production never gives it. */
    constructor(
        private readonly allowed: AddressRule = isPublicAddress,
        private readonly ca?: string | Buffer
    ) {}

    async fetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
        const deadline = Date.now() + options.timeoutMs;
        let current = url;
        for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop++) {
            if (options.allowUrl && !options.allowUrl(current)) throw new SafeFetchError('refused_url');
            const answer = await this.once(current, options, deadline);
            if (answer.redirect === undefined) return { body: answer.body, contentType: answer.contentType, finalUrl: current };
            let next: string;
            try {
                next = new URL(answer.redirect, current).href;
            } catch {
                throw new SafeFetchError('bad_redirect');
            }
            current = next;
        }
        throw new SafeFetchError('too_many_redirects');
    }

    private once(
        url: string,
        options: SafeFetchOptions,
        deadline: number
    ): Promise<{ redirect?: string; body: Buffer; contentType: string }> {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return Promise.reject(new SafeFetchError('bad_url'));
        }
        if (parsed.protocol !== 'https:') return Promise.reject(new SafeFetchError('not_https'));
        if (parsed.username || parsed.password || !parsed.hostname) return Promise.reject(new SafeFetchError('bad_url'));
        // Node does not call a custom lookup for an address written as numbers (10.0.0.5, [::1]): check it here, before connecting
        const literal = parsed.hostname.replace(/^\[|\]$/g, '');
        if (isIP(literal) !== 0 && !this.allowed(literal)) return Promise.reject(new SafeFetchError('private_address'));
        const left = deadline - Date.now();
        if (left <= 0) return Promise.reject(new SafeFetchError('timeout'));

        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (action: () => void) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                action();
            };
            // The address that is connected to is the one checked: this runs as the socket opens
            const lookup: typeof dnsLookup = ((host: string, opts: unknown, callback: (...args: unknown[]) => void) => {
                dnsLookup(host, { all: true, verbatim: true }, (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
                    if (error || !addresses?.length) return callback(new SafeFetchError('dns_failed'));
                    // Every address the name has must be public, so no answer can mix a public and a private one
                    if (!addresses.every((entry) => this.allowed(entry.address))) return callback(new SafeFetchError('private_address'));
                    const wantsAll = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all;
                    return wantsAll ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
                });
            }) as unknown as typeof dnsLookup;
            const req = httpsRequest(
                {
                    protocol: 'https:',
                    hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
                    port: parsed.port || 443,
                    path: `${parsed.pathname}${parsed.search}`,
                    method: 'GET',
                    lookup,
                    headers: {
                        'User-Agent': SAFE_FETCH_CLIENT_NAME,
                        Accept: options.acceptHeader ?? options.accept.join(', '),
                        'Accept-Encoding': 'gzip, deflate, br',
                    },
                    agent: false,
                    ...(this.ca ? { ca: this.ca } : {}),
                },
                (response) => {
                    // A response that will not be used is closed with its connection, not drained: a host that never ends it
                    // cannot keep the connection (and its file) open. Closing it makes the response itself report an error, which
                    // is ignored after an early refusal (the promise has settled). A connection that breaks while the body is
                    // coming (the decoder would wait for the rest of it) ends the request as a network failure at once.
                    response.on('error', () => {
                        req.destroy();
                        finish(() => reject(new SafeFetchError('network')));
                    });
                    const status = response.statusCode ?? 0;
                    if (status >= 300 && status < 400) {
                        const location = response.headers.location;
                        req.destroy();
                        if (!location) return finish(() => reject(new SafeFetchError('bad_redirect')));
                        return finish(() => resolve({ redirect: location, body: Buffer.alloc(0), contentType: '' }));
                    }
                    if (status < 200 || status >= 300) {
                        req.destroy();
                        return finish(() => reject(new SafeFetchError('status')));
                    }
                    const contentType = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
                    if (!options.accept.includes(contentType)) {
                        req.destroy();
                        return finish(() => reject(new SafeFetchError('wrong_type')));
                    }
                    const declared = Number(response.headers['content-length']);
                    if (Number.isFinite(declared) && declared > options.maxBytes && !response.headers['content-encoding'] && !options.truncate) {
                        req.destroy();
                        return finish(() => reject(new SafeFetchError('too_big')));
                    }
                    const encoding = String(response.headers['content-encoding'] ?? 'identity').toLowerCase();
                    const decoder =
                        encoding === 'gzip' || encoding === 'x-gzip'
                            ? createGunzip()
                            : encoding === 'deflate'
                              ? createInflate()
                              : encoding === 'br'
                                ? createBrotliDecompress()
                                : encoding === 'identity'
                                  ? undefined
                                  : null;
                    if (decoder === null) {
                        req.destroy();
                        return finish(() => reject(new SafeFetchError('wrong_type')));
                    }
                    const source = decoder ? response.pipe(decoder) : response;
                    const chunks: Buffer[] = [];
                    let total = 0;
                    if (decoder) {
                        // What is read from the connection is counted too: data that unpacks to little or nothing could otherwise be
                        // sent until the time ran out. Packed data is never much bigger than what it unpacks to.
                        let packed = 0;
                        response.on('data', (chunk: Buffer) => {
                            packed += chunk.length;
                            if (packed <= options.maxBytes + PACKED_ALLOWANCE_BYTES) return;
                            finish(() =>
                                options.truncate
                                    ? resolve({ body: Buffer.concat(chunks), contentType })
                                    : reject(new SafeFetchError('too_big'))
                            );
                            req.destroy();
                        });
                    }
                    source.on('data', (chunk: Buffer) => {
                        total += chunk.length;
                        if (total > options.maxBytes) {
                            if (options.truncate) {
                                chunks.push(chunk.subarray(0, chunk.length - (total - options.maxBytes)));
                                finish(() => resolve({ body: Buffer.concat(chunks), contentType }));
                            } else {
                                finish(() => reject(new SafeFetchError('too_big')));
                            }
                            req.destroy();
                            return;
                        }
                        chunks.push(chunk);
                    });
                    source.on('end', () => finish(() => resolve({ body: Buffer.concat(chunks), contentType })));
                    source.on('error', () => {
                        // A body that does not decode: the pipe lets go of the response but does not close it
                        req.destroy();
                        finish(() => reject(new SafeFetchError('network')));
                    });
                }
            );
            const timer = setTimeout(() => {
                finish(() => reject(new SafeFetchError('timeout')));
                req.destroy();
            }, left);
            req.on('error', (error: Error) =>
                finish(() => reject(error instanceof SafeFetchError ? error : error.name === 'SafeFetchError' ? error : new SafeFetchError('network')))
            );
            req.end();
        });
    }
}
