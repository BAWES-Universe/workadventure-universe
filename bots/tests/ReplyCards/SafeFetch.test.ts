/** SafeFetcher against a real local https server (its own certificate, given to the fetcher as the only trusted one). */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { createServer, type Server } from 'https';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync } from 'zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAFE_FETCH_CLIENT_NAME, SafeFetcher, SafeFetchError } from '../../services/SafeFetch';

let server: Server;
let port: number;
let cert: string;
let directory: string;
const seen: Array<Record<string, string | string[] | undefined>> = [];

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
        let first = true;
        const fetcher = new SafeFetcher((address) => (first ? ((first = false), true) : address !== '127.0.0.1'), cert);
        // the first hop (localhost) is allowed; /to-ip sends it on to 127.0.0.1
        expect(await reasonOf(fetcher.fetch(url('/to-ip'), html))).toBe('private_address');
    });

    it('checks the address on every hop: a redirect to a refused address is refused', async () => {
        let calls = 0;
        const fetcher = new SafeFetcher(() => ++calls === 1, cert);
        expect(await reasonOf(fetcher.fetch(url('/redirect'), html))).toBe('private_address');
        expect(calls).toBe(2);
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
