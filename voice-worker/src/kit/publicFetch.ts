// The only way the worker calls an address a person typed (game #1874): their own speech server, reached through an https
// address such as a cloudflared tunnel. It is the worker's copy of the bot server's guard for own-computer chat keys
// (bots/ai/ownComputerFetch.ts) and of Orbit's (lib/ai-key-fetch.ts); Orbit checks the address when the key is added, and
// this runs before EVERY call, so a name that later points inside a network is never reached.
//
// - https only, with a name: never a bare IP, never `localhost`, no user name or password in the address.
// - The name is looked up first. If ANY address it gives is private, loopback, link-local, carrier-grade, multicast,
//   reserved or documentation space (home and office networks, this worker's own network, cloud metadata), the call is refused.
// - The connection then goes to the address that was checked, never to a second lookup, so the name can't switch to a
//   private address between the check and the call.
// - Only the speech paths. No redirect is followed. A short wait to connect, a size cap on the answer.
//
// It returns a standard `Response`, so it drops in where `fetch` was used.
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { Readable, Transform } from 'node:stream';
import type { TLSSocket } from 'node:tls';

const blocked = new BlockList();
for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
    blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
    // ::/96 takes in ::, ::1 and the old IPv4-compatible form (::127.0.0.1); ::ffff:0:0:0/96 (IPv4-translated) and
    // 64:ff9b:1::/48 (a network's own NAT64) reach IPv4 addresses inside a network too, like 64:ff9b::/96
    ['::', 96], ['::ffff:0:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
    ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) {
    blocked.addSubnet(network, prefix, 'ipv6');
}

/** Whether this worker may connect to this address at all. IPv4-mapped IPv6 addresses are checked as their IPv4. */
export function isPublicAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 0) return false;
    return !blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export type AddressProblem = 'not-https' | 'not-a-name' | 'credentials' | 'private' | 'unresolved' | 'path';

export class AddressError extends Error {
    constructor(public readonly problem: AddressProblem) {
        super(`Own address refused: ${problem}`);
        this.name = 'AddressError';
    }
}

/** The paths a speech server may be asked for: what a bot hears with and speaks with. Nothing else on it is called. */
const ALLOWED_PATHS = new Set(['/v1/audio/transcriptions', '/v1/audio/speech', '/audio/transcriptions', '/audio/speech']);
/** The largest answer read from a speech server: a long spoken reply is well under this. */
export const MAX_RESPONSE_BYTES = 30_000_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** What Response accepts as a reason phrase. */
const REASON_PHRASE = /^[\t\x20-\x7e\x80-\xff]*$/;

/** Everything about the address that can be checked without a lookup; throws an AddressError. */
export function parsePublicHttpsUrl(raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw.trim());
    } catch {
        throw new AddressError('not-https');
    }
    if (url.protocol !== 'https:') throw new AddressError('not-https');
    if (url.username || url.password) throw new AddressError('credentials');
    const host = url.hostname.toLowerCase();
    // A name has a dot and a letter somewhere: not an IP in any spelling (1.2.3.4, [::1], 0x7f.1, 2130706433).
    if (isIP(host.replace(/^\[|\]$/g, '')) !== 0 || !host.includes('.') || !/[a-z]/.test(host) || host === 'localhost' || host.endsWith('.localhost')) {
        throw new AddressError('not-a-name');
    }
    if (!ALLOWED_PATHS.has(url.pathname.replace(/\/+$/, ''))) throw new AddressError('path');
    return url;
}

interface Checked {
    url: URL;
    /** Every address the name resolved to, all of them checked: the connection may fall back from one to the next */
    addresses: { address: string; family: 4 | 6 }[];
}

async function checkAddress(raw: string): Promise<Checked> {
    const url = parsePublicHttpsUrl(raw);
    let addresses: { address: string; family: number }[];
    try {
        addresses = await lookup(url.hostname, { all: true, verbatim: true });
    } catch {
        throw new AddressError('unresolved');
    }
    if (addresses.length === 0) throw new AddressError('unresolved');
    if (addresses.some((entry) => !isPublicAddress(entry.address))) throw new AddressError('private');
    return { url, addresses: addresses.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 })) };
}

