/**
 * The one address rulebook (agreed rules v4, D10): a file counts as ours only by its parsed address, and a fetch
 * connects only to the addresses its name was checked to have.
 */
import http from 'http';
import net from 'net';
import zlib from 'zlib';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BOT_USER_AGENT, isOurFileAddress, ourFetch, ourFileAddress, pinnedFetch, RefusedAddressError, uploaderBaseOf } from '../services/OurAddresses';
import { isPublicAddress } from '../ai/ownComputerFetch';
import { BotClient } from '../client/BotClient';

const UPLOADER = 'https://example.com/uploader';

describe('isOurFileAddress', () => {
    it('trusts a file under our uploader address, and the exact links we stored', () => {
        expect(isOurFileAddress(`${UPLOADER}/upload-file/7f3a.png`, [UPLOADER])).toBe(true);
        expect(isOurFileAddress(`${UPLOADER}/chat-file/bucket/7f3a`, [UPLOADER])).toBe(true);
        expect(isOurFileAddress('http://uploader.internal/upload-file/a.png', ['http://uploader.internal'])).toBe(true);
        expect(isOurFileAddress('https://cdn.example.net/x.mp3', [UPLOADER], (one) => one === 'https://cdn.example.net/x.mp3')).toBe(true);
    });

    it('never trusts an outside address that only contains our path', () => {
        expect(isOurFileAddress('https://evil.example/upload-file/x.png', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://evil.example/a?next=/upload-file/x.png', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://evil.example/#/upload-file/x', [UPLOADER])).toBe(false);
    });

    it('refuses look-alike hosts and prefixes that are only text matches', () => {
        // Starts with our address as text, but the host is another one
        expect(isOurFileAddress('https://example.com.evil.example/uploader/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://example.com/uploader-evil/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://example.com/uploaderx', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('http://uploader.internal.evil.example/upload-file/x', ['http://uploader.internal'])).toBe(false);
    });

    it('refuses user names, other ports, other schemes, and paths that climb out', () => {
        expect(isOurFileAddress('https://example.com@evil.example/uploader/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://user:pw@example.com/uploader/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://example.com:8443/uploader/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('http://example.com/uploader/upload-file/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://example.com/uploader/../elsewhere/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('https://example.com/uploader/%2e%2e/elsewhere/x', [UPLOADER])).toBe(false);
        expect(isOurFileAddress('ftp://example.com/uploader/upload-file/x', ['ftp://example.com/uploader'])).toBe(false);
        expect(isOurFileAddress('https://example.com/uploader/', [UPLOADER])).toBe(false);
    });

    it('proves nothing from a relative uploader address or one with no value', () => {
        expect(isOurFileAddress('https://example.com/uploader/upload-file/x', ['/uploader', undefined, ''])).toBe(false);
        expect(isOurFileAddress('not a url', [UPLOADER])).toBe(false);
    });

    it('gives back the address as the parser wrote it, never the raw text another parser could read differently', () => {
        // A WHATWG parser reads the backslashes as slashes (host example.com); a strict RFC 3986 parser would read host evil.com
        expect(ourFileAddress('https://example.com\\uploader\\x@evil.com/', [UPLOADER])).toBe('https://example.com/uploader/x@evil.com/');
        expect(ourFileAddress('https://example.com:443/uploader/upload-file/x', [UPLOADER])).toBe('https://example.com/uploader/upload-file/x');
        // A stored link goes back exactly as stored
        expect(ourFileAddress('https://cdn.example.net/A%20b.mp3', [UPLOADER], (one) => one === 'https://cdn.example.net/A%20b.mp3')).toBe('https://cdn.example.net/A%20b.mp3');
        expect(ourFileAddress('https://evil.example/upload-file/x', [UPLOADER])).toBeNull();
    });

    it('treats the default port as the same address', () => {
        expect(isOurFileAddress('https://example.com:443/uploader/upload-file/x', [UPLOADER])).toBe(true);
    });
});

describe('uploaderBaseOf', () => {
    it("reads the uploader's own base from a file link it gave back", () => {
        expect(uploaderBaseOf('https://example.com/uploader/upload-file/7f3a.png')).toBe('https://example.com/uploader');
        expect(uploaderBaseOf('http://uploader.internal/upload-file/7f3a')).toBe('http://uploader.internal');
    });

    it('learns nothing from a bucket link or another shape', () => {
        expect(uploaderBaseOf('https://bucket.example.net/7f3a.png')).toBeNull();
        expect(uploaderBaseOf('https://example.com/uploader/upload-file/a/b')).toBeNull();
        expect(uploaderBaseOf('https://u:p@example.com/upload-file/a')).toBeNull();
        expect(uploaderBaseOf('nope')).toBeNull();
    });
});

describe('pinnedFetch', () => {
    let server: http.Server;
    let port = 0;
    const seenHosts: string[] = [];

    beforeAll(async () => {
        server = http.createServer((request, response) => {
            seenHosts.push(request.headers.host ?? '');
            if (request.url === '/redirect') {
                response.writeHead(302, { location: 'http://inside.example.test/secret' });
                response.end();
                return;
            }
            response.writeHead(200, { 'content-type': 'image/png' });
            response.end('picture');
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
    }));

    // In these tests 127.0.0.1 stands for a public address; everything else is private
    const allowLocal = (address: string) => address === '127.0.0.1';

    it('connects to the checked address, looks the name up only once, and keeps the name for the server', async () => {
        const lookup = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
        const response = await pinnedFetch(`http://files.example.test:${port}/a.png`, {}, { lookup, isAllowed: allowLocal });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('picture');
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(seenHosts.at(-1)).toBe(`files.example.test:${port}`);
    });

    it('refuses a name with any private answer, before connecting', async () => {
        const before = seenHosts.length;
        const lookup = vi.fn(async () => [
            { address: '127.0.0.1', family: 4 },
            { address: '10.0.0.5', family: 4 },
        ]);
        await expect(pinnedFetch(`http://mixed.example.test:${port}/a.png`, {}, { lookup, isAllowed: allowLocal })).rejects.toBeInstanceOf(RefusedAddressError);
        expect(seenHosts.length).toBe(before);
    });

    it('refuses a name that does not resolve, user names in the address, and other schemes', async () => {
        await expect(pinnedFetch('http://gone.example.test/a.png', {}, { lookup: async () => { throw new Error('ENOTFOUND'); } })).rejects.toMatchObject({ problem: 'unresolved' });
        await expect(pinnedFetch('http://u:p@files.example.test/a.png')).rejects.toMatchObject({ problem: 'credentials' });
        await expect(pinnedFetch('file:///etc/passwd')).rejects.toMatchObject({ problem: 'scheme' });
    });

    it('refuses a bare private address with the real check', async () => {
        await expect(pinnedFetch(`http://127.0.0.1:${port}/a.png`)).rejects.toMatchObject({ problem: 'private' });
        await expect(pinnedFetch('http://[::1]/a.png')).rejects.toMatchObject({ problem: 'private' });
        await expect(pinnedFetch('http://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ problem: 'private' });
    });

    it('hands a redirect back without following it', async () => {
        const lookup = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
        const response = await pinnedFetch(`http://files.example.test:${port}/redirect`, {}, { lookup, isAllowed: allowLocal });
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('http://inside.example.test/secret');
        expect(lookup).toHaveBeenCalledTimes(1);
    });
});

describe('pinnedFetch limits (Opus read of #2233)', () => {
    let server: http.Server;
    let port = 0;
    let endlessSent = 0;
    let endlessClosed = false;
    let largeClosed = false;
    beforeAll(async () => {
        server = http.createServer((request, response) => {
            if (request.url === '/endless-redirect') {
                response.writeHead(302, { location: 'http://files.example.test/next' });
                const chunk = Buffer.alloc(64 * 1024, 120);
                const pump = () => {
                    while (!response.destroyed && response.write(chunk)) endlessSent += chunk.length;
                    if (!response.destroyed) response.once('drain', pump);
                };
                response.on('close', () => { endlessClosed = true; });
                pump();
            } else if (request.url === '/silent') {
                // never answers
            } else if (request.url === '/big') {
                response.writeHead(200);
                response.end(Buffer.alloc(4096, 1));
            } else if (request.url === '/missing') {
                response.writeHead(404);
                response.end('no');
            } else if (request.url === '/gzip') {
                response.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'image/png' });
                response.end(zlib.gzipSync(Buffer.from('real picture bytes')));
            } else if (request.url === '/deflate') {
                response.writeHead(200, { 'content-encoding': 'deflate' });
                response.end(zlib.deflateSync(Buffer.from('real picture bytes')));
            } else if (request.url === '/br') {
                response.writeHead(200, { 'content-encoding': 'br' });
                response.end(zlib.brotliCompressSync(Buffer.from('real picture bytes')));
            } else if (request.url === '/broken-gzip') {
                response.writeHead(200, { 'content-encoding': 'gzip' });
                response.end(Buffer.from('this is not gzip at all, not even close'));
            } else if (request.url === '/empty-members') {
                // About 100 KB on the wire that unpacks to nothing: many empty gzip members one after another
                const empty = zlib.gzipSync(Buffer.alloc(0));
                response.writeHead(200, { 'content-encoding': 'gzip' });
                response.end(Buffer.concat(Array.from({ length: Math.ceil((100 * 1024) / empty.length) }, () => empty)));
            } else if (request.url === '/gzip-bomb') {
                response.writeHead(200, { 'content-encoding': 'gzip' });
                response.end(zlib.gzipSync(Buffer.alloc(5 * 1024 * 1024, 0)));
            } else if (request.url === '/forbidden-br') {
                response.writeHead(403, { 'content-encoding': 'br' });
                response.end(zlib.brotliCompressSync(Buffer.from('no entry')));
            } else if (request.url === '/large-tracked') {
                response.on('close', () => { largeClosed = true; });
                response.writeHead(200);
                response.end(Buffer.alloc(200 * 1024, 7));
            } else if (request.url === '/large') {
                response.writeHead(200);
                response.end(Buffer.alloc(200 * 1024, 7));
            } else if (request.url === '/missing-large') {
                response.writeHead(404);
                response.end(Buffer.alloc(200 * 1024, 7));
            } else {
                response.writeHead(200);
                response.end(request.headers['user-agent'] ?? '');
            }
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
    }));
    const deps = { lookup: async () => [{ address: '127.0.0.1', family: 4 }], isAllowed: (address: string) => address === '127.0.0.1' };
    const at = (path: string) => `http://files.example.test:${port}${path}`;

    it('closes the connection of a redirect with an endless body at once, reading none of it', async () => {
        const response = await pinnedFetch(at('/endless-redirect'), {}, deps);
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('http://files.example.test/next');
        await new Promise((done) => setTimeout(done, 300));
        expect(endlessClosed).toBe(true);
        // Only what fits in the socket buffers before the close, not gigabytes
        expect(endlessSent).toBeLessThan(16 * 1024 * 1024);
    });

    it('gives up on a server that never answers, by its own clock', async () => {
        const started = Date.now();
        await expect(pinnedFetch(at('/silent'), { timeoutMs: 200 }, deps)).rejects.toMatchObject({ name: 'TimeoutError' });
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('fails an answer past its size cap, with the code callers already treat as final', async () => {
        const response = await pinnedFetch(at('/big'), { maxBytes: 1000 }, deps);
        await expect(response.arrayBuffer()).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
    });

    /** Fails the test if anything throws outside a caller while `run` and a short wait after it go on (Opus delta of #2233: such a throw shuts the bot server down). */
    async function withoutStrayErrors(run: () => Promise<void>) {
        const stray: unknown[] = [];
        const onStray = (error: unknown) => stray.push(error);
        process.on('uncaughtException', onStray);
        process.on('unhandledRejection', onStray);
        try {
            await run();
            await new Promise((done) => setTimeout(done, 300));
        } finally {
            process.off('uncaughtException', onStray);
            process.off('unhandledRejection', onStray);
        }
        expect(stray).toEqual([]);
    }

    it('lets a reader cancel while data is still on its way, with nothing thrown outside the caller', async () => {
        await withoutStrayErrors(async () => {
            const response = await pinnedFetch(at('/large'), {}, deps);
            const reader = response.body!.getReader();
            await reader.read();
            await reader.cancel();
        });
        await withoutStrayErrors(async () => {
            const response = await pinnedFetch(at('/large'), {}, deps);
            await response.body!.cancel();
        });
    });

    it('reads an error answer that has a body without bringing anything down', async () => {
        await withoutStrayErrors(async () => {
            await expect(ourFetch.read(at('/missing'), {}, deps)).rejects.toMatchObject({ response: { status: 404 } });
            await expect(ourFetch.read(at('/missing-large'), {}, deps)).rejects.toMatchObject({ response: { status: 404 } });
            await expect(ourFetch.read(at('/large'), { maxBytes: 1000 }, deps)).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
        });
    });

    it('stores the real file of a compressed answer, counts the cap on the decoded bytes, and refuses codings it cannot decode', async () => {
        await withoutStrayErrors(async () => {
            const gz = await pinnedFetch(at('/gzip'), {}, deps);
            expect(gz.headers.get('content-encoding')).toBeNull();
            expect(Buffer.from(await gz.arrayBuffer()).toString()).toBe('real picture bytes');
            await expect(ourFetch.read(at('/deflate'), {}, deps)).resolves.toMatchObject({ data: Buffer.from('real picture bytes') });
            await expect(pinnedFetch(at('/br'), {}, deps)).rejects.toThrow(/Unsupported content coding/);
            await expect(ourFetch.read(at('/broken-gzip'), {}, deps)).rejects.toBeTruthy();
            // Lots on the wire, nothing decoded: refused by size (the packed cap is the cap plus 64 KB), not left to the clock
            const started = Date.now();
            await expect(ourFetch.read(at('/empty-members'), { maxBytes: 1000, timeoutMs: 20_000 }, deps)).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
            expect(Date.now() - started).toBeLessThan(5000);
            // Small on the wire, 5 MB decoded: the cap sees the 5 MB
            await expect(ourFetch.read(at('/gzip-bomb'), { maxBytes: 1024 * 1024 }, deps)).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
        });
    });

    it('keeps the lookup inside the deadline and the cancel, and opens nothing for a late answer', async () => {
        let connected = 0;
        const counting = http.createServer((_request, response) => {
            connected += 1;
            response.end('x');
        });
        await new Promise<void>((done) => counting.listen(0, '127.0.0.1', done));
        const countingPort = (counting.address() as AddressInfo).port;
        const slow = { ...deps, lookup: () => new Promise<{ address: string; family: number }[]>((done) => setTimeout(() => done([{ address: '127.0.0.1', family: 4 }]), 400)) };
        try {
            const started = Date.now();
            await expect(pinnedFetch(`http://slow.example.test:${countingPort}/`, { timeoutMs: 50 }, slow)).rejects.toMatchObject({ name: 'TimeoutError' });
            expect(Date.now() - started).toBeLessThan(300);
            // A cancel settles the call while the lookup is still pending; releasing the lookup afterwards opens nothing
            let release: (found: { address: string; family: number }[]) => void = () => undefined;
            let released = false;
            const held = { ...deps, lookup: () => new Promise<{ address: string; family: number }[]>((done) => { release = done; }) };
            const controller = new AbortController();
            const call = pinnedFetch(`http://held.example.test:${countingPort}/`, { signal: controller.signal }, held);
            setTimeout(() => controller.abort(), 20);
            await expect(call.catch((error: Error) => { expect(released).toBe(false); throw error; })).rejects.toMatchObject({ name: 'AbortError' });
            released = true;
            release([{ address: '127.0.0.1', family: 4 }]);
            // The late lookups answer now; none may connect
            await new Promise((done) => setTimeout(done, 600));
            expect(connected).toBe(0);
        } finally {
            counting.close();
        }
    });

    it('looks nothing up for a call cancelled before it starts, and leaves no failure unhandled', async () => {
        await withoutStrayErrors(async () => {
            const lookup = vi.fn(() => Promise.reject(new Error('ENOTFOUND')));
            const controller = new AbortController();
            controller.abort();
            await expect(pinnedFetch('http://never.example.test/', { signal: controller.signal }, { ...deps, lookup })).rejects.toMatchObject({ name: 'AbortError' });
            expect(lookup).not.toHaveBeenCalled();
        });
    });

    it('keeps the status of an error answer in a coding it cannot decode', async () => {
        await withoutStrayErrors(async () => {
            const answer = await pinnedFetch(at('/forbidden-br'), {}, deps);
            expect(answer.status).toBe(403);
            await expect(ourFetch.read(at('/forbidden-br'), {}, deps)).rejects.toMatchObject({ response: { status: 403 } });
        });
    });

    it('counts the bytes on the wire before anything is queued: past the cap the connection closes even with no reader', async () => {
        await withoutStrayErrors(async () => {
            const response = await pinnedFetch(at('/large-tracked'), { maxBytes: 1000 }, deps);
            // Nobody reads the body; the counter on the connection itself still stops it
            await new Promise((done) => setTimeout(done, 300));
            expect(largeClosed).toBe(true);
            await expect(response.arrayBuffer()).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
        });
    });

    it('fails the call, not the bot server, when an answer cannot be turned into a Response', async () => {
        // A raw server, since Node's own refuses to write this status line: a control character in the reason phrase
        const raw = net.createServer((socket) => {
            socket.once('data', () => socket.end('HTTP/1.1 200 A\x01B\r\nContent-Length: 2\r\n\r\nok'));
        });
        await new Promise<void>((done) => raw.listen(0, '127.0.0.1', done));
        const rawPort = (raw.address() as AddressInfo).port;
        try {
            await withoutStrayErrors(async () => {
                // Either the answer is read without its odd status text, or the call fails: never a throw outside it
                const outcome = await ourFetch.read(`http://odd.example.test:${rawPort}/`, {}, deps).then(
                    (read) => read.data.toString(),
                    () => 'refused'
                );
                expect(['ok', 'refused']).toContain(outcome);
            });
        } finally {
            raw.close();
        }
    });

    it('sends the same bot name as page reads, so sites that refuse a nameless request still answer', async () => {
        const response = await pinnedFetch(at('/ua'), {}, deps);
        expect(await response.text()).toBe(BOT_USER_AGENT);
    });

    it('ourFetch.read refuses a redirect and an error answer, keeping the status where callers read it', async () => {
        await expect(ourFetch.read(at('/endless-redirect'), {}, deps)).rejects.toMatchObject({ response: { status: 302 } });
        await expect(ourFetch.read(at('/missing'), {}, deps)).rejects.toMatchObject({ response: { status: 404 } });
        await expect(ourFetch.read(at('/big'), { maxBytes: 1000 }, deps)).rejects.toMatchObject({ code: 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED' });
        await expect(ourFetch.read(at('/ua'), {}, deps)).resolves.toMatchObject({ data: Buffer.from(BOT_USER_AGENT) });
        // With the real check, a private address is refused before any connection
        await expect(ourFetch.read(`http://127.0.0.1:${port}/ua`)).rejects.toMatchObject({ problem: 'private' });
    });
});

describe('the public-address check (Opus read of #2233)', () => {
    it('refuses the old IPv4-compatible, IPv4-translated and local NAT64 spellings of private addresses', () => {
        expect(isPublicAddress('::10.0.0.1')).toBe(false);
        expect(isPublicAddress('::127.0.0.1')).toBe(false);
        expect(isPublicAddress('::ffff:0:10.0.0.1')).toBe(false);
        expect(isPublicAddress('::ffff:0:a9fe:a9fe')).toBe(false);
        expect(isPublicAddress('64:ff9b:1::a00:1')).toBe(false);
        expect(isPublicAddress('::ffff:10.0.0.1')).toBe(false);
    });

    it('still allows public addresses', () => {
        expect(isPublicAddress('8.8.8.8')).toBe(true);
        expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    });
});

describe('BotClient uploads: only our own files skip the copy', () => {
    function bot(uploaderUrl = 'http://uploader.internal') {
        return new BotClient({
            botId: 'bot-test',
            name: 'Nora',
            roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
            pusherUrl: 'http://play.example.test',
            position: { x: 100, y: 100 },
            viewport: { top: 0, bottom: 600, left: 0, right: 800 },
            characterTextureIds: [],
            uploaderUrl,
        });
    }
    const uploadOf = (client: BotClient) => (url: string) =>
        (client as unknown as { uploadMedia: (url: string, mime?: string) => Promise<{ location: string }> }).uploadMedia(url, 'image/png');

    it('copies an outside address that merely contains /upload-file/', async () => {
        const client = bot();
        const fetched = vi.spyOn(client as never, 'fetchMediaBuffer').mockRejectedValue(new Error('fetched') as never);
        await expect(uploadOf(client)('https://evil.example/upload-file/x.png')).rejects.toThrow('fetched');
        await expect(uploadOf(client)('http://uploader.internal.evil.example/upload-file/x.png')).rejects.toThrow('fetched');
        expect(fetched).toHaveBeenCalledTimes(2);
    });

    it('sends the checked address as the parser wrote it, not the raw text', async () => {
        const client = bot('https://example.com/uploader');
        const fetched = vi.spyOn(client as never, 'fetchMediaBuffer').mockRejectedValue(new Error('fetched') as never);
        await expect(uploadOf(client)('https://example.com\\uploader\\x@evil.com/')).resolves.toMatchObject({ location: 'https://example.com/uploader/x@evil.com/' });
        expect(fetched).not.toHaveBeenCalled();
    });

    it("sends a file under the bot's own uploader address as it is", async () => {
        const client = bot();
        const fetched = vi.spyOn(client as never, 'fetchMediaBuffer').mockRejectedValue(new Error('fetched') as never);
        await expect(uploadOf(client)('http://uploader.internal/upload-file/x.png')).resolves.toMatchObject({ location: 'http://uploader.internal/upload-file/x.png' });
        expect(fetched).not.toHaveBeenCalled();
    });

    it("learns the uploader's outside address from its answer, and trusts the exact location it gave back", async () => {
        const client = bot();
        vi.spyOn(client as never, 'fetchMediaBuffer').mockResolvedValue({ buffer: Buffer.from('png'), contentType: 'image/png' } as never);
        const realFetch = globalThis.fetch;
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify([{ location: 'https://example.com/uploader/upload-file/new.png' }]), { status: 200 })) as never;
        try {
            await uploadOf(client)('https://shop.example/pic.png');
        } finally {
            globalThis.fetch = realFetch;
        }
        const fetched = vi.spyOn(client as never, 'fetchMediaBuffer').mockRejectedValue(new Error('fetched') as never);
        await expect(uploadOf(client)('https://example.com/uploader/upload-file/new.png')).resolves.toMatchObject({ location: 'https://example.com/uploader/upload-file/new.png' });
        await expect(uploadOf(client)('https://example.com/uploader/upload-file/other.png')).resolves.toMatchObject({ location: 'https://example.com/uploader/upload-file/other.png' });
        // A look-alike of the learned address is still copied
        await expect(uploadOf(client)('https://example.com.evil.example/uploader/upload-file/x.png')).rejects.toThrow('fetched');
        expect(fetched).toHaveBeenCalledTimes(1);
    });
});
