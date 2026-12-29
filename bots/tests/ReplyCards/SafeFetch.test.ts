/** SafeFetcher against a real local https server (its own certificate, given to the fetcher as the only trusted one). */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer, type Server } from 'https';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync } from 'zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SAFE_FETCH_CLIENT_NAME, SafeFetcher, SafeFetchError } from '../../services/SafeFetch';

let server: Server;
let port: number;
let cert: string;
let directory: string;
const seen: Array<Record<string, string | string[] | undefined>> = [];
const seenPaths: string[] = [];
const closedPaths = new Set<string>();

beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'safefetch-'));
    execFileSync(
        'openssl',
        ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(directory, 'k.pem'), '-out', join(directory, 'c.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'],
        { stdio: 'ignore' }
    );
    cert = readFileSync(join(directory, 'c.pem'), 'utf8');
    server = createServer({ key: readFileSync(join(directory, 'k.pem')), cert }, (req, res) => {
        seen.push(req.headers);
        const path = req.url ?? '/';
        seenPaths.push(path);
        res.on('close', () => closedPaths.add(path));
        if (path === '/ok') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end('<html>hello</html>');
        } else if (path === '/big') {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('x'.repeat(5000));
        } else if (path === '/gzip-bomb') {
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
            res.end(gzipSync(Buffer.alloc(200_000, 0x61)));
        } else if (path === '/gzip') {
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
            res.end(gzipSync('<p>packed</p>'));
        } else if (path === '/png') {
            res.writeHead(200, { 'content-type': 'image/png' });
            res.end('x');
        } else if (path === '/odd-encoding') {
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'compress' });
            res.end('x');
        } else if (path === '/redirect') {
            res.writeHead(302, { location: '/ok' });
            res.end();
        } else if (path === '/redirect-nowhere') {
            res.writeHead(302);
            res.end();
        } else if (path === '/to-ip') {
            res.writeHead(302, { location: `https://127.0.0.1:${port}/ok` });
            res.end();
        } else if (path === '/loop') {
            res.writeHead(302, { location: '/loop' });
            res.end();
        } else if (path === '/to-http') {
            res.writeHead(302, { location: 'http://localhost/ok' });
            res.end();
        } else if (path === '/missing') {
            res.writeHead(404, { 'content-type': 'text/html' });
            res.end('no');
        } else if (path === '/redirect-open') {
            // a redirect whose body never ends
            res.writeHead(302, { location: '/ok' });
            res.write('x');
        } else if (path === '/missing-open') {
            res.writeHead(404, { 'content-type': 'text/html' });
            res.write('x');
        } else if (path === '/png-open') {
            res.writeHead(200, { 'content-type': 'image/png' });
            res.write('x');
        } else if (path === '/gzip-corrupt') {
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
            // a gzip header followed by bytes that are not a valid block, and the body never ends
            res.write(Buffer.from([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
        } else if (path === '/gzip-cut') {
            // a gzip body that stops in the middle and whose connection then breaks (the decoder waits for the rest of it)
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
            res.write(gzipSync(Buffer.alloc(500, 0x61)).subarray(0, 12));
            setTimeout(() => res.destroy(), 50);
        } else if (path === '/gzip-empty-flood') {
            // packed data that unpacks to nothing, sent without end: over the packed allowance it is stopped
            res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
            const empty = gzipSync('');
            for (let sent = 0; sent < 8000; sent++) res.write(empty);
        } else if (path === '/slow') {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.write('start');
            // never ends
        } else {
            res.writeHead(500);
            res.end();
        }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
});

const url = (path: string) => `https://localhost:${port}${path}`;
const html = { maxBytes: 1000, timeoutMs: 2000, accept: ['text/html'] as const };
const anyAddress = () => new SafeFetcher(() => true, cert);
const reasonOf = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof SafeFetchError ? error.reason : `other:${String(error)}`;
    }
    return 'none';
};