/** Passes the answer through and fails it if it grows past the cap. */
function capped(limit: number): Transform {
    let size = 0;
    return new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            size += chunk.length;
            if (size > limit) callback(new Error('Answer too large'));
            else callback(null, chunk);
        },
    });
}

/** The bytes and the content type of a body: text, bytes, or a form (a recording sent with its settings). */
async function bodyOf(body: RequestInit['body'], headers: Record<string, string>): Promise<Buffer | undefined> {
    if (body === undefined || body === null) return undefined;
    if (typeof body === 'string') return Buffer.from(body);
    if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    if (body instanceof FormData) {
        // A form is written the way fetch writes it, with the boundary in the content type
        const written = new Response(body);
        headers['content-type'] = written.headers.get('content-type') ?? 'multipart/form-data';
        return Buffer.from(await written.arrayBuffer());
    }
    throw new Error('Speech calls only send text, bytes or a form');
}

/** `fetch` for an address a person typed: checked first, connected to as checked, redirects handed back, never followed. */
export async function publicFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const checked = await checkAddress(String(input));
    const { url, addresses } = checked;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
    });
    const body = await bodyOf(init.body, headers);
    if (body !== undefined) headers['content-length'] = String(body.length);

    return new Promise<Response>((resolve, reject) => {
        const signal = init.signal ?? undefined;
        if (signal?.aborted) {
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
            return;
        }
        const request = https.request(
            {
                method: init.method ?? 'GET',
                hostname: url.hostname,
                servername: url.hostname,
                port: url.port || 443,
                path: `${url.pathname}${url.search}`,
                headers,
                // A socket of its own: a pooled one that another caller opened without this guard is never reused
                agent: false,
                // The name is never looked up again: the socket gets the addresses that were checked, and can fall back between them.
                lookup: ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
                    if (options && options.all) callback(null, addresses);
                    else callback(null, addresses[0].address, addresses[0].family);
                }) as never,
            },
            (response) => {
                clearTimeout(connectTimer);
                const stream = response.pipe(capped(MAX_RESPONSE_BYTES));
                response.on('error', (error) => stream.destroy(error));
                // A reader that cancels, or an answer past the cap, ends the stream: close the connection too
                stream.on('close', () => response.destroy());
                try {
                    const noBody = [101, 204, 205, 304].includes(response.statusCode ?? 0);
                    const responseHeaders = new Headers();
                    for (const [key, value] of Object.entries(response.headers)) {
                        if (Array.isArray(value)) value.forEach((entry) => responseHeaders.append(key, entry));
                        else if (value !== undefined) responseHeaders.set(key, value);
                    }
                    // A reason phrase a server made up can hold what Response refuses: it is only text, so it is dropped rather than thrown
                    const statusText = response.statusMessage && REASON_PHRASE.test(response.statusMessage) ? response.statusMessage : '';
                    resolve(
                        new Response(noBody ? null : (Readable.toWeb(stream) as unknown as ReadableStream), {
                            // Response throws on anything outside 200-599, which an odd server can send
                            status: response.statusCode && response.statusCode >= 200 && response.statusCode <= 599 ? response.statusCode : 502,
                            statusText,
                            headers: responseHeaders,
                        })
                    );
                } catch (error) {
                    // This runs outside the promise's own body: a throw here would be an uncaught error that ends the worker
                    stream.destroy();
                    reject(error);
                }
            }
        );
        const connectTimer = setTimeout(() => request.destroy(new Error('Timed out connecting')), CONNECT_TIMEOUT_MS);
        // The limit is for getting connected, not for a slow model to start answering: stop it once the handshake is done
        request.on('socket', (socket) => {
            const tls = socket as TLSSocket;
            if (!tls.connecting && tls.getProtocol?.()) clearTimeout(connectTimer);
            else socket.once('secureConnect', () => clearTimeout(connectTimer));
        });
        const onAbort = () => request.destroy(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        signal?.addEventListener('abort', onAbort, { once: true });
        request.on('error', (error) => {
            clearTimeout(connectTimer);
            signal?.removeEventListener('abort', onAbort);
            reject(error);
        });
        request.on('close', () => signal?.removeEventListener('abort', onAbort));
        if (body !== undefined) request.write(body);
        request.end();
    });
}
