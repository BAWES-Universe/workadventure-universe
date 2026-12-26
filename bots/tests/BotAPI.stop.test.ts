/**
 * Stopping the bot server's HTTP side keeps to the time shutdown has left, whatever is still being answered.
 */
import { describe, expect, it, vi } from 'vitest';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../mcp/MCPConnector', () => ({ MCPConnector: { clearCache: vi.fn() } }));
vi.mock('../utils/MovementLogger', () => ({ movementLogger: {} }));

import { BotAPI } from '../server/BotAPI';

const listening = async (handler: Parameters<typeof createServer>[1]) => {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
};

describe('BotAPI.stop', () => {
    it('closes what is still being answered when the time runs out', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        let arrived: () => void;
        const reached = new Promise<void>((resolve) => {
            arrived = resolve;
        });
        const { server, url } = await listening(() => arrived());
        const cut = new Promise<void>((resolve) => {
            get(url, () => undefined).on('error', () => resolve());
        });
        await reached;

        await BotAPI.prototype.stop.call({ server }, 30);
        await cut;
        expect(server.listening).toBe(false);
    }, 2000);

    it('waits for an answer that finishes in time', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        let arrived: () => void;
        const reached = new Promise<void>((resolve) => {
            arrived = resolve;
        });
        const { server, url } = await listening((_request, response) => {
            arrived();
            setTimeout(() => response.end('done'), 20);
        });
        const answer = new Promise<string>((resolve) =>
            get(url, { agent: false }, (response) => {
                let body = '';
                response.on('data', (chunk) => (body += String(chunk)));
                response.on('end', () => resolve(body));
            })
        );
        await reached;

        await BotAPI.prototype.stop.call({ server }, 1500);
        expect(await answer).toBe('done');
    }, 2000);
});
