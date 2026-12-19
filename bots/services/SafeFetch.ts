/**
 * A fetch a Brick makes of a page or a picture on someone's behalf, built so a link cannot be turned against our own network.
 *
 * - `https:` only, no sign-in part in the address, no cookies and no credentials of any member: the request carries nothing
 *   but a generic client name.
 * - The address the connection really goes to is the one that was checked: the name is looked up once, by the one shared
 *   `pinnedFetch` of `OurAddresses.ts` (the same rulebook as every other address check of the bot server), and the connection
 *   goes to exactly those addresses, so a name whose answer changes between a check and the fetch cannot get through. Every
 *   redirect is followed by hand, and each hop is checked the same way.
 * - Bounded in time and in bytes (the decoded bytes too: a compressed bomb is stopped at the same cap).
 * - Nothing about the request or the answer is ever logged: the caller gets a reason code.
 */
import { isIP } from 'net';
import { Readable } from 'stream';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { isPublicAddress } from './PublicAddress';
import { RefusedAddressError, pinnedFetch } from './OurAddresses';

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
    | 'busy'
    | 'network';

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
    /** Ends the fetch with `timeout` when it is aborted (the caller's whole budget is spent): the connection is closed, not drained. */
    signal?: AbortSignal;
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

/** Room the transport leaves above a cut-at-the-limit read, so the read's own cut comes first and the transport's cap only ever stops what is not ours. */
const TRUNCATE_ROOM_BYTES = 64 * 1024;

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
            if (options.signal?.aborted) throw new SafeFetchError('timeout');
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

    private async once(
        url: string,
        options: SafeFetchOptions,
        deadline: number
    ): Promise<{ redirect?: string; body: Buffer; contentType: string }> {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            throw new SafeFetchError('bad_url');
        }
        if (parsed.protocol !== 'https:') throw new SafeFetchError('not_https');
        if (parsed.username || parsed.password || !parsed.hostname) throw new SafeFetchError('bad_url');
        // An address written as numbers (10.0.0.5, [::1]) is checked here too, before anything connects
        const literal = parsed.hostname.replace(/^\[|\]$/g, '');
        if (isIP(literal) !== 0 && !this.allowed(literal)) throw new SafeFetchError('private_address');
        const left = deadline - Date.now();
        if (left <= 0) throw new SafeFetchError('timeout');

        // One controller ends the whole hop: its time running out, or an answer that is refused early (the connection is closed, not drained)
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), left);
        let timedOut = false;
        stop.signal.addEventListener('abort', () => (timedOut = true), { once: true });
        // The caller's own budget ending closes this hop the same way as its time running out
        const onCallerStop = () => stop.abort();
        options.signal?.addEventListener('abort', onCallerStop, { once: true });
        const refuse = (reason: FetchRefusal): SafeFetchError => {
            // A refusal made on our side closes the connection; it is not a time-out
            timedOut = false;
            clearTimeout(timer);
            stop.abort();
            return new SafeFetchError(reason);
        };
        try {
            // A caller that stopped while the address was being checked (allowUrl) is not told again by the listener above: ask here, before anything connects
            if (options.signal?.aborted) throw refuse('timeout');
            let response: Response;
            try {
                response = await pinnedFetch(
                    parsed.href,
                    {
                        signal: stop.signal,
                        // The call's own allowance reaches the transport, which counts the bytes on the wire against it (plus room for a coding's own bytes):
                        // packed data that unpacks to nothing is stopped there. A page that is cut at its limit (truncate) gets room to be cut here first
                        maxBytes: options.truncate ? options.maxBytes + TRUNCATE_ROOM_BYTES : options.maxBytes,
                        headers: {
                            'User-Agent': SAFE_FETCH_CLIENT_NAME,
                            Accept: options.acceptHeader ?? options.accept.join(', '),
                        },
                    },
                    { isAllowed: this.allowed, ...(this.ca ? { ca: this.ca } : {}) }
                );
            } catch (error) {
                if (error instanceof RefusedAddressError) {
                    throw refuse(
                        error.problem === 'private' ? 'private_address' : error.problem === 'unresolved' ? 'dns_failed' : error.problem === 'scheme' ? 'not_https' : 'bad_url'
                    );
                }
                // A coding the shared fetch does not unpack: this answer is not what was asked for
                if (error instanceof Error && error.message.includes('Unsupported content coding')) throw refuse('wrong_type');
                throw refuse(timedOut ? 'timeout' : 'network');
            }
            const status = response.status;
            if (status >= 300 && status < 400) {
                const location = response.headers.get('location');
                if (!location) throw refuse('bad_redirect');
                // The connection is closed, not drained: a host that never ends its redirect answer cannot keep it open
                clearTimeout(timer);
                stop.abort();
                return { redirect: location, body: Buffer.alloc(0), contentType: '' };
            }
            if (status < 200 || status >= 300) throw refuse('status');
            const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
            if (!options.accept.includes(contentType)) throw refuse('wrong_type');
            const declared = Number(response.headers.get('content-length'));
            if (Number.isFinite(declared) && declared > options.maxBytes && !options.truncate) {
                throw refuse('too_big');
            }
            if (!response.body) return { body: Buffer.alloc(0), contentType };
            const wire = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
            return await new Promise((resolve, reject) => {
                const chunks: Buffer[] = [];
                let total = 0;
                let settled = false;
                const finish = (action: () => void) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    action();
                };
                const end = (result: { body: Buffer; contentType: string }) => {
                    finish(() => resolve(result));
                    stop.abort();
                    // No more chunks are read for an answer that is already given (a body that unpacks huge keeps coming otherwise)
                    wire.destroy();
                };
                const fail = (reason: FetchRefusal) => {
                    finish(() => reject(new SafeFetchError(reason)));
                    stop.abort();
                    wire.destroy();
                };
                // The time running out, or the connection breaking while the body is coming (a decoder would wait for the rest of it)
                wire.on('error', (error: unknown) => fail(timedOut ? 'timeout' : (error as { code?: string })?.code === 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' ? 'too_big' : 'network'));
                stop.signal.addEventListener('abort', () => fail(timedOut ? 'timeout' : 'network'), { once: true });
                // The shared fetch has already unpacked gzip and deflate and counts the unpacked bytes
                const source: NodeJS.ReadableStream = wire;
                source.on('data', (chunk: Buffer) => {
                    // Settled (the cap was reached in truncate mode, or the body failed): chunks already on their way are not kept or joined
                    if (settled) return;
                    total += chunk.length;
                    if (total > options.maxBytes) {
                        if (options.truncate) {
                            chunks.push(chunk.subarray(0, chunk.length - (total - options.maxBytes)));
                            end({ body: Buffer.concat(chunks), contentType });
                        } else {
                            fail('too_big');
                        }
                        return;
                    }
                    chunks.push(chunk);
                });
                source.on('end', () => end({ body: Buffer.concat(chunks), contentType }));
                // A body that does not decode: the pipe lets go of the response but does not close it
                source.on('error', () => fail('network'));
            });
        } finally {
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', onCallerStop);
        }
    }
}