describe('SafeFetcher', () => {
    it('fetches a page and carries only a generic client name, no cookie, no sign-in, no referrer', async () => {
        seen.length = 0;
        const answer = await anyAddress().fetch(url('/ok'), html);
        expect(answer.body.toString()).toBe('<html>hello</html>');
        expect(answer.contentType).toBe('text/html');
        expect(seen[0]['user-agent']).toBe(SAFE_FETCH_CLIENT_NAME);
        expect(seen[0].cookie).toBeUndefined();
        expect(seen[0].authorization).toBeUndefined();
        expect(seen[0].referer).toBeUndefined();
    });

    it('refuses a name that goes to a private address, with the real rule', async () => {
        // localhost is 127.0.0.1 / ::1: the production rule must stop it at connect time
        expect(await reasonOf(new SafeFetcher(undefined, cert).fetch(url('/ok'), html))).toBe('private_address');
    });

    it.each(['https://127.0.0.1:1/ok', 'https://[::1]:1/ok', 'https://10.0.0.5/ok', 'https://169.254.169.254/latest', 'https://2130706433/ok', 'https://0x7f.1/ok', 'https://[::ffff:7f00:1]/ok'])(
        'refuses an address written as numbers before connecting: %s',
        async (address) => {
            expect(await reasonOf(new SafeFetcher(undefined, cert).fetch(address, html))).toBe('private_address');
        }
    );

    it('refuses a redirect to an address written as numbers', async () => {
        // the first hop (localhost) is allowed whatever it resolves to; /to-ip sends it on to 127.0.0.1
        const fetcher = new SafeFetcher((address) => address !== '127.0.0.1' || seenPaths.length === 0, cert);
        seenPaths.length = 0;
        expect(await reasonOf(fetcher.fetch(url('/to-ip'), html))).toBe('private_address');
        expect(seenPaths).toEqual(['/to-ip']);
    });

    it('checks the address on every hop: a redirect to a refused address is refused', async () => {
        // every address is allowed until the server has seen the first request, none after it: no matter how many addresses
        // the name has, the first hop is fetched and it is the redirect that is refused
        const fetcher = new SafeFetcher(() => seenPaths.length === 0, cert);
        seenPaths.length = 0;
        expect(await reasonOf(fetcher.fetch(url('/redirect'), html))).toBe('private_address');
        expect(seenPaths).toEqual(['/redirect']);
    });

    it('does not connect when the caller stopped while its own address check ran (the stop came before the hop listened for it)', async () => {
        seenPaths.length = 0;
        const stop = new AbortController();
        const reason = await reasonOf(
            anyAddress().fetch(url('/ok'), {
                ...html,
                signal: stop.signal,
                // the check itself ends the caller's run, and still says yes
                allowUrl: () => {
                    stop.abort();
                    return true;
                },
            })
        );
        expect(reason).toBe('timeout');
        expect(seenPaths).toEqual([]);
    });

    it('asks the caller about each address before it is requested: a redirect it refuses is never fetched', async () => {
        const asked: string[] = [];
        seenPaths.length = 0;
        const reason = await reasonOf(
            anyAddress().fetch(url('/redirect'), {
                ...html,
                allowUrl: (address) => (asked.push(address), !address.endsWith('/ok')),
            })
        );
        expect(reason).toBe('refused_url');
        expect(asked).toEqual([url('/redirect'), url('/ok')]);
        // the refused destination was never requested
        expect(seenPaths).toEqual(['/redirect']);
    });

    it('lets a fetch through when the caller allows every address', async () => {
        const answer = await anyAddress().fetch(url('/redirect'), { ...html, allowUrl: () => true });
        expect(answer.body.toString()).toContain('hello');
    });

    it('closes an answer it will not use, even when the host never ends it', async () => {
        closedPaths.clear();
        const followed = await anyAddress().fetch(url('/redirect-open'), html);
        expect(followed.body.toString()).toContain('hello');
        expect(await reasonOf(anyAddress().fetch(url('/missing-open'), html))).toBe('status');
        expect(await reasonOf(anyAddress().fetch(url('/png-open'), html))).toBe('wrong_type');
        await vi.waitFor(() => {
            expect(closedPaths.has('/redirect-open')).toBe(true);
            expect(closedPaths.has('/missing-open')).toBe(true);
            expect(closedPaths.has('/png-open')).toBe(true);
        });
    });

    it('closes the connection when a compressed body does not decode', async () => {
        closedPaths.clear();
        expect(await reasonOf(anyAddress().fetch(url('/gzip-corrupt'), html))).toBe('network');
        await vi.waitFor(() => expect(closedPaths.has('/gzip-corrupt')).toBe(true));
    });

    it('ends a compressed body that is cut off in the middle as a network failure, not a timeout', async () => {
        const started = Date.now();
        expect(await reasonOf(anyAddress().fetch(url('/gzip-cut'), { ...html, timeoutMs: 1500 }))).toBe('network');
        expect(Date.now() - started).toBeLessThan(1200);
    });

    it('packed data that unpacks to nothing is stopped as too big once it passes what the call may unpack plus the coding\'s own room, and never runs past the time limit', async () => {
        // 8000 empty gzip members are about 160 KB on the wire; the cap here is 10 KB unpacked plus 64 KB of room, so the wire bytes pass it
        const small = { ...html, maxBytes: 10_000, timeoutMs: 1500 };
        const started = Date.now();
        expect(await reasonOf(anyAddress().fetch(url('/gzip-empty-flood'), small))).toBe('too_big');
        expect(await reasonOf(anyAddress().fetch(url('/gzip-empty-flood'), { ...small, truncate: true }))).toBe('too_big');
        expect(Date.now() - started).toBeLessThan(2200);
    });

    it('a body that never ends is stopped by the time limit, as a timeout', async () => {
        const started = Date.now();
        expect(await reasonOf(anyAddress().fetch(url('/slow'), { ...html, timeoutMs: 400 }))).toBe('timeout');
        expect(Date.now() - started).toBeLessThan(1500);
    });

    it('follows a redirect when every hop is allowed', async () => {
        const answer = await anyAddress().fetch(url('/redirect'), html);
        expect(answer.body.toString()).toContain('hello');
        expect(answer.finalUrl).toBe(url('/ok'));
    });

    it.each([
        ['http: address', 'http://localhost/ok', 'not_https'],
        ['file: address', 'file:///etc/passwd', 'not_https'],
        ['a sign-in part', 'https://user:pass@localhost/ok', 'bad_url'],
        ['not an address', 'not a url', 'bad_url'],
    ])('refuses %s before connecting', async (_name, address, reason) => {
        expect(await reasonOf(anyAddress().fetch(address, html))).toBe(reason);
    });

    it('refuses a redirect to plain http', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/to-http'), html))).toBe('not_https');
    });

    it('stops a redirect loop and a redirect without a place', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/loop'), html))).toBe('too_many_redirects');
        expect(await reasonOf(anyAddress().fetch(url('/redirect-nowhere'), html))).toBe('bad_redirect');
    });

    it('refuses a body over the cap, and stops at the cap when told to truncate', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/big'), html))).toBe('too_big');
        const cut = await anyAddress().fetch(url('/big'), { ...html, truncate: true });
        expect(cut.body.length).toBe(1000);
    });

    it('keeps nothing and joins nothing once a truncated body is complete, even when the rest of it unpacks huge', async () => {
        const concat = vi.spyOn(Buffer, 'concat');
        try {
            const cut = await anyAddress().fetch(url('/gzip-bomb'), { ...html, truncate: true });
            expect(cut.body.length).toBe(1000);
            const joinedAtTheEnd = concat.mock.calls.length;
            await new Promise((resolve) => setTimeout(resolve, 250));
            expect(concat.mock.calls.length).toBe(joinedAtTheEnd);
            // the only join of this answer's chunks is the one that made the body
            expect(concat.mock.results.filter((result) => (result.value as Buffer).length === 1000)).toHaveLength(1);
        } finally {
            concat.mockRestore();
        }
    });

    it('counts the decoded bytes: a small file that unpacks huge is stopped at the same cap', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/gzip-bomb'), html))).toBe('too_big');
        const packed = await anyAddress().fetch(url('/gzip'), html);
        expect(packed.body.toString()).toBe('<p>packed</p>');
    });

    it('refuses a content type that was not asked for, and an encoding it cannot read', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/png'), html))).toBe('wrong_type');
        expect(await reasonOf(anyAddress().fetch(url('/odd-encoding'), html))).toBe('wrong_type');
    });

    it('gives a reason for an error status and for a server that never finishes', async () => {
        expect(await reasonOf(anyAddress().fetch(url('/missing'), html))).toBe('status');
        expect(await reasonOf(anyAddress().fetch(url('/slow'), { ...html, timeoutMs: 300 }))).toBe('timeout');
    });

    it('gives a reason when nothing answers', async () => {
        const dead = new SafeFetcher(() => true, cert);
        expect(await reasonOf(dead.fetch('https://localhost:1/ok', html))).toBe('network');
    });

    it('does not accept a certificate it was not given', async () => {
        expect(await reasonOf(new SafeFetcher(() => true).fetch(url('/ok'), html))).toBe('network');
    });
});
