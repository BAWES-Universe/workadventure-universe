/**
 * A media fetch follows each redirect through the same check (agreed rules v4, D10): every hop's name is looked up once,
 * must be public, and is connected to as checked. A redirect to a name that answers with a private address is refused.
 */
import http from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BotClient } from '../client/BotClient';

const lookups: string[] = [];
vi.mock('dns/promises', async (original) => ({
    ...(await original<typeof import('dns/promises')>()),
    lookup: vi.fn(async (host: string) => {
        lookups.push(host);
        if (host === 'inside.example.test') return [{ address: '10.0.0.5', family: 4 }];
        if (host === 'switching.example.test') return lookups.filter((one) => one === host).length === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.0.0.5', family: 4 }];
        return [{ address: '127.0.0.1', family: 4 }];
    }),
}));
// In these tests 127.0.0.1 stands for a public address
vi.mock('../ai/ownComputerFetch', async (original) => ({
    ...(await original<typeof import('../ai/ownComputerFetch')>()),
    isPublicAddress: (address: string) => address === '127.0.0.1',
}));


describe('BotClient media fetch and redirects', () => {
    let server: http.Server;
    let port = 0;

    beforeAll(async () => {
        server = http.createServer((request, response) => {
            if (request.url === '/to-inside') {
                response.writeHead(302, { location: `http://inside.example.test:${port}/secret` });
                response.end();
            } else if (request.url === '/to-shop') {
                response.writeHead(301, { location: `http://shop2.example.test:${port}/pic.png` });
                response.end();
            } else {
                response.writeHead(200, { 'content-type': 'image/png' });
                response.end('png-bytes');
            }
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((done) => server.close(() => done())));

    function fetchMedia(url: string) {
        const client = new BotClient({
            botId: 'bot-test',
            name: 'Nora',
            roomUrl: 'http://play.example.test/_/global/maps.example.test/lobby.tmj',
            pusherUrl: 'http://play.example.test',
            position: { x: 100, y: 100 },
            viewport: { top: 0, bottom: 600, left: 0, right: 800 },
            characterTextureIds: [],
            uploaderUrl: 'http://uploader.internal',
        });
        return (client as unknown as { fetchMediaBuffer: (url: string) => Promise<{ buffer: Buffer; contentType: string }> }).fetchMediaBuffer(url);
    }

    it('follows a redirect to another public name and reads the file', async () => {
        const { buffer, contentType } = await fetchMedia(`http://shop.example.test:${port}/to-shop`);
        expect(buffer.toString()).toBe('png-bytes');
        expect(contentType).toBe('image/png');
    });

    it('refuses a redirect to a name that answers with a private address', async () => {
        await expect(fetchMedia(`http://shop.example.test:${port}/to-inside`)).rejects.toThrow(/private/);
    });

    it('looks each name up once per hop, so a name that switches later is never connected to again unchecked', async () => {
        lookups.length = 0;
        const { buffer } = await fetchMedia(`http://switching.example.test:${port}/pic.png`);
        expect(buffer.toString()).toBe('png-bytes');
        expect(lookups.filter((one) => one === 'switching.example.test')).toHaveLength(1);
        // The next call looks it up again, gets the private answer, and is refused
        await expect(fetchMedia(`http://switching.example.test:${port}/pic.png`)).rejects.toThrow(/private/);
    });
});
